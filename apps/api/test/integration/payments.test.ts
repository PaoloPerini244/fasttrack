// Hito 9 · Terminado cuando: el flujo pedido → comprobante → confirmación → entregado descuenta el
// stock y notifica al cliente. Meta y Claude se simulan; la base es real. Corre en el CI.
import type Anthropic from '@anthropic-ai/sdk';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import type { LlmClient } from '../../src/modules/bot/bot.js';
import { createDemoStore, storeMessage, type DemoStore } from '../../src/modules/bot/demo-store.js';
import { createMemoryStorage } from '../../src/modules/files/storage.js';
import type { Actor } from '../../src/modules/inventory/service.js';
import {
  advanceOrder,
  approvePayment,
  deliverOrder,
  rejectPayment,
} from '../../src/modules/orders/lifecycle.js';
import { notifyOrderEvents } from '../../src/modules/orders/notify.js';
import {
  checkout,
  confirmOrder,
  setAddress,
  setCartItem,
} from '../../src/modules/orders/service.js';
import { createLogger } from '../../src/logger.js';
import { handleReceipt, type ReceiptReading } from '../../src/modules/payments/receipt.js';
import type {
  OutboundContent,
  Recipient,
  WhatsAppClient,
} from '../../src/modules/whatsapp/client.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);
const logger = createLogger({ LOG_LEVEL: 'silent', NODE_ENV: 'test' } as never);
let store: DemoStore;
let actor: Actor;

class FakeMeta implements WhatsAppClient {
  sent: { to: Recipient; content: OutboundContent }[] = [];
  send(to: Recipient, content: OutboundContent) {
    this.sent.push({ to, content });
    return Promise.resolve(`wamid.out-${run}-${this.sent.length}`);
  }
  markReadAndTyping() {
    return Promise.resolve();
  }
  downloadMedia() {
    return Promise.resolve({ bytes: Buffer.from('jpeg-falso'), contentType: 'image/jpeg' });
  }
}

/** Claude que «lee» siempre lo mismo con la herramienta forzada. */
function readingLlm(reading: ReceiptReading): LlmClient {
  return {
    create: (params) =>
      Promise.resolve({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: params.model,
        content: [{ type: 'tool_use', id: 'tu_1', name: 'leer_comprobante', input: reading }],
        stop_reason: 'tool_use',
        stop_sequence: null,
        usage: { input_tokens: 1500, output_tokens: 80 },
      } as unknown as Anthropic.Message),
  };
}

async function confirmedOrder(waId: string) {
  const who = await store.customer(waId);
  const scope = { tenantId: store.tenantId, ...who };
  await setCartItem(db, scope, store.products.playadito, 2);
  await setAddress(db, scope, 'Florida 100, San Nicolás');
  const cart = await checkout(db, scope);
  const order = await confirmOrder(db, scope, cart.orderId);
  return { who, scope, order };
}

