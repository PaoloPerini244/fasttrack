/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return -- cuerpos de supertest */
// Hito 5 · Operaciones de depósito: recepción parcial de una orden de compra con diferencias, e
// inventario físico ciego con movimientos durante el conteo, recuento y aprobación con el umbral
// del encargado. Corre en el CI (nunca contra Neon).
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
const PASSWORD = 'una clave bien larga';
let tenantId: string;
let location: string;
let supplier: string;
let category: string;
let branchId: string;
let duenio: ReturnType<typeof request.agent>;
let encargado: ReturnType<typeof request.agent>;
let repositor: ReturnType<typeof request.agent>;
let n = 0;
const key = () => `op-${run}-${++n}`;

async function userWithRole(role: 'owner' | 'manager' | 'clerk') {
  const email = `ops-${role}-${run}@test.local`;
  const user = await owner
    .insertInto('users')
    .values({ email, name: role, password_hash: await hashPassword(PASSWORD) })
    .returning('id')
    .executeTakeFirstOrThrow();
  await owner
    .insertInto('memberships')
    .values({ tenant_id: tenantId, user_id: user.id, role, branch_id: null })
    .execute();
  const agent = request.agent(app);
  await agent.post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
  return agent;
}

async function product(sku: string, opts: { tracks_lots?: boolean; tracks_expiry?: boolean } = {}) {
  const row = await owner
    .insertInto('products')
    .values({
      tenant_id: tenantId,
      // Único por intento: el reintento de Vitest vuelve a crear los productos.
      sku: `${sku}-${run}-${++n}`,
      name: `Producto ${sku}`,
      unit: 'unit',
      description: null,
      category_id: category,
      brand_id: null,
      plu: null,
      ...opts,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function onHand(productId: string): Promise<string> {
  const res = await duenio
    .get('/v1/stock/balances')
    .query({ locationId: location, pageSize: 100 })
    .expect(200);
  return (
    res.body.items.find((i: { productId: string }) => i.productId === productId)?.onHand ?? '0.000'
  );
}

const stockIn = (productId: string, quantity: number, unitCost = 100) =>
  duenio
    .post('/v1/stock/movements')
    .send({
      idempotencyKey: key(),
      type: 'RECEIPT',
      locationId: location,
      lines: [{ productId, quantity, unitCost }],
    })
    .expect(201);

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Depósito', slug: `deposito-${run}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  tenantId = tenant.id;
  const branch = await owner
    .insertInto('branches')
    .values({ tenant_id: tenantId, code: 'D', name: 'Central' })
    .returning('id')
    .executeTakeFirstOrThrow();
  branchId = branch.id;
  location = (
    await owner
      .insertInto('locations')
      .values({
        tenant_id: tenantId,
        branch_id: branch.id,
        code: 'D1',
        name: 'Depósito',
        kind: 'storage',
      })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  supplier = (
    await owner
      .insertInto('suppliers')
      .values({ tenant_id: tenantId, name: `Proveedor ${run}` })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  category = (
    await owner
      .insertInto('categories')
      .values({ tenant_id: tenantId, name: `Almacén ${run}`, parent_id: null })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  duenio = await userWithRole('owner');
  encargado = await userWithRole('manager');
  repositor = await userWithRole('clerk');
  await duenio
    .put('/v1/stock/settings')
    .send({ recountQuantity: 5, recountValue: 1e9, managerAdjustLimit: 1000 })
    .expect(200);
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('órdenes de compra', () => {
  it('se reciben en partes, con lote, dañados y sobrantes', async () => {
    const yerba = await product('YERBA');
    const leche = await product('LECHE', { tracks_expiry: true });
    const order = await encargado
      .post('/v1/purchases/orders')
      .send({
        supplierId: supplier,
        locationId: location,
        lines: [
          { productId: yerba, quantity: 10, unitCost: 1000 },
          { productId: leche, quantity: 5, unitCost: 500 },
        ],
      })
      .expect(201);
    expect(order.body.status).toBe('open');
    const id: string = order.body.id;

    const first = {
      idempotencyKey: key(),
      lines: [
        { productId: yerba, quantity: 6, damaged: 1 },
        { productId: leche, quantity: 5, lotCode: 'L-9', expiresOn: '2027-03-31' },
      ],
    };
    const r1 = await encargado.post(`/v1/purchases/orders/${id}/receipts`).send(first).expect(201);
    expect(r1.body.status).toBe('partial');
    // Reintento con la misma clave: no duplica.
    await encargado.post(`/v1/purchases/orders/${id}/receipts`).send(first).expect(200);
    expect(await onHand(yerba)).toBe('6.000');
    expect(await onHand(leche)).toBe('5.000');

    const detail = await encargado.get(`/v1/purchases/orders/${id}`).expect(200);
    const line = detail.body.lines.find((l: { productId: string }) => l.productId === yerba);
    expect(line).toMatchObject({ receivedQuantity: '6.000', damagedQuantity: '1.000' });
    expect(detail.body.receipts).toHaveLength(1);

    // Un producto que no estaba en la orden necesita costo.
    const extra = await product('EXTRA');
    await encargado
      .post(`/v1/purchases/orders/${id}/receipts`)
      .send({ idempotencyKey: key(), lines: [{ productId: extra, quantity: 1 }] })
      .expect(422);

    await encargado
      .post(`/v1/purchases/orders/${id}/receipts`)
      .send({ idempotencyKey: key(), lines: [{ productId: yerba, quantity: 3 }] })
      .expect(201);
    const closed = await encargado.post(`/v1/purchases/orders/${id}/close`).send({}).expect(200);
    expect(closed.body.status).toBe('closed');
    await encargado
      .post(`/v1/purchases/orders/${id}/receipts`)
      .send({ idempotencyKey: key(), lines: [{ productId: yerba, quantity: 1 }] })
      .expect(409);
  });

  it('el repositor no recibe órdenes', async () => {
    await repositor.get('/v1/purchases/orders').expect(200);
    await repositor
      .post('/v1/purchases/orders')
      .send({ supplierId: supplier, locationId: location, lines: [] })
      .expect(403);
  });
});

describe('inventario físico', () => {
  // Cada conteo en su propia ubicación y categoría: lo que dejaron las compras (y los intentos
  // anteriores) no entra en el teórico.
  beforeEach(async () => {
    const tag = `${run}-${++n}`;
    location = (
      await owner
        .insertInto('locations')
        .values({
          tenant_id: tenantId,
          branch_id: branchId,
          code: `C${tag}`,
          name: `Conteo ${tag}`,
          kind: 'storage',
        })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
    category = (
      await owner
        .insertInto('categories')
        .values({ tenant_id: tenantId, name: `Conteo ${tag}`, parent_id: null })
        .returning('id')
        .executeTakeFirstOrThrow()
    ).id;
  });

  it('es ciego, considera lo movido durante el conteo y aprueba dentro del umbral', async () => {
    const arroz = await product('ARROZ');
    const fideos = await product('FIDEOS');
    await stockIn(arroz, 20);
    await stockIn(fideos, 10);
    const start = await encargado
      .post('/v1/counts')
      .send({ locationId: location, scope: 'cycle', categoryId: category })
      .expect(201);
    const id: string = start.body.id;
    // Otro conteo abierto en la misma ubicación choca.
    await encargado.post('/v1/counts').send({ locationId: location, scope: 'full' }).expect(409);

    // Se venden 2 de arroz durante el conteo, antes de contarlo: hay 18 y se cuentan 18.
    await duenio
      .post('/v1/stock/movements')
      .send({
        idempotencyKey: key(),
        type: 'SALE',
        locationId: location,
        lines: [{ productId: arroz, quantity: 2 }],
      })
      .expect(201);
    await repositor.post(`/v1/counts/${id}/entries`).send({ productId: arroz, quantity: 10 });
    const seen = await repositor
      .post(`/v1/counts/${id}/entries`)
      .send({ productId: arroz, quantity: 8 })
      .expect(200);
    const arrozLine = seen.body.lines.find((l: { productId: string }) => l.productId === arroz);
    expect(arrozLine).toMatchObject({ counted: '18.000', expected: null });
    // Fideos: faltan 2 (dentro del umbral de recuento de 5 unidades).
    await repositor
      .post(`/v1/counts/${id}/entries`)
      .send({ productId: fideos, quantity: 8, mode: 'set' })
      .expect(200);

    const submitted = await repositor.post(`/v1/counts/${id}/submit`).send({}).expect(200);
    expect(submitted.body.status).toBe('review');
    const review = await encargado.get(`/v1/counts/${id}`).expect(200);
    const byProduct = (p: string) =>
      review.body.lines.find((l: { productId: string }) => l.productId === p);
    expect(byProduct(arroz)).toMatchObject({ difference: '0.000' });
    expect(byProduct(fideos)).toMatchObject({ expected: '10.000', difference: '-2.000' });

    const approved = await encargado
      .post(`/v1/counts/${id}/approve`)
      .send({ idempotencyKey: key() })
      .expect(200);
    expect(approved.body.status).toBe('approved');
    expect(approved.body.operationId).toBeTruthy();
    expect(await onHand(fideos)).toBe('8.000');
    expect(await onHand(arroz)).toBe('18.000');
  });

  it('una diferencia grande pide recuento y pasa el umbral del encargado', async () => {
    const aceite = await product('ACEITE');
    await stockIn(aceite, 30, 100);
    const start = await encargado
      .post('/v1/counts')
      .send({ locationId: location, scope: 'full' })
      .expect(201);
    const id: string = start.body.id;
    await repositor
      .post(`/v1/counts/${id}/entries`)
      .send({ productId: aceite, quantity: 10, mode: 'set' })
      .expect(200);
    const first = await repositor.post(`/v1/counts/${id}/submit`).send({}).expect(200);
    expect(first.body.status).toBe('recount');
    const line = first.body.lines.find((l: { productId: string }) => l.productId === aceite);
    expect(line).toMatchObject({ needsRecount: true, expected: null });

    await repositor
      .post(`/v1/counts/${id}/entries`)
      .send({ productId: aceite, quantity: 12, mode: 'set' })
      .expect(200);
    await repositor.post(`/v1/counts/${id}/submit`).send({}).expect(200);
    // Faltan 18 a 100 = 1800, más que el umbral del encargado (1000).
    const denied = await encargado
      .post(`/v1/counts/${id}/approve`)
      .send({ idempotencyKey: key() })
      .expect(403);
    expect(denied.body.error.code).toBe('over_threshold');
    expect(await onHand(aceite)).toBe('30.000');
    await duenio.post(`/v1/counts/${id}/approve`).send({ idempotencyKey: key() }).expect(200);
    expect(await onHand(aceite)).toBe('12.000');
  });

  it('el encargado no ajusta a mano por encima de su umbral', async () => {
    const sal = await product('SAL');
    await stockIn(sal, 50, 100);
    const res = await encargado
      .post('/v1/stock/movements')
      .send({
        idempotencyKey: key(),
        type: 'ADJUSTMENT',
        locationId: location,
        reason: 'Rotura',
        lines: [{ productId: sal, quantity: -20 }],
      })
      .expect(403);
    expect(res.body.error.code).toBe('over_threshold');
  });
});
