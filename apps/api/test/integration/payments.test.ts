// Hito 9 · Terminado cuando: el flujo pedido → pagado → entregado descuenta el stock. El pago por
// transferencia lo confirma una persona desde el panel; la base es real. Corre en el CI.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createDemoStore, type DemoStore } from '../../src/modules/bot/demo-store.js';
import type { Actor } from '../../src/modules/inventory/service.js';
import { advanceOrder, deliverOrder, markPaid } from '../../src/modules/orders/lifecycle.js';
import {
  checkout,
  confirmOrder,
  setAddress,
  setCartItem,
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

async function confirmedOrder(customerKey: string) {
  const who = await store.customer(customerKey);
  const scope = { tenantId: store.tenantId, ...who };
  await setCartItem(db, scope, store.products.playadito, 2);
  await setAddress(db, scope, 'Florida 100, San Nicolás');
  const cart = await checkout(db, scope);
  const order = await confirmOrder(db, scope, cart.orderId);
  return { who, scope, order };
}

const stockOf = async (productId: string) => {
  const row = await db
    .selectFrom('stock_balances')
    .select([
      sql<number>`sum(on_hand)::float8`.as('onHand'),
      sql<number>`sum(reserved)::float8`.as('reserved'),
    ])
    .where('tenant_id', '=', store.tenantId)
    .where('product_id', '=', productId)
    .executeTakeFirstOrThrow();
  return row;
};

const statusOf = async (orderId: string) =>
  (
    await db
      .selectFrom('orders')
      .select('status')
      .where('id', '=', orderId)
      .executeTakeFirstOrThrow()
  ).status;

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, `pagos-${run}`);
  await owner
    .updateTable('tenants')
    .set({ payment_alias: 'FASTTRACK.DEMO' })
    .where('id', '=', store.tenantId)
    .execute();
  actor = { tenantId: store.tenantId, userId: null, branchId: null };
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('pedido → pagado → entregado', () => {
  it('descuenta el stock al entregar y deja un evento por estado', async () => {
    const before = await stockOf(store.products.playadito);
    const { order } = await confirmedOrder(`54911${run}01`);
    expect((await stockOf(store.products.playadito)).reserved).toBe(before.reserved + 2);

    await markPaid(db, actor, order.orderId);
    expect(await statusOf(order.orderId)).toBe('paid');
    await expect(markPaid(db, actor, order.orderId)).rejects.toThrow();
    await advanceOrder(db, actor, order.orderId, 'on_the_way');
    await deliverOrder(db, actor, order.orderId);
    expect(await statusOf(order.orderId)).toBe('delivered');
    const after = await stockOf(store.products.playadito);
    expect(after).toEqual({ onHand: before.onHand - 2, reserved: before.reserved });
    const sales = await db
      .selectFrom('stock_movements')
      .select(sql<number>`sum(quantity)::float8`.as('qty'))
      .where('tenant_id', '=', store.tenantId)
      .where('type', '=', 'SALE')
      .where('product_id', '=', store.products.playadito)
      .executeTakeFirstOrThrow();
    expect(sales.qty).toBe(-2);
    // Entregar de nuevo no vende dos veces.
    await expect(deliverOrder(db, actor, order.orderId)).rejects.toThrow(/entregado/);

    const events = await db
      .selectFrom('order_events')
      .select('status')
      .where('order_id', '=', order.orderId)
      .orderBy('created_at')
      .execute();
    expect(events.map((e) => e.status)).toEqual(
      expect.arrayContaining(['paid', 'on_the_way', 'delivered']),
    );
  });
});
