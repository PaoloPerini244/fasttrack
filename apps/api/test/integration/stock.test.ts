/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-return -- cuerpos de supertest */
// Hito 4 · Terminado cuando: tests de integración cubren concurrencia (dos egresos simultáneos del
// último producto), idempotencia, PPP y FEFO. Corre en el CI (nunca contra Neon).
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
const db = createDb(appUrl, 6);
const app = createApp({ db, logger: pino({ level: 'silent' }) });
const run = Date.now().toString(36);
const PASSWORD = 'una clave bien larga';
let tenantId: string;
let branchA: string;
let a1: string;
let a2: string;
let b1: string;
let duenio: ReturnType<typeof request.agent>;
let lector: ReturnType<typeof request.agent>;
let n = 0;
const key = () => `k-${run}-${++n}`;

async function userWithRole(role: 'owner' | 'viewer') {
  const email = `stock-${role}-${run}@test.local`;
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

async function branchWithLocations(code: string, locations: string[]) {
  const branch = await owner
    .insertInto('branches')
    .values({ tenant_id: tenantId, code, name: `Sucursal ${code}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  const ids: string[] = [];
  for (const loc of locations) {
    const row = await owner
      .insertInto('locations')
      .values({
        tenant_id: tenantId,
        branch_id: branch.id,
        code: loc,
        name: `Depósito ${loc}`,
        kind: 'storage',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    ids.push(row.id);
  }
  return { branchId: branch.id, ids };
}

async function product(sku: string, opts: { tracks_expiry?: boolean } = {}) {
  const row = await owner
    .insertInto('products')
    .values({
      tenant_id: tenantId,
      sku: `${sku}-${run}`,
      name: `Producto ${sku}`,
      unit: 'unit',
      description: null,
      category_id: null,
      brand_id: null,
      plu: null,
      ...opts,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

const move = (body: object) =>
  duenio.post('/v1/stock/movements').send({ idempotencyKey: key(), ...body });
const receipt = (productId: string, quantity: number, unitCost: number, extra: object = {}) =>
  move({
    type: 'RECEIPT',
    locationId: a1,
    lines: [{ productId, quantity, unitCost, ...extra }],
  }).expect(201);
const sale = (productId: string, quantity: number, k = key()) =>
  duenio
    .post('/v1/stock/movements')
    .send({ idempotencyKey: k, type: 'SALE', locationId: a1, lines: [{ productId, quantity }] });

async function onHand(productId: string, locationId = a1): Promise<string> {
  const res = await duenio
    .get('/v1/stock/balances')
    .query({ locationId, pageSize: 100 })
    .expect(200);
  return (
    res.body.items.find((i: { productId: string }) => i.productId === productId)?.onHand ?? '0.000'
  );
}

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Stock', slug: `stock-${run}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  tenantId = tenant.id;
  const a = await branchWithLocations('A', ['A1', 'A2']);
  const b = await branchWithLocations('B', ['B1']);
  branchA = a.branchId;
  [a1, a2] = a.ids as [string, string];
  [b1] = b.ids as [string];
  duenio = await userWithRole('owner');
  lector = await userWithRole('viewer');
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('costo promedio ponderado', () => {
  it('pondera los ingresos y las salidas usan el promedio del momento', async () => {
    const p = await product('ppp');
    await receipt(p, 10, 100);
    const second = await receipt(p, 30, 120);
    expect(second.body.movements[0].avgCostAfter).toBe('115.0000');
    const out = await sale(p, 5).expect(201);
    expect(out.body.movements[0]).toMatchObject({
      type: 'SALE',
      quantity: '-5.000',
      unitCost: '115.0000',
      balanceAfter: '35.000',
    });
    const third = await receipt(p, 5, 155);
    // (35 × 115 + 5 × 155) / 40 = 120
    expect(third.body.movements[0].avgCostAfter).toBe('120.0000');
  });

  it('el contramovimiento de un ingreso deshace su efecto en el promedio', async () => {
    const p = await product('rev');
    await receipt(p, 10, 100);
    const wrong = await receipt(p, 10, 300);
    expect(wrong.body.movements[0].avgCostAfter).toBe('200.0000');
    const rev = await duenio
      .post(`/v1/stock/operations/${wrong.body.operationId}/reverse`)
      .send({ idempotencyKey: key(), reason: 'Costo mal cargado' })
      .expect(201);
    expect(rev.body.movements[0]).toMatchObject({
      quantity: '-10.000',
      balanceAfter: '10.000',
      avgCostAfter: '100.0000',
    });
    await duenio
      .post(`/v1/stock/operations/${wrong.body.operationId}/reverse`)
      .send({ idempotencyKey: key(), reason: 'Otra vez' })
      .expect(409);
  });
});

describe('concurrencia', () => {
  it('dos egresos simultáneos del último producto: uno sale y el otro no', async () => {
    const p = await product('ultimo');
    await receipt(p, 1, 50);
    const results = await Promise.all([sale(p, 1), sale(p, 1)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409]);
    expect(results.find((r) => r.status === 409)?.body.error.code).toBe('insufficient_stock');
    expect(await onHand(p)).toBe('0.000');
  });

  it('muchos egresos a la vez nunca dejan el saldo negativo', async () => {
    const p = await product('rafaga');
    await receipt(p, 3, 10);
    const results = await Promise.all(Array.from({ length: 6 }, () => sale(p, 1)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(3);
    expect(await onHand(p)).toBe('0.000');
  });
});

describe('idempotencia', () => {
  it('reintentar con la misma clave no duplica el movimiento', async () => {
    const p = await product('idem');
    await receipt(p, 5, 10);
    const k = key();
    const first = await sale(p, 2, k).expect(201);
    const again = await sale(p, 2, k).expect(200);
    expect(again.body).toMatchObject({ replayed: true, operationId: first.body.operationId });
    expect(again.body.movements).toEqual(first.body.movements);
    expect(await onHand(p)).toBe('3.000');
  });

  it('la misma clave en paralelo se aplica una sola vez', async () => {
    const p = await product('idem-par');
    await receipt(p, 5, 10);
    const k = key();
    const results = await Promise.all([sale(p, 1, k), sale(p, 1, k), sale(p, 1, k)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((r) => r.body.operationId)).size).toBe(1);
    expect(await onHand(p)).toBe('4.000');
  });

  it('la misma clave con otro pedido es un conflicto', async () => {
    const p = await product('idem-otro');
    await receipt(p, 5, 10);
    const k = key();
    await sale(p, 1, k).expect(201);
    const res = await sale(p, 2, k).expect(409);
    expect(res.body.error.code).toBe('conflict');
  });
});

describe('FEFO', () => {
  it('sale primero el lote que vence antes y nunca uno vencido', async () => {
    const p = await product('fefo', { tracks_expiry: true });
    await receipt(p, 5, 10, { expiresOn: '2098-03-01' });
    await receipt(p, 3, 10, { expiresOn: '2098-01-15' });
    await receipt(p, 2, 10, { expiresOn: '2020-01-01' });

    const out = await sale(p, 4).expect(201);
    const lots = await owner
      .selectFrom('lots')
      .select(['id', 'code'])
      .where('product_id', '=', p)
      .execute();
    const code = (id: string) => lots.find((l) => l.id === id)?.code;
    expect(
      out.body.movements.map((m: { lotId: string; quantity: string }) => [
        code(m.lotId),
        m.quantity,
      ]),
    ).toEqual([
      ['2098-01-15', '-3.000'],
      ['2098-03-01', '-1.000'],
    ]);

    // Quedan 4 vendibles y 2 vencidos: vender 5 no alcanza.
    const res = await sale(p, 5).expect(409);
    expect(res.body.error.code).toBe('insufficient_stock');

    // El vencido se baja con EXPIRY (FEFO lo toma primero).
    const expiry = await move({
      type: 'EXPIRY',
      locationId: a1,
      reason: 'Vencido',
      lines: [{ productId: p, quantity: 2 }],
    }).expect(201);
    expect(code(expiry.body.movements[0].lotId)).toBe('2020-01-01');
  });

  it('un producto con vencimiento exige la fecha al ingresar', async () => {
    const p = await product('fefo-sin-fecha', { tracks_expiry: true });
    await move({
      type: 'RECEIPT',
      locationId: a1,
      lines: [{ productId: p, quantity: 1, unitCost: 1 }],
    }).expect(422);
  });
});

describe('stock negativo', () => {
  it('prohibido por defecto; si la sucursal lo permite, queda marcado para revisar', async () => {
    const p = await product('negativo');
    await receipt(p, 1, 10);
    await sale(p, 3).expect(409);
    await duenio.patch(`/v1/branches/${branchA}`).send({ allowNegativeStock: true }).expect(200);
    const res = await sale(p, 3).expect(201);
    expect(res.body.movements[0]).toMatchObject({ balanceAfter: '-2.000', needsReview: true });
    await duenio.patch(`/v1/branches/${branchA}`).send({ allowNegativeStock: false }).expect(200);
  });
});

describe('transferencias', () => {
  it('en la misma sucursal entra al destino en el acto, al costo de origen', async () => {
    const p = await product('trf-local');
    await receipt(p, 10, 40);
    const res = await duenio
      .post('/v1/stock/transfers')
      .send({
        idempotencyKey: key(),
        fromLocationId: a1,
        toLocationId: a2,
        lines: [{ productId: p, quantity: 4 }],
      })
      .expect(201);
    expect(res.body.movements.map((m: { type: string }) => m.type)).toEqual([
      'TRANSFER_OUT',
      'TRANSFER_IN',
    ]);
    expect(res.body.movements[1]).toMatchObject({ avgCostAfter: '40.0000', balanceAfter: '4.000' });
    expect(await onHand(p, a1)).toBe('6.000');
  });

  it('entre sucursales queda en tránsito y al recibir con faltante se registra la merma', async () => {
    const p = await product('trf-remota');
    await receipt(p, 10, 40);
    const sent = await duenio
      .post('/v1/stock/transfers')
      .send({
        idempotencyKey: key(),
        fromLocationId: a1,
        toLocationId: b1,
        lines: [{ productId: p, quantity: 3 }],
      })
      .expect(201);
    expect(await onHand(p, a1)).toBe('7.000');
    expect(await onHand(p, b1)).toBe('0.000');

    const list = await duenio
      .get('/v1/stock/transfers')
      .query({ status: 'in_transit' })
      .expect(200);
    const transfer = list.body.find((t: { id: string }) => t.id === sent.body.transferId);
    expect(transfer.status).toBe('in_transit');

    await duenio
      .post(`/v1/stock/transfers/${transfer.id}/receive`)
      .send({
        idempotencyKey: key(),
        lines: [{ lineId: transfer.lines[0].id, receivedQuantity: 2 }],
      })
      .expect(201);
    expect(await onHand(p, b1)).toBe('2.000');
    await duenio
      .post(`/v1/stock/transfers/${transfer.id}/receive`)
      .send({ idempotencyKey: key() })
      .expect(409);
  });

  it('una transferencia en tránsito se cancela con su contramovimiento', async () => {
    const p = await product('trf-cancel');
    await receipt(p, 5, 10);
    const sent = await duenio
      .post('/v1/stock/transfers')
      .send({
        idempotencyKey: key(),
        fromLocationId: a1,
        toLocationId: b1,
        lines: [{ productId: p, quantity: 5 }],
      })
      .expect(201);
    await duenio
      .post(`/v1/stock/operations/${sent.body.operationId}/reverse`)
      .send({ idempotencyKey: key(), reason: 'Se canceló el envío' })
      .expect(201);
    expect(await onHand(p, a1)).toBe('5.000');
  });
});

describe('kardex y permisos', () => {
  it('el kardex muestra los movimientos con el saldo acumulado', async () => {
    const p = await product('kardex');
    await receipt(p, 10, 10);
    await sale(p, 4).expect(201);
    await move({
      type: 'ADJUSTMENT',
      locationId: a1,
      reason: 'Conteo',
      lines: [{ productId: p, quantity: -1 }],
    }).expect(201);
    const res = await lector.get(`/v1/stock/products/${p}/kardex`).expect(200);
    expect(res.body.map((k: { type: string; balance: string }) => [k.type, k.balance])).toEqual([
      ['RECEIPT', '10.000'],
      ['SALE', '6.000'],
      ['ADJUSTMENT', '5.000'],
    ]);
  });

  it('solo lectura no registra movimientos', async () => {
    const p = await product('lector');
    await lector
      .post('/v1/stock/movements')
      .send({
        idempotencyKey: key(),
        type: 'RECEIPT',
        locationId: a1,
        lines: [{ productId: p, quantity: 1, unitCost: 1 }],
      })
      .expect(403);
  });

  it('el libro de movimientos no se edita ni se borra', async () => {
    await expect(
      owner.deleteFrom('stock_movements').where('tenant_id', '=', tenantId).execute(),
    ).rejects.toThrow(/solo agregar/);
  });
});

// Hito R2 · el catálogo muestra el disponible y «Sin stock» solo, a partir del stock real.
describe('catálogo con stock', () => {
  const catalogItem = async (productId: string, query: object = {}) => {
    const res = await duenio
      .get('/v1/catalog/products')
      .query({ pageSize: 100, ...query })
      .expect(200);
    return res.body.items.find((i: { id: string }) => i.id === productId);
  };

  it('un producto sin movimientos figura «Sin stock» sin cargar nada', async () => {
    const id = await product('CAT-VACIO');
    const item = await catalogItem(id);
    expect(item).toMatchObject({ available: 0, stockStatus: 'out' });
    expect(item.stock.map((b: { status: string }) => b.status)).toEqual(['out', 'out']);
    expect(await catalogItem(id, { stock: 'out' })).toBeDefined();
  });

  it('el disponible resta lo reservado y va por sucursal', async () => {
    const id = await product('CAT-RES');
    await receipt(id, 10, 100);
    await owner
      .updateTable('stock_balances')
      .set({ reserved: '3' })
      .where('tenant_id', '=', tenantId)
      .where('product_id', '=', id)
      .execute();
    const item = await catalogItem(id);
    expect(item).toMatchObject({ available: 7, stockStatus: 'low' });
    const a = item.stock.find((b: { branchId: string }) => b.branchId === branchA);
    expect(a).toMatchObject({ available: 7, status: 'ok' });
    expect(await catalogItem(id, { stock: 'out' })).toBeUndefined();
  });

  it('con el mínimo cargado desde el panel pasa a «Bajo mínimo» y sale en el filtro', async () => {
    const id = await product('CAT-MIN');
    await receipt(id, 4, 100);
    expect(await catalogItem(id, { stock: 'low' })).toBeUndefined();
    await duenio
      .put(`/v1/stock/products/${id}/settings/${branchA}`)
      .send({ minStock: 5, reorderPoint: 6, maxStock: 20 })
      .expect(200);
    const item = await catalogItem(id, { stock: 'low' });
    const a = item.stock.find((b: { branchId: string }) => b.branchId === branchA);
    expect(a).toMatchObject({
      available: 4,
      minStock: 5,
      reorderPoint: 6,
      maxStock: 20,
      status: 'low',
    });
    const detail = await duenio.get(`/v1/catalog/products/${id}`).expect(200);
    expect(detail.body.stock).toEqual(item.stock);
  });
});

describe('cambios con stock', () => {
  it('no cambia la unidad ni el control de lotes mientras haya saldo', async () => {
    const p = await product('flags');
    await receipt(p, 5, 100);
    const patch = (body: object) => duenio.patch(`/v1/catalog/products/${p}`).send(body);
    await patch({ tracksLots: true }).expect(409);
    await patch({ tracksExpiry: true }).expect(409);
    await patch({ unit: 'kg' }).expect(409);
    // Los mismos valores (el formulario manda todo) y lo demás, sí.
    await patch({ unit: 'unit', tracksLots: false, name: 'Producto flags 2' }).expect(200);
    await sale(p, 5).expect(201);
    await patch({ tracksLots: true }).expect(200);
  });

  it('un ajuste con `expectedOnHand` viejo da 409 stock_changed y no mueve nada', async () => {
    const p = await product('esperado');
    await receipt(p, 10, 100);
    const adjust = (quantity: number, expectedOnHand: number) =>
      move({
        type: 'ADJUSTMENT',
        locationId: a1,
        reason: 'Conteo',
        lines: [{ productId: p, quantity, expectedOnHand }],
      });
    await sale(p, 2).expect(201);
    const res = await adjust(-3, 10).expect(409);
    expect(res.body.error.code).toBe('stock_changed');
    expect(await onHand(p)).toBe('8.000');
    await adjust(-3, 8).expect(201);
    expect(await onHand(p)).toBe('5.000');
  });

  it('el saldo trae lotes, vencimiento y el disponible de la sucursal', async () => {
    const p = await product('sucursal');
    await receipt(p, 4, 100);
    await move({
      type: 'RECEIPT',
      locationId: a2,
      lines: [{ productId: p, quantity: 3, unitCost: 100 }],
    }).expect(201);
    const res = await duenio
      .get('/v1/stock/balances')
      .query({ locationId: a1, q: 'Producto sucursal' })
      .expect(200);
    expect(res.body.items[0]).toMatchObject({
      available: '4.000',
      branchAvailable: '7.000',
      tracksLots: false,
      tracksExpiry: false,
    });
  });
});
