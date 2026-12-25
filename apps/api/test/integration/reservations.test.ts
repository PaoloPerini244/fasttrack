// Hito 11 · Reservas con retiro: retirar todo o una parte, vencer al cierre, reactivar, liberar y
// el tope por cliente. La base es real; corre en el CI.
import { reservationDays } from '@fasttrack/shared';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createDemoStore, type DemoStore } from '../../src/modules/bot/demo-store.js';
import type { Actor } from '../../src/modules/inventory/service.js';
import {
  extendReservation,
  listReservations,
  pickupReservation,
  reactivateReservation,
  releaseReservation,
  reservationsSummary,
} from '../../src/modules/orders/reservations.js';
import {
  cancelOrder,
  checkout,
  confirmOrder,
  expireReservations,
  reservationSettings,
  setCartItem,
  setFulfillment,
} from '../../src/modules/orders/service.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);
let store: DemoStore;
let actor: Actor;
let days: string[];

async function pickupOrder(customerKey: string, quantity: number, day = days[0] as string) {
  const who = await store.customer(customerKey);
  const scope = { tenantId: store.tenantId, customerId: who.customerId };
  await setCartItem(db, scope, store.products.playadito, quantity);
  await setFulfillment(db, scope, 'pickup', day);
  const cart = await checkout(db, scope);
  const order = await confirmOrder(db, scope, cart.orderId);
  return { scope, cart, order };
}

const stockOf = async (productId: string) =>
  db
    .selectFrom('stock_balances')
    .select([
      sql<number>`sum(on_hand)::float8`.as('onHand'),
      sql<number>`sum(reserved)::float8`.as('reserved'),
    ])
    .where('tenant_id', '=', store.tenantId)
    .where('product_id', '=', productId)
    .executeTakeFirstOrThrow();

