/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call -- cuerpos de supertest */
// Hito 2 · Terminado cuando: un dueño crea un repositor y este solo ve lo que su rol permite.
// Corre en el CI contra el Postgres de servicio (nunca contra Neon).
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import { hashPassword } from '../../src/modules/auth/passwords.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const app = createApp({ db, logger: pino({ level: 'silent' }) });
const run = Date.now().toString(36);
const ownerEmail = `duenio-${run}@test.local`;
const clerkEmail = `repo-${run}@test.local`;
const PASSWORD = 'una clave bien larga';
let tenantId = '';
let centralId = '';
let norteId = '';

async function login(email: string, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/v1/auth/login').send({ email, password });
  return { agent, res };
}

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Auth', slug: `auth-${run}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  tenantId = tenant.id;
  const branches = await owner
    .insertInto('branches')
    .values([
      { tenant_id: tenantId, code: 'CENTRAL', name: 'Central' },
      { tenant_id: tenantId, code: 'NORTE', name: 'Norte' },
    ])
    .returning(['id', 'code'])
    .execute();
  centralId = branches.find((b) => b.code === 'CENTRAL')?.id ?? '';
  norteId = branches.find((b) => b.code === 'NORTE')?.id ?? '';
  const user = await owner
    .insertInto('users')
    .values({ email: ownerEmail, name: 'Dueña', password_hash: await hashPassword(PASSWORD) })
    .returning('id')
    .executeTakeFirstOrThrow();
  await owner
    .insertInto('memberships')
    .values({ tenant_id: tenantId, user_id: user.id, role: 'owner' })
    .execute();
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('login y sesión', () => {
  it('entra con la contraseña correcta y deja una cookie httpOnly', async () => {
    const { agent, res } = await login(ownerEmail);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ role: 'owner', branchId: null, tenant: { id: tenantId } });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/sid=[\w-]{43};/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect((await agent.get('/v1/auth/me')).body.user.email).toBe(ownerEmail);

    expect((await agent.post('/v1/auth/logout').send({})).status).toBe(204);
    expect((await agent.get('/v1/auth/me')).status).toBe(401);
  });

  it('la sesión guarda solo el hash del token', async () => {
    const { res } = await login(ownerEmail);
    const token = /sid=([\w-]+);/.exec(String(res.headers['set-cookie']))?.[1] ?? '';
    const found = await owner
      .selectFrom('sessions')
      .select('id')
      .where('token_hash', '=', token)
      .executeTakeFirst();
    expect(found).toBeUndefined();
  });

  it('mail inexistente y clave mala dan el mismo 401', async () => {
    const a = await login(`nadie-${run}@test.local`);
    const b = await login(ownerEmail, 'otra clave equivocada');
    expect(a.res.status).toBe(401);
    expect(b.res.status).toBe(401);
    expect(a.res.body).toEqual(b.res.body);
  });

  it('después de 5 fallos frena con 429 aunque la clave sea buena', async () => {
    const email = `frenado-${run}@test.local`;
    const user = await owner
      .insertInto('users')
      .values({ email, name: 'F', password_hash: await hashPassword(PASSWORD) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await owner
      .insertInto('memberships')
      .values({ tenant_id: tenantId, user_id: user.id, role: 'viewer' })
      .execute();
    for (let i = 0; i < 5; i++)
      expect((await login(email, 'clave mala mala')).res.status).toBe(401);
    expect((await login(email)).res.status).toBe(429);
  });
});

describe('el dueño crea un repositor y este solo ve lo que su rol permite', () => {
  it('flujo completo', async () => {
    const { agent: duenio } = await login(ownerEmail);
    const created = await duenio.post('/v1/users').send({
      email: clerkEmail,
      name: 'Repo',
      password: PASSWORD,
      role: 'clerk',
      branchId: centralId,
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ role: 'clerk', branchId: centralId, isActive: true });
    expect(
      (await duenio.post('/v1/users').send({ ...created.body, password: PASSWORD })).status,
    ).toBe(409);

    const { agent: repo, res } = await login(clerkEmail);
    expect(res.body.permissions).toEqual([
      'branches.read',
      'catalog.read',
      'stock.read',
      'stock.scan',
      'orders.read',
    ]);

    // Usuarios: prohibido.
    expect((await repo.get('/v1/users')).status).toBe(403);
    expect(
      (
        await repo
          .post('/v1/users')
          .send({ email: 'x@y.co', name: 'X', password: PASSWORD, role: 'owner' })
      ).status,
    ).toBe(403);
    // Sucursales: solo la suya, sin poder crear ni editar.
    const branches = await repo.get('/v1/branches');
    expect(branches.body.map((b: { id: string }) => b.id)).toEqual([centralId]);
    expect((await repo.get(`/v1/branches/${centralId}/locations`)).status).toBe(200);
    expect((await repo.get(`/v1/branches/${norteId}/locations`)).status).toBe(404);
    expect((await repo.post('/v1/branches').send({ code: 'SUR', name: 'Sur' })).status).toBe(403);
    expect((await repo.patch(`/v1/branches/${centralId}`).send({ name: 'Hack' })).status).toBe(403);

    // El dueño ve las dos y la auditoría registró el alta.
    expect((await duenio.get('/v1/branches')).body).toHaveLength(2);
    const entry = await owner
      .selectFrom('audit_log')
      .select(['action', 'data'])
      .where('tenant_id', '=', tenantId)
      .where('entity_id', '=', created.body.id)
      .where('action', '=', 'user.create')
      .executeTakeFirst();
    expect(entry?.data).toMatchObject({ role: 'clerk', branchId: centralId });

    // Desactivarlo le cierra la sesión.
    expect(
      (await duenio.patch(`/v1/users/${created.body.id}`).send({ isActive: false })).status,
    ).toBe(200);
    expect((await repo.get('/v1/branches')).status).toBe(401);
    expect((await login(clerkEmail)).res.status).toBe(401);
  });

  it('el dueño no puede cambiarse su propio rol', async () => {
    const { agent, res } = await login(ownerEmail);
    const r = await agent.patch(`/v1/users/${res.body.user.id}`).send({ role: 'viewer' });
    expect(r.status).toBe(409);
  });

  it('el dueño crea y edita sucursales y ubicaciones; un código repetido da 409', async () => {
    const { agent } = await login(ownerEmail);
    const sur = await agent.post('/v1/branches').send({ code: 'sur', name: 'Sur' });
    expect(sur.body).toMatchObject({ code: 'SUR', isActive: true, address: null });
    expect((await agent.post('/v1/branches').send({ code: 'SUR', name: 'Otra' })).status).toBe(409);
    const edited = await agent.patch(`/v1/branches/${sur.body.id}`).send({ name: 'Sur 2' });
    expect(edited.body).toMatchObject({ name: 'Sur 2', isActive: true });
    const loc = await agent
      .post(`/v1/branches/${sur.body.id}/locations`)
      .send({ code: 'G1', name: 'Góndola 1', kind: 'sales_floor' });
    expect(loc.status).toBe(201);
    const off = await agent.patch(`/v1/locations/${loc.body.id}`).send({ isActive: false });
    expect(off.body).toMatchObject({ isActive: false, kind: 'sales_floor' });
  });
});

describe('auditoría', () => {
  it('es de solo agregar, también para el rol de la API', async () => {
    await expect(
      db.deleteFrom('audit_log').where('tenant_id', '=', tenantId).execute(),
    ).rejects.toThrow(/solo agregar/);
    await expect(
      db.updateTable('audit_log').set({ action: 'x' }).where('tenant_id', '=', tenantId).execute(),
    ).rejects.toThrow(/solo agregar/);
  });
});
