/* eslint-disable @typescript-eslint/no-unsafe-member-access -- cuerpos de supertest */
// Crear cuenta con permiso: `POST /v1/auth/signup` exige un código de cuenta (no el del bot), lo
// gasta y entra al negocio de la demo con el rol del código (uno por rol). Corre en el CI.
import { pino } from 'pino';
import request from 'supertest';
import type { Role } from '@fasttrack/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import {
  generateDemoCode,
  hashDemoCode,
  SIGNUP_ROLES,
} from '../../src/modules/demo-chat/invites.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 2);
const run = Date.now().toString(36);
const slug = `signup-${run}`;
const app = createApp({ db, logger: pino({ level: 'silent' }), demoTenantSlug: slug });
const PASSWORD = 'una clave bien larga';
let tenantId = '';

async function invite(kind: 'bot' | 'signup', role?: Role) {
  const code = generateDemoCode();
  await db
    .insertInto('demo_invites')
    .values({
      tenant_id: tenantId,
      code_hash: hashDemoCode(code),
      kind,
      ...(role ? { role } : {}),
      label: `Signup ${run}`,
      expires_at: new Date(Date.now() + 60 * 60_000),
      max_messages: 1,
    })
    .execute();
  return code;
}

const body = (code: string, n: string) => ({
  code,
  name: 'Visitante',
  email: `cuenta-${n}-${run}@test.local`,
  password: PASSWORD,
});

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Signup', slug })
    .returning('id')
    .executeTakeFirstOrThrow();
  tenantId = tenant.id;
});

afterAll(async () => {
  await Promise.all([db.destroy(), owner.destroy()]);
});

describe('POST /v1/auth/signup', () => {
  it('un código de cuenta sin rol elegido crea un encargado del negocio de la demo y abre la sesión', async () => {
    const agent = request.agent(app);
    const res = await agent.post('/v1/auth/signup').send(body(await invite('signup'), 'a'));
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('manager');
    expect(res.body.tenant.id).toBe(tenantId);
    const me = await agent.get('/v1/auth/me');
    expect(me.status).toBe(200);
  });

  it('cada código entra con su rol: uno por rol con cuenta', async () => {
    for (const role of SIGNUP_ROLES) {
      const res = await request(app)
        .post('/v1/auth/signup')
        .send(body(await invite('signup', role), `rol-${role}`));
      expect(res.status, role).toBe(201);
      expect(res.body.role).toBe(role);
      const member = await db
        .selectFrom('memberships')
        .innerJoin('users', 'users.id', 'memberships.user_id')
        .select('memberships.role')
        .where('users.email', '=', `cuenta-rol-${role}-${run}@test.local`)
        .executeTakeFirstOrThrow();
      expect(member.role).toBe(role);
    }
  });

  it('la base no acepta un rol que no existe', async () => {
    await expect(
      db
        .insertInto('demo_invites')
        .values({
          tenant_id: tenantId,
          code_hash: hashDemoCode(generateDemoCode()),
          kind: 'signup',
          role: 'admin' as Role,
          label: `Signup ${run}`,
          expires_at: new Date(Date.now() + 60 * 60_000),
          max_messages: 1,
        })
        .execute(),
    ).rejects.toThrow(/demo_invites_role_check/);
  });

  it('el código de cuenta sirve una sola vez', async () => {
    const code = await invite('signup');
    expect((await request(app).post('/v1/auth/signup').send(body(code, 'b'))).status).toBe(201);
    const again = await request(app).post('/v1/auth/signup').send(body(code, 'c'));
    expect(again.status).toBe(403);
    expect(again.body.error.code).toBe('demo_code_exhausted');
  });

  it('un código del bot no crea cuentas', async () => {
    const res = await request(app)
      .post('/v1/auth/signup')
      .send(body(await invite('bot'), 'd'));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('demo_code_invalid');
  });

  it('sin código no crea la cuenta', async () => {
    const res = await request(app).post('/v1/auth/signup').send(body('', 'e'));
    expect(res.status).toBe(422);
    const user = await db
      .selectFrom('users')
      .select('id')
      .where('email', '=', `cuenta-e-${run}@test.local`)
      .executeTakeFirst();
    expect(user).toBeUndefined();
  });
});