async function sendReceipt(
  who: { customerId: string; conversationId: string },
  reading: ReceiptReading,
  meta = new FakeMeta(),
  storage = createMemoryStorage(),
) {
  const messageId = await storeMessage(db, store, who.conversationId, 'in', '', { kind: 'image' });
  const result = await handleReceipt(
    { db, client: meta, storage, llm: readingLlm(reading), model: 'claude-haiku-4-5' },
    {
      tenantId: store.tenantId,
      ...who,
      messageId,
      kind: 'image',
      body: null,
      choice: null,
      media: { id: `MEDIA-${messageId}`, mimeType: 'image/jpeg' },
    },
  );
  return { result, storage, messageId };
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

describe('pedido → comprobante → confirmación → entregado', () => {
  it('descuenta el stock al entregar y avisa cada estado', async () => {
    const before = await stockOf(store.products.playadito);
    const { who, order } = await confirmedOrder(`54911${run}01`);
    expect((await stockOf(store.products.playadito)).reserved).toBe(before.reserved + 2);

    const { result, storage } = await sendReceipt(who, {
      isTransferReceipt: true,
      amount: order.total,
      date: new Date().toISOString().slice(0, 10),
      destination: 'fasttrack.demo',
      operationNumber: `OP-${run}-1`,
    });
    expect(result.reply.body).toContain(`#${order.number}`);
    expect(await statusOf(order.orderId)).toBe('payment_reported');
    const receipt = await db
      .selectFrom('payment_receipts')
      .selectAll()
      .where('order_id', '=', order.orderId)
      .executeTakeFirstOrThrow();
    expect(receipt.issues).toEqual([]);
    expect(storage.objects.get(receipt.storage_key)?.toString()).toBe('jpeg-falso');

    await approvePayment(db, actor, order.orderId, receipt.id);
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

    // Avisos: pagado, en camino y entregado (el «pago informado» ya lo contestó el bot).
    const meta = new FakeMeta();
    const deps = {
      db,
      client: meta,
      logger,
      template: { name: 'pedido_actualizado', language: 'es_AR' },
    };
    await notifyOrderEvents(deps);
    const mine = meta.sent.filter((m) => m.to.waId === `54911${run}01`);
    expect(mine.map((m) => m.content.body)).toEqual([
      expect.stringContaining('Pago confirmado'),
      expect.stringContaining('en camino'),
      expect.stringContaining('entregado'),
    ]);
    await notifyOrderEvents(deps);
    expect(meta.sent.filter((m) => m.to.waId === `54911${run}01`)).toHaveLength(3);
  });

  it('rechazar vuelve a «confirmado» y extiende la reserva; un número repetido se marca', async () => {
    const { who, order } = await confirmedOrder(`54911${run}02`);
    const { messageId } = await sendReceipt(who, {
      isTransferReceipt: true,
      amount: order.total - 100,
      destination: 'otro.alias',
      operationNumber: `OP-${run}-1`,
    });
    const receipt = await db
      .selectFrom('payment_receipts')
      .select(['id', 'issues'])
      .where('message_id', '=', messageId)
      .executeTakeFirstOrThrow();
    expect(receipt.issues).toEqual([
      expect.stringContaining('Monto distinto'),
      'Destino distinto: otro.alias',
      expect.stringContaining('repetido'),
    ]);
    await rejectPayment(db, actor, order.orderId, receipt.id, 'el monto no coincide');
    const row = await db
      .selectFrom('orders')
      .select(['status', 'reserved_until'])
      .where('id', '=', order.orderId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('confirmed');
    expect(row.reserved_until?.getTime()).toBeGreaterThan(order.reservedUntil.getTime() - 1000);
    // No se puede aprobar un comprobante ya rechazado.
    await expect(approvePayment(db, actor, order.orderId, receipt.id)).rejects.toThrow(
      /ya fue revisado/,
    );
  });

  it('fuera de la ventana de 24 h el aviso sale con la plantilla', async () => {
    const { who, order } = await confirmedOrder(`54911${run}03`);
    const { messageId } = await sendReceipt(who, {
      isTransferReceipt: true,
      amount: order.total,
      destination: 'FASTTRACK.DEMO',
      operationNumber: `OP-${run}-3`,
    });
    const receipt = await db
      .selectFrom('payment_receipts')
      .select('id')
      .where('message_id', '=', messageId)
      .executeTakeFirstOrThrow();
    await approvePayment(db, actor, order.orderId, receipt.id);
    await db
      .updateTable('conversations')
      .set({ last_inbound_at: new Date(Date.now() - 2 * 24 * 3600 * 1000) })
      .where('id', '=', who.conversationId)
      .execute();
    const meta = new FakeMeta();
    await notifyOrderEvents({
      db,
      client: meta,
      logger,
      template: { name: 'pedido_actualizado', language: 'es_AR' },
    });
    const mine = meta.sent.find((m) => m.to.waId === `54911${run}03`);
    expect(mine?.content).toMatchObject({
      kind: 'template',
      name: 'pedido_actualizado',
      params: [String(order.number), 'pagado'],
    });
  });
});
