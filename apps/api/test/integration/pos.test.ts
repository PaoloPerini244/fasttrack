/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- cuerpos de supertest */
// Integración de caja (Hito 7 de Berry) · Terminado cuando: los tests cubren idempotencia, firma
// inválida, clave revocada y stock negativo. Corre en el CI (nunca contra Neon).
import { randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import { hashPassword } from '../../src/modules/auth/passwords.js';
import { sign, signingPayload } from '../../src/modules/integrations/crypto.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 6);
const app = createApp({
  db,
  logger: pino({ level: 'silent' }),
  integrationsKey: randomBytes(32).toString('base64'),
});
const run = Date.now().toString(36);
const PASSWORD = 'una clave bien larga';
const BASE = '/v1/integrations/pos';

let tenantId: string;
let branchId: string;
let salon: string;
let listId: string;
let duenio: ReturnType<typeof request.agent>;
let n = 0;
const key = () => `pos-${run}-${++n}`;

interface Credentials {
  id: string;
  apiKey: string;
  signingSecret: string;
}
let caja: Credentials;

async function product(sku: string, opts: { tracks_lots?: boolean } = {}) {
  const row = await owner
    .insertInto('products')
    .values({
      tenant_id: tenantId,
      sku: `${sku}-${run}-${++n}`,
      name: `Producto ${sku}`,
      unit: 'unit',
      ...opts,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function receive(productId: string, quantity: number) {
  await duenio
    .post('/v1/stock/movements')
    .send({
      idempotencyKey: key(),
      type: 'RECEIPT',
      locationId: salon,
      lines: [{ productId, quantity, unitCost: 100 }],
    })
    .expect(201);
}

async function onHand(productId: string): Promise<number> {
  const row = await owner
    .selectFrom('stock_balances')
    .select(sql<string>`coalesce(sum(on_hand), 0)`.as('q'))
    .where('location_id', '=', salon)
    .where('product_id', '=', productId)
    .executeTakeFirstOrThrow();
  return Number(row.q);
}

/** Un pedido firmado como lo hace Berry (los bytes del cuerpo son los que se firman). */
function call(
  method: 'GET' | 'POST',
  path: string,
  body?: object,
  opts: {
    creds?: Credentials;
    ts?: number;
    secret?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const creds = opts.creds ?? caja;
  const raw = body ? JSON.stringify(body) : '';
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const signature = sign(
    opts.secret ?? creds.signingSecret,
    signingPayload(ts, method, `${BASE}${path}`, raw),
  );
  const req = (
    method === 'GET' ? request(app).get(`${BASE}${path}`) : request(app).post(`${BASE}${path}`)
  )
    .set('authorization', `Bearer ${creds.apiKey}`)
    .set('x-berry-timestamp', ts)
    .set('x-berry-signature', signature);
  for (const [h, v] of Object.entries(opts.headers ?? {})) req.set(h, v);
  return body ? req.set('content-type', 'application/json').send(raw) : req;
}

const postSale = (body: object, k = key(), creds?: Credentials) =>
  call('POST', '/sales', body, { headers: { 'idempotency-key': k }, ...(creds && { creds }) });

const saleBody = (productId: string, quantityMilli: number, saleId = randomUUID()) => ({
  type: 'sale',
  saleId,
  number: '0001-00000001',
  occurredAt: new Date().toISOString(),
  lines: [{ productId, quantityMilli }],
});

async function createIntegration(scopes: string[]): Promise<Credentials> {
  const res = await duenio
    .post('/v1/integrations')
    .send({ name: `Caja ${++n}`, branchId, locationId: salon, priceListId: listId, scopes })
    .expect(201);
  return {
    id: res.body.integration.id,
    apiKey: res.body.apiKey,
    signingSecret: res.body.signingSecret,
  };
}

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Caja', slug: `pos-${run}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  tenantId = tenant.id;
  const branch = await owner
    .insertInto('branches')
    .values({ tenant_id: tenantId, code: 'C', name: 'Centro' })
    .returning('id')
    .executeTakeFirstOrThrow();
  branchId = branch.id;
  const loc = await owner
    .insertInto('locations')
    .values({
      tenant_id: tenantId,
      branch_id: branchId,
      code: 'SAL',
      name: 'Salón',
      kind: 'storage',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  salon = loc.id;
  const list = await owner
    .insertInto('price_lists')
    .values({ tenant_id: tenantId, code: 'MOS', name: 'Mostrador', is_default: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  listId = list.id;
  const email = `pos-owner-${run}@test.local`;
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
  caja = await createIntegration(['catalog.read', 'catalog.write', 'stock.read', 'stock.sales']);
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('autenticación', () => {
  it('ping con la clave y la firma correctas', async () => {
    const res = await call('GET', '/ping').expect(200);
    expect(res.body).toMatchObject({
      tenant: { id: tenantId },
      branch: { id: branchId },
      location: { id: salon, code: 'SAL' },
      priceList: { id: listId, code: 'MOS' },
    });
  });

  it('la clave se muestra una sola vez y no vuelve en la lista', async () => {
    const res = await duenio.get('/v1/integrations').expect(200);
    const row = res.body.find((i: { id: string }) => i.id === caja.id);
    expect(row.keyPrefix).toMatch(/^ft_live_.{4}…$/);
    expect(JSON.stringify(res.body)).not.toContain(caja.apiKey);
    expect(JSON.stringify(res.body)).not.toContain(caja.signingSecret);
  });

  it('firma inválida: otro secreto, cuerpo alterado o sin firma → 401', async () => {
    const bad = await call('GET', '/ping', undefined, { secret: 'ft_sig_otro' }).expect(401);
    expect(bad.body.error.code).toBe('invalid_signature');
    const p = await product('firma');
    const ts = String(Math.floor(Date.now() / 1000));
    const signed = JSON.stringify(saleBody(p, 1000));
    const tampered = await request(app)
      .post(`${BASE}/sales`)
      .set('authorization', `Bearer ${caja.apiKey}`)
      .set('idempotency-key', key())
      .set('x-berry-timestamp', ts)
      .set(
        'x-berry-signature',
        sign(caja.signingSecret, signingPayload(ts, 'POST', `${BASE}/sales`, signed)),
      )
      .set('content-type', 'application/json')
      .send(signed.replace('"quantityMilli":1000', '"quantityMilli":9000'))
      .expect(401);
    expect(tampered.body.error.code).toBe('invalid_signature');
    await request(app)
      .get(`${BASE}/ping`)
      .set('authorization', `Bearer ${caja.apiKey}`)
      .expect(401);
    expect(await onHand(p)).toBe(0);
  });

  it('marca de tiempo vieja (más de 5 minutos) → 401 stale_timestamp', async () => {
    const res = await call('GET', '/ping', undefined, {
      ts: Math.floor(Date.now() / 1000) - 600,
    }).expect(401);
    expect(res.body.error.code).toBe('stale_timestamp');
  });

  it('clave desconocida → 401', async () => {
    const res = await call('GET', '/ping', undefined, {
      creds: { ...caja, apiKey: `ft_live_${randomBytes(32).toString('base64url')}` },
    }).expect(401);
    expect(res.body.error.code).toBe('invalid_key');
  });

  it('clave revocada → 401 key_revoked, y no se puede rotar', async () => {
    const otra = await createIntegration(['stock.sales']);
    await call('GET', '/ping', undefined, { creds: otra }).expect(200);
    await duenio.post(`/v1/integrations/${otra.id}/revoke`).send({}).expect(200);
    const res = await call('GET', '/ping', undefined, { creds: otra }).expect(401);
    expect(res.body.error.code).toBe('key_revoked');
    await duenio.post(`/v1/integrations/${otra.id}/rotate-key`).send({}).expect(409);
  });

  it('rotar la clave invalida la anterior', async () => {
    const otra = await createIntegration(['catalog.read']);
    const rotated = await duenio
      .post(`/v1/integrations/${otra.id}/rotate-key`)
      .send({})
      .expect(200);
    await call('GET', '/ping', undefined, { creds: otra }).expect(401);
    await call('GET', '/ping', undefined, {
      creds: { ...otra, apiKey: rotated.body.apiKey },
    }).expect(200);
  });

  it('sin el permiso de la integración → 403', async () => {
    const lectora = await createIntegration(['catalog.read']);
    const p = await product('scope');
    const res = await postSale(saleBody(p, 1000), key(), lectora).expect(403);
    expect(res.body.error.code).toBe('missing_scope');
  });
});

describe('ventas', () => {
  it('idempotencia: la misma clave no descuenta dos veces', async () => {
    const p = await product('arroz');
    await receive(p, 10);
    const body = saleBody(p, 7000);
    const k = key();
    const first = await postSale(body, k).expect(201);
    expect(first.body).toMatchObject({ type: 'sale', status: 'created', needsReview: false });
    const again = await postSale(body, k).expect(200);
    expect(again.body.status).toBe('replayed');
    expect(again.body.operationIds).toEqual(first.body.operationIds);
    expect(await onHand(p)).toBe(3);
    // Misma clave con otro cuerpo: conflicto, no otra venta.
    await postSale(saleBody(p, 1000), k).expect(409);
    expect(await onHand(p)).toBe(3);
  });

  it('dos pedidos simultáneos con la misma clave hacen una sola venta', async () => {
    const p = await product('simultaneo');
    await receive(p, 5);
    const body = saleBody(p, 2000);
    const k = key();
    const results = await Promise.all([postSale(body, k), postSale(body, k)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(await onHand(p)).toBe(3);
  });

  it('exige Idempotency-Key', async () => {
    const p = await product('sinclave');
    await call('POST', '/sales', saleBody(p, 1000)).expect(422);
  });

  it('stock negativo: la venta se acepta igual y queda para revisar', async () => {
    const p = await product('ultimo');
    await receive(p, 1);
    const res = await postSale(saleBody(p, 3000)).expect(201);
    expect(res.body.needsReview).toBe(true);
    expect(await onHand(p)).toBe(-2);
    const mov = await owner
      .selectFrom('stock_movements')
      .select(['needs_review', 'type'])
      .where('operation_id', '=', res.body.operationIds[0])
      .executeTakeFirstOrThrow();
    expect(mov).toEqual({ needs_review: true, type: 'SALE' });
  });

  it('stock negativo con lotes: lo que falta sale sin lote', async () => {
    const p = await product('lote', { tracks_lots: true });
    const res = await postSale(saleBody(p, 2000)).expect(201);
    expect(res.body.needsReview).toBe(true);
    expect(await onHand(p)).toBe(-2);
  });

  it('producto inactivo: se vende igual; desconocido: 422 unknown_product', async () => {
    const p = await product('inactivo');
    await owner.updateTable('products').set({ is_active: false }).where('id', '=', p).execute();
    await postSale(saleBody(p, 1000)).expect(201);
    const res = await postSale(saleBody(randomUUID(), 1000)).expect(422);
    expect(res.body.error.code).toBe('unknown_product');
  });

  it('pesables: la cantidad viaja en milésimas', async () => {
    const p = await product('queso');
    await owner
      .updateTable('products')
      .set({ unit: 'kg', is_weighable: true })
      .where('id', '=', p)
      .execute();
    await receive(p, 2);
    await postSale(saleBody(p, 350)).expect(201);
    expect(await onHand(p)).toBe(1.65);
  });

  it('devolución: vuelve al stock; con merma, vuelve y se da de baja', async () => {
    const p = await product('devolucion');
    await receive(p, 10);
    const saleId = randomUUID();
    await postSale(saleBody(p, 4000, saleId)).expect(201);
    expect(await onHand(p)).toBe(6);
    const back = await postSale({
      type: 'return',
      saleId,
      returnId: randomUUID(),
      occurredAt: new Date().toISOString(),
      lines: [
        { productId: p, quantityMilli: 1000, disposition: 'restock' },
        { productId: p, quantityMilli: 1000, disposition: 'waste' },
      ],
      reason: 'Envase roto',
    }).expect(201);
    expect(back.body.operationIds).toHaveLength(2);
    expect(await onHand(p)).toBe(7);
    const waste = await owner
      .selectFrom('stock_operations')
      .select(['reason'])
      .where('id', '=', back.body.operationIds[1])
      .executeTakeFirstOrThrow();
    expect(waste.reason).toBe('Envase roto');
    // No se devuelve más de lo vendido (quedan 2).
    const over = await postSale({
      type: 'return',
      saleId,
      returnId: randomUUID(),
      occurredAt: new Date().toISOString(),
      lines: [{ productId: p, quantityMilli: 3000 }],
    }).expect(422);
    expect(over.body.error.code).toBe('return_exceeds_sale');
    // Una venta con devoluciones no se anula.
    const voided = await postSale({
      type: 'void',
      saleId,
      occurredAt: new Date().toISOString(),
    }).expect(409);
    expect(voided.body.error.code).toBe('sale_has_returns');
  });

  it('devolución o anulación de una venta que no llegó → 409 sale_not_found', async () => {
    const p = await product('espera');
    const res = await postSale({
      type: 'return',
      saleId: randomUUID(),
      returnId: randomUUID(),
      occurredAt: new Date().toISOString(),
      lines: [{ productId: p, quantityMilli: 1000 }],
    }).expect(409);
    expect(res.body.error.code).toBe('sale_not_found');
    await postSale({
      type: 'void',
      saleId: randomUUID(),
      occurredAt: new Date().toISOString(),
    }).expect(409);
  });

  it('anulación: revierte la venta una sola vez', async () => {
    const p = await product('anulacion');
    await receive(p, 5);
    const saleId = randomUUID();
    await postSale(saleBody(p, 2000, saleId)).expect(201);
    const body = { type: 'void', saleId, occurredAt: new Date().toISOString() };
    const k = key();
    await postSale(body, k).expect(201);
    expect(await onHand(p)).toBe(5);
    await postSale(body, k).expect(200);
    expect(await onHand(p)).toBe(5);
    // Una venta anulada no admite devoluciones.
    const res = await postSale({
      type: 'return',
      saleId,
      returnId: randomUUID(),
      occurredAt: new Date().toISOString(),
      lines: [{ productId: p, quantityMilli: 1000 }],
    }).expect(409);
    expect(res.body.error.code).toBe('sale_voided');
  });
});

describe('catálogo, productos y stock', () => {
  it('catálogo incremental por cursor con precio de la lista y códigos', async () => {
    const p = await product('catalogo');
    await owner
      .insertInto('product_barcodes')
      .values({
        tenant_id: tenantId,
        product_id: p,
        code: `779${run}`.slice(0, 13),
        kind: 'internal',
      })
      .execute();
    await owner
      .insertInto('prices')
      .values({
        tenant_id: tenantId,
        price_list_id: listId,
        product_id: p,
        price: '1234.50',
        valid_from: sql`now() - interval '1 minute'`,
      })
      .execute();
    // Los cambios de los últimos 10 s esperan: se simula que ya pasaron.
    await owner
      .updateTable('products')
      .set({ updated_at: sql`now() - interval '1 minute'` })
      .where('tenant_id', '=', tenantId)
      .execute();
    const all = await call('GET', '/catalog?limit=500').expect(200);
    const item = all.body.products.find((x: { id: string }) => x.id === p);
    expect(item).toMatchObject({ priceCents: 123450, active: true, barcodes: [{ factor: 1 }] });
    expect(all.body.hasMore).toBe(false);
    const cursor = all.body.nextCursor as string;
    const none = await call('GET', `/catalog?since=${cursor}`).expect(200);
    expect(none.body.products).toEqual([]);
    expect(none.body.nextCursor).toBe(cursor);
    // Se da de baja: vuelve en la próxima página con active: false.
    await owner
      .updateTable('products')
      .set({ is_active: false, updated_at: sql`now() - interval '30 seconds'` })
      .where('id', '=', p)
      .execute();
    const changed = await call('GET', `/catalog?since=${cursor}`).expect(200);
    expect(
      changed.body.products.map((x: { id: string; active: boolean }) => [x.id, x.active]),
    ).toEqual([[p, false]]);
    // Páginas chicas sin perder ni repetir.
    const page1 = await call('GET', '/catalog?limit=1').expect(200);
    expect(page1.body.hasMore).toBe(true);
    const page2 = await call('GET', `/catalog?limit=1&since=${page1.body.nextCursor}`).expect(200);
    expect(page2.body.products[0].id).not.toBe(page1.body.products[0].id);
    await call('GET', '/catalog?since=basura').expect(422);
  });

  it('producto creado desde la caja; el mismo código devuelve el existente', async () => {
    const barcode = `200${Date.now()}`.slice(0, 13);
    const body = { name: 'Alfajor nuevo', barcode, priceCents: 150000 };
    const created = await call('POST', '/products', body).expect(201);
    expect(created.body).toMatchObject({
      name: 'Alfajor nuevo',
      priceCents: 150000,
      barcodes: [{ code: barcode }],
    });
    const again = await call('POST', '/products', body).expect(200);
    expect(again.body.id).toBe(created.body.id);
  });

  it('disponible por producto en la ubicación de la integración', async () => {
    const p = await product('stock');
    await receive(p, 4);
    const res = await call('GET', `/stock?productIds=${p},${randomUUID()}`).expect(200);
    expect(res.body.items[0]).toEqual({ productId: p, onHandMilli: 4000, availableMilli: 4000 });
    expect(res.body.items[1].onHandMilli).toBe(0);
  });
});

describe('anulaciones y devoluciones cruzadas', () => {
  const back = (
    saleId: string,
    productId: string,
    quantityMilli: number,
    disposition = 'restock',
  ) => ({
    type: 'return',
    saleId,
    returnId: randomUUID(),
    occurredAt: new Date().toISOString(),
    lines: [{ productId, quantityMilli, disposition }],
  });
  const cancel = (saleId: string) => ({
    type: 'void',
    saleId,
    occurredAt: new Date().toISOString(),
  });

  it('una anulación y una devolución a la vez: entra una sola', async () => {
    for (let i = 0; i < 5; i += 1) {
      const p = await product('cruce');
      await receive(p, 10);
      const saleId = randomUUID();
      await postSale(saleBody(p, 4000, saleId)).expect(201);
      const results = await Promise.all([
        postSale(cancel(saleId)),
        postSale(back(saleId, p, 4000)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await onHand(p)).toBe(10);
    }
  });

  it('revertida desde el panel: no se devuelve otra vez y la anulación se acepta sin mover', async () => {
    const p = await product('panel');
    await receive(p, 10);
    const saleId = randomUUID();
    const sold = await postSale(saleBody(p, 4000, saleId)).expect(201);
    await duenio
      .post(`/v1/stock/operations/${sold.body.operationIds[0]}/reverse`)
      .send({ idempotencyKey: key(), reason: 'Venta de prueba' })
      .expect(201);
    expect(await onHand(p)).toBe(10);
    const res = await postSale(back(saleId, p, 1000)).expect(409);
    expect(res.body.error.code).toBe('sale_voided');
    const k = key();
    await postSale(cancel(saleId), k).expect(201);
    await postSale(cancel(saleId), k).expect(200);
    expect(await onHand(p)).toBe(10);
  });

  it('una venta con devoluciones tampoco se revierte desde el panel', async () => {
    const p = await product('panel-dev');
    await receive(p, 10);
    const saleId = randomUUID();
    const sold = await postSale(saleBody(p, 4000, saleId)).expect(201);
    await postSale(back(saleId, p, 1000)).expect(201);
    await duenio
      .post(`/v1/stock/operations/${sold.body.operationIds[0]}/reverse`)
      .send({ idempotencyKey: key(), reason: 'Venta de prueba' })
      .expect(409);
    expect(await onHand(p)).toBe(7);
  });

  it('un producto con lote vendido sin lote se puede devolver, también como merma', async () => {
    const p = await product('lote-dev', { tracks_lots: true });
    const saleId = randomUUID();
    await postSale(saleBody(p, 3000, saleId)).expect(201);
    expect(await onHand(p)).toBe(-3);
    await postSale(back(saleId, p, 1000)).expect(201);
    expect(await onHand(p)).toBe(-2);
    await postSale(back(saleId, p, 1000, 'waste')).expect(201);
    expect(await onHand(p)).toBe(-2);
  });
});
