/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- cuerpos de supertest */
// Hito 6 · Terminado cuando: el tablero muestra los reportes y las alertas se generan por trabajo
// programado. Acá se corren los trabajos directo (sin esperar el horario) y se lee el tablero.
// Corre en el CI (nunca contra Neon).
import { PgBoss } from 'pg-boss';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import { hashPassword } from '../../src/modules/auth/passwords.js';
import { businessToday, refreshAlerts, takeSnapshot } from '../../src/modules/reports/jobs.js';
import { SCHEDULES } from '../../src/modules/reports/worker.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const app = createApp({ db, logger: pino({ level: 'silent' }) });
const run = Date.now().toString(36);
const PASSWORD = 'una clave bien larga';
let tenantId: string;
let branchId: string;
let locationId: string;
let leche: string;
let yerba: string;
let duenio: ReturnType<typeof request.agent>;
let n = 0;

const move = (body: object) =>
  duenio
    .post('/v1/stock/movements')
    .send({ idempotencyKey: `r-${run}-${++n}`, locationId, ...body })
    .expect(201);

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  tenantId = (
    await owner
      .insertInto('tenants')
      .values({ name: 'Reportes', slug: `rep-${run}` })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  branchId = (
    await owner
      .insertInto('branches')
      .values({ tenant_id: tenantId, code: 'R', name: 'Sucursal R' })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  locationId = (
    await owner
      .insertInto('locations')
      .values({
        tenant_id: tenantId,
        branch_id: branchId,
        code: 'R1',
        name: 'Depósito',
        kind: 'storage',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  const product = async (sku: string, perishable: boolean) =>
    (
      await owner
        .insertInto('products')
        .values({
          tenant_id: tenantId,
          sku: `${sku}-${run}`,
          name: sku,
          unit: 'unit',
          tracks_lots: perishable,
          tracks_expiry: perishable,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  leche = await product('Leche', true);
  yerba = await product('Yerba', false);
  await owner
    .insertInto('product_branch_settings')
    .values([
      { tenant_id: tenantId, product_id: leche, branch_id: branchId, min_stock: 5 },
      { tenant_id: tenantId, product_id: yerba, branch_id: branchId, min_stock: 20, max_stock: 50 },
    ])
    .execute();
  const email = `rep-${run}@test.local`;
  const user = await owner
    .insertInto('users')
    .values({ email, name: 'Dueño', password_hash: await hashPassword(PASSWORD) })
    .returning('id')
    .executeTakeFirstOrThrow();
  await owner
    .insertInto('memberships')
    .values({ tenant_id: tenantId, user_id: user.id, role: 'owner', branch_id: null })
    .execute();
  duenio = request.agent(app);
  await duenio.post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);

  const today = await businessToday(db);
  await move({
    type: 'RECEIPT',
    lines: [
      {
        productId: leche,
        quantity: 30,
        unitCost: 1000,
        lotCode: 'L1',
        expiresOn: addDays(today, 4),
      },
      { productId: yerba, quantity: 25, unitCost: 4000 },
    ],
  });
  await move({ type: 'SALE', lines: [{ productId: yerba, quantity: 10 }] });
  await move({ type: 'WASTE', reason: 'Envase roto', lines: [{ productId: leche, quantity: 2 }] });
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('trabajos programados', () => {
  it('la foto del día valoriza el stock por ubicación y producto (rol de la API)', async () => {
    const today = await businessToday(db);
    expect(await takeSnapshot(db, tenantId, today)).toBe(2);
    // Repetirla reemplaza el día, no duplica.
    expect(await takeSnapshot(db, tenantId, today)).toBe(2);
    const rows = await db
      .selectFrom('stock_daily_snapshots')
      .select(['product_id', 'on_hand', 'value'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(rows.find((r) => r.product_id === yerba)).toMatchObject({
      on_hand: '15.000',
      value: '60000.00',
    });
    // Un día anterior a todo movimiento no tiene foto.
    expect(await takeSnapshot(db, tenantId, addDays(today, -3))).toBe(0);
  });

  it('las alertas se abren, se actualizan y se resuelven solas', async () => {
    expect(await refreshAlerts(db, tenantId)).toEqual({ open: 2, resolved: 0 });
    const kinds = await db
      .selectFrom('stock_alerts')
      .select('kind')
      .where('tenant_id', '=', tenantId)
      .where('resolved_at', 'is', null)
      .orderBy('kind')
      .execute();
    expect(kinds.map((k) => k.kind)).toEqual(['below_min', 'expiring']);
    await move({ type: 'RECEIPT', lines: [{ productId: yerba, quantity: 30, unitCost: 4000 }] });
    expect(await refreshAlerts(db, tenantId)).toEqual({ open: 1, resolved: 1 });
  });

  it('el worker puede programar y encolar con el rol de la API', async () => {
    const boss = new PgBoss({ connectionString: appUrl, schema: 'pgboss', migrate: false, max: 2 });
    boss.on('error', () => undefined);
    await boss.start();
    try {
      for (const { queue, cron, missed } of SCHEDULES)
        await boss.schedule(queue, cron, null, { tz: 'America/Argentina/Buenos_Aires', missed });
      expect((await boss.getSchedules()).map((s) => s.name).sort()).toEqual([
        'stock-alerts',
        'stock-snapshot',
      ]);
      expect(await boss.send('stock-alerts', null)).toBeTruthy();
    } finally {
      await boss.stop({ graceful: false });
    }
  });
});

describe('GET /v1/reports/dashboard', () => {
  it('devuelve valorizado, bajo mínimo con sugerencia, vencimientos, mermas y rotación', async () => {
    await move({ type: 'SALE', lines: [{ productId: yerba, quantity: 40 }] });
    const res = await duenio.get('/v1/reports/dashboard').query({ days: 7 }).expect(200);
    const body = res.body;
    expect(body.days).toBe(7);
    // Yerba: 5 disponibles, mínimo 20, máximo 50 → sugerido 45.
    expect(body.belowMin).toEqual([
      expect.objectContaining({ productId: yerba, available: '5.000', suggested: '45.000' }),
    ]);
    expect(body.expiring).toEqual([
      expect.objectContaining({ code: 'L1', daysLeft: 4, onHand: '28.000', value: '28000.00' }),
    ]);
    expect(body.waste.byReason).toEqual([
      expect.objectContaining({
        type: 'WASTE',
        reason: 'Envase roto',
        quantity: '2.000',
        value: '2000.00',
      }),
    ]);
    expect(body.rotation[0]).toMatchObject({ productId: yerba, sold: '50.000' });
    expect(body.valuation.total).toBe('48000.00');
    expect(body.alerts.open.expiring).toBe(1);
  });

  it('rechaza un período que no existe', async () => {
    await duenio.get('/v1/reports/dashboard').query({ days: 12 }).expect(422);
  });
});