const orderRow = (id: string) =>
  db
    .selectFrom('orders')
    .select(['status', 'fulfillment', 'zone_id', 'scheduled_for', 'reserved_until'])
    .select(sql<number>`total::float8`.as('total'))
    .where('id', '=', id)
    .executeTakeFirstOrThrow();

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, `reservas-${run}`);
  actor = { tenantId: store.tenantId, userId: null, branchId: null };
  days = reservationDays(new Date(), await reservationSettings(db, store.tenantId)).map(
    (d) => d.date,
  );
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('reserva con retiro', () => {
  it('sin zona ni envío; vence al cierre del día; Retirado la vende entera', async () => {
    const before = await stockOf(store.products.playadito);
    const { cart, order } = await pickupOrder(`54911${run}01`, 2);
    expect(cart.zone).toBeNull();
    expect(cart.total).toBe(cart.subtotal);

    const row = await orderRow(order.orderId);
    expect(row).toMatchObject({ status: 'confirmed', fulfillment: 'pickup', zone_id: null });
    expect(row.scheduled_for).toBe(days[0]);
    const settings = await reservationSettings(db, store.tenantId);
    // Cierre (21:00 ART por defecto) + 30 minutos.
    expect(order.reservedUntil.getTime()).toBeGreaterThan(Date.now());
    expect(settings.graceMinutes).toBe(30);
    expect((await stockOf(store.products.playadito)).reserved).toBe(before.reserved + 2);

    const list = await listReservations(db, actor, { view: 'pickup' });
    expect(list.map((r) => r.id)).toContain(order.orderId);
    expect((await reservationsSummary(db, actor)).pickup).toBeGreaterThanOrEqual(1);

    await pickupReservation(db, actor, order.orderId);
    expect((await orderRow(order.orderId)).status).toBe('delivered');
    const after = await stockOf(store.products.playadito);
    expect(after.onHand).toBe(before.onHand - 2);
    expect(after.reserved).toBe(before.reserved);
  });

  it('retiro parcial: vende lo que se llevó y libera el resto', async () => {
    const before = await stockOf(store.products.playadito);
    const { cart, order } = await pickupOrder(`54911${run}02`, 3);
    const price = cart.lines[0]?.unitPrice as number;

    await pickupReservation(db, actor, order.orderId, [
      { productId: store.products.playadito, quantity: 1 },
    ]);
    const row = await orderRow(order.orderId);
    expect(row.status).toBe('delivered');
    expect(row.total).toBe(price);
    const after = await stockOf(store.products.playadito);
    expect(after.onHand).toBe(before.onHand - 1);
    expect(after.reserved).toBe(before.reserved);
    const released = await db
      .selectFrom('stock_reservations')
      .select('id')
      .where('order_id', '=', order.orderId)
      .where('release_reason', '=', 'partial_pickup')
      .execute();
    expect(released.length).toBeGreaterThan(0);
    const line = await db
      .selectFrom('order_lines')
      .select(sql<number>`delivered_quantity::float8`.as('delivered'))
      .where('order_id', '=', order.orderId)
      .executeTakeFirstOrThrow();
    expect(line.delivered).toBe(1);
  });

  it('vence al cierre y libera; Reactivar vuelve a reservar; Liberar devuelve el stock', async () => {
    const before = await stockOf(store.products.playadito);
    const { order } = await pickupOrder(`54911${run}03`, 2);

    // Un minuto antes del vencimiento no vence; un minuto después, sí.
    await expireReservations(
      db,
      new Date(order.reservedUntil.getTime() - 60_000),
      100,
      store.tenantId,
    );
    expect((await orderRow(order.orderId)).status).toBe('confirmed');
    await expireReservations(
      db,
      new Date(order.reservedUntil.getTime() + 60_000),
      100,
      store.tenantId,
    );
    expect((await orderRow(order.orderId)).status).toBe('expired');
    expect((await stockOf(store.products.playadito)).reserved).toBe(before.reserved);
    expect((await listReservations(db, actor, { view: 'expired' })).map((r) => r.id)).toContain(
      order.orderId,
    );

    const day = days.at(-1) as string;
    await reactivateReservation(db, actor, order.orderId, day);
    const row = await orderRow(order.orderId);
    expect(row).toMatchObject({ status: 'confirmed', scheduled_for: day });
    expect((await stockOf(store.products.playadito)).reserved).toBe(before.reserved + 2);

    await extendReservation(db, actor, order.orderId, days[0] as string);
    expect((await orderRow(order.orderId)).scheduled_for).toBe(days[0]);

    await releaseReservation(db, actor, order.orderId, 'No llegó el pedido del proveedor');
    expect((await orderRow(order.orderId)).status).toBe('cancelled');
    expect((await stockOf(store.products.playadito)).reserved).toBe(before.reserved);
  });

  it('rechaza un día cerrado o fuera de plazo', async () => {
    const who = await store.customer(`54911${run}04`);
    const scope = { tenantId: store.tenantId, customerId: who.customerId };
    const far = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    await expect(setFulfillment(db, scope, 'pickup', far)).rejects.toMatchObject({
      code: 'invalid_date',
    });
    await expect(setFulfillment(db, scope, 'pickup', null)).rejects.toMatchObject({
      code: 'no_date',
    });
  });

  it('tope de reservas abiertas por cliente', async () => {
    await owner
      .updateTable('tenants')
      .set({ max_open_reservations: 1 })
      .where('id', '=', store.tenantId)
      .execute();
    const customerKey = `54911${run}05`;
    await pickupOrder(customerKey, 1);
    await expect(pickupOrder(customerKey, 1)).rejects.toMatchObject({ code: 'too_many' });
    await owner
      .updateTable('tenants')
      .set({ max_open_reservations: 3 })
      .where('id', '=', store.tenantId)
      .execute();
  });
});

describe('cancelar el carrito con el botón', () => {
  it('con el resumen armado queda cancelado con su total; sin zona se vacía', async () => {
    const who = await store.customer(`54911${run}20`);
    const scope = { tenantId: store.tenantId, customerId: who.customerId };
    await setCartItem(db, scope, store.products.playadito, 2);
    await setFulfillment(db, scope, 'pickup', days[0] as string);
    const cart = await checkout(db, scope);
    await cancelOrder(db, scope, cart.orderId);
    expect(await orderRow(cart.orderId)).toMatchObject({ status: 'cancelled', total: 7000 });

    const other = await store.customer(`54911${run}21`);
    const scope2 = { tenantId: store.tenantId, customerId: other.customerId };
    const open = await setCartItem(db, scope2, store.products.playadito, 1);
    await cancelOrder(db, scope2, open.orderId as string);
    expect(await orderRow(open.orderId as string)).toMatchObject({ status: 'cart' });
  });
});
