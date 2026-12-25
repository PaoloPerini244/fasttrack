// Demo con permiso (Hito H): el chat, el catálogo y la vista del negocio exigen un código de
// invitación vigente; el chat descuenta un mensaje por pedido. Corre en el CI.
import { DEMO_ACCESS_PATH, DEMO_CATALOG_PATH, DEMO_CODE_HEADER } from '@fasttrack/shared';
import express, { type Request } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { errorHandler } from '../../src/http/errors.js';
import { createMemoryLimitStore } from '../../src/http/rate-limit.js';
import { createDemoStore, type DemoStore } from '../../src/modules/bot/demo-store.js';
import { demoCatalogRoutes } from '../../src/modules/demo-chat/catalog.js';
import {
  checkDemoInvite,
  generateDemoCode,
  hashDemoCode,
} from '../../src/modules/demo-chat/invites.js';
import { demoAccessRoutes } from '../../src/modules/demo-chat/routes.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 2);
const slug = `invites-${Date.now().toString(36)}`;
let store: DemoStore;

const fakeReq = (ip: string) =>
  ({ ip, app: { locals: { limitStore: createMemoryLimitStore() } } }) as unknown as Request;

async function invite(over: { maxMessages?: number; expiresAt?: Date; revoked?: boolean } = {}) {
  const code = generateDemoCode();
  await db
    .insertInto('demo_invites')
    .values({
      tenant_id: store.tenantId,
      code_hash: hashDemoCode(code),
      label: 'Empresa X',
      expires_at: over.expiresAt ?? new Date(Date.now() + 60 * 60_000),
      max_messages: over.maxMessages ?? 5,
      revoked_at: over.revoked ? new Date() : null,
    })
    .execute();
  return code;
}

function app() {
  const a = express();
  a.locals.limitStore = createMemoryLimitStore();
  a.use(express.json());
  a.use(DEMO_ACCESS_PATH, demoAccessRoutes(db, slug));
  a.use(DEMO_CATALOG_PATH, demoCatalogRoutes(db, slug));
  a.use(errorHandler);
  return a;
}

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, slug);
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('invitaciones de la demo', () => {
  it('sin código o con uno inexistente no deja pasar', async () => {
    const req = fakeReq('10.0.0.1');
    await expect(checkDemoInvite(db, req, store.tenantId, undefined)).rejects.toMatchObject({
      status: 401,
      code: 'demo_code_required',
    });
    await expect(
      checkDemoInvite(db, req, store.tenantId, 'FT-0000-0000-0000'),
    ).rejects.toMatchObject({ status: 401, code: 'demo_code_invalid' });
  });

  it('acepta el código sin importar guiones ni mayúsculas y descuenta solo con consume', async () => {
    const code = await invite({ maxMessages: 2 });
    const req = fakeReq('10.0.0.2');
    const loose = code.toLowerCase().replaceAll('-', ' ');
    expect(await checkDemoInvite(db, req, store.tenantId, loose)).toMatchObject({
      label: 'Empresa X',
      remaining: 2,
    });
    expect((await checkDemoInvite(db, req, store.tenantId, code, true)).remaining).toBe(1);
    expect((await checkDemoInvite(db, req, store.tenantId, code, true)).remaining).toBe(0);
    await expect(checkDemoInvite(db, req, store.tenantId, code, true)).rejects.toMatchObject({
      status: 403,
      code: 'demo_code_exhausted',
    });
  });

  it('rechaza los códigos vencidos, revocados o de otro negocio', async () => {
    const req = fakeReq('10.0.0.3');
    const expired = await invite({ expiresAt: new Date(Date.now() - 1000) });
    const revoked = await invite({ revoked: true });
    await expect(checkDemoInvite(db, req, store.tenantId, expired)).rejects.toMatchObject({
      code: 'demo_code_expired',
    });
    await expect(checkDemoInvite(db, req, store.tenantId, revoked, true)).rejects.toMatchObject({
      code: 'demo_code_revoked',
    });
    const other = await createDemoStore(owner, db, `${slug}-otro`);
    const valid = await invite();
    await expect(checkDemoInvite(db, req, other.tenantId, valid)).rejects.toMatchObject({
      code: 'demo_code_invalid',
    });
  });

  it('frena a quien prueba códigos al azar', async () => {
    const req = fakeReq('10.0.0.4');
    for (let i = 0; i < 20; i += 1) {
      await checkDemoInvite(db, req, store.tenantId, generateDemoCode()).catch(() => undefined);
    }
    const valid = await invite();
    await expect(checkDemoInvite(db, req, store.tenantId, valid)).rejects.toMatchObject({
      status: 429,
    });
  });

  it('el catálogo pide el código y POST /v1/demo/access lo valida', async () => {
    const a = app();
    expect((await request(a).get(DEMO_CATALOG_PATH)).status).toBe(401);
    const code = await invite();
    const ok = await request(a).get(DEMO_CATALOG_PATH).set(DEMO_CODE_HEADER, code);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toMatch(/private/);

    const access = await request(a).post(DEMO_ACCESS_PATH).send({ code });
    expect(access.status).toBe(200);
    expect(access.body).toMatchObject({ label: 'Empresa X', remaining: 5 });
    expect(access.body).not.toHaveProperty('role');
    expect((await request(a).post(DEMO_ACCESS_PATH).send({ code: 'nada' })).status).toBe(401);
  });
});
