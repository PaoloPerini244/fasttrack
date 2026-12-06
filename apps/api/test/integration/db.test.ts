// Tests con base: corren en el CI contra el Postgres de servicio (nunca contra Neon).
import { HEALTH_PATH } from '@fasttrack/shared';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator, pendingMigrations } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const app = createDb(appUrl, 2);

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
});

afterAll(async () => {
  await Promise.all([owner.destroy(), app.destroy()]);
});

describe('base de datos', () => {
  it('no deja migraciones pendientes', async () => {
    expect(await pendingMigrations(owner)).toEqual([]);
  });

  it('/health responde con la base conectada usando el rol de la API', async () => {
    const res = await request(createApp({ db: app, logger: pino({ level: 'silent' }) })).get(
      HEALTH_PATH,
    );
    expect(res.body).toEqual({ status: 'ok', db: 'up' });
  });

  it('el rol de la API escribe datos pero no cambia el esquema', async () => {
    const tenant = await app
      .insertInto('tenants')
      .values({ name: 'Demo', slug: `demo-${Date.now()}` })
      .returning('id')
      .executeTakeFirstOrThrow();
    expect(tenant.id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(
      app.schema.createTable('intrusa').addColumn('id', 'integer').execute(),
    ).rejects.toThrow();
  });

  it('una ubicación no puede apuntar a la sucursal de otro negocio', async () => {
    const [a, b] = await app
      .insertInto('tenants')
      .values([
        { name: 'A', slug: `a-${Date.now()}` },
        { name: 'B', slug: `b-${Date.now()}` },
      ])
      .returning('id')
      .execute();
    if (!a || !b) throw new Error('faltan negocios');
    const branch = await app
      .insertInto('branches')
      .values({ tenant_id: a.id, code: 'CENTRO', name: 'Centro' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(
      app
        .insertInto('locations')
        .values({
          tenant_id: b.id,
          branch_id: branch.id,
          code: 'A1',
          name: 'Góndola',
          kind: 'sales_floor',
        })
        .execute(),
    ).rejects.toThrow(/locations_branch_fkey/);
  });
});
