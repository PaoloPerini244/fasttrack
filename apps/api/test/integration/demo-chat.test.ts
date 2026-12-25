// Chat público «Probá el bot»: un visitante sin login arma un pedido con el bot (LLM falso, base
// real) y el pedido queda confirmado en el negocio demo. Corre en el CI.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createDemoStore, type DemoStore } from '../../src/modules/bot/demo-store.js';
import { createFakeLlm } from '../../src/modules/bot/fake-llm.js';
import { demoBusinessView } from '../../src/modules/demo-chat/business-view.js';
import { demoCatalog } from '../../src/modules/demo-chat/catalog.js';
import {
  demoChat,
  SESSION_CAP_REPLY,
  type DemoChatDeps,
} from '../../src/modules/demo-chat/service.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);
let store: DemoStore;
let deps: DemoChatDeps;

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, `webchat-${run}`);
  deps = {
    db,
    llm: createFakeLlm(),
    model: 'gemini-3.5-flash-lite',
    tenantSlug: `webchat-${run}`,
    budgetUsd: 1,
    maxPerSession: 3,
  };
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('chat web de la demo', () => {
  it('un visitante reserva para retirar: sin dirección y paga en el mostrador', async () => {
    const sessionId = randomUUID();
    const first = await demoChat(deps, { sessionId, text: 'Coca-Cola, la retiro' });
    expect(first.reply.kind).toBe('buttons');
    expect(first.reply.body).toMatch(/Retirás en el local .+; pagás al retirar/);

    const confirm = first.reply.buttons?.find((b) => b.id.startsWith('confirmar:'));
    const done = await demoChat(deps, { sessionId, choice: confirm?.id });
    expect(done.reply.body).toMatch(/Pagás al retirar en el mostrador/);

    const order = await db
      .selectFrom('orders as o')
      .innerJoin('customers as c', 'c.id', 'o.customer_id')
      .select(['o.status', 'o.fulfillment', 'o.scheduled_for', 'o.address', 'o.reserved_until'])
      .where('c.external_id', '=', `web:${sessionId}`)
      .executeTakeFirstOrThrow();
    expect(order).toMatchObject({ status: 'confirmed', fulfillment: 'pickup', address: null });
    expect(order.scheduled_for).not.toBeNull();
    expect(order.reserved_until?.getTime()).toBeGreaterThan(Date.now());
  });

  it('un visitante arma y confirma un pedido', async () => {
    const sessionId = randomUUID();
    const first = await demoChat(deps, { sessionId, text: 'Coca-Cola', trace: true });
    expect(first.reply.kind).toBe('buttons');
    expect(first.trace?.map((t) => t.step)).toContain('tool:buscar_productos');
    expect(first.usage?.rounds).toBeGreaterThan(0);
    expect(first.reply.body).toMatch(/Coca-Cola 2,25 l/);
    expect(first.remaining).toBe(2);

    const confirm = first.reply.buttons?.find((b) => b.id.startsWith('confirmar:'));
    const done = await demoChat(deps, { sessionId, choice: confirm?.id });
    expect(done.reply.body).toMatch(/confirmado/);
    expect(done.trace).toBeUndefined();

    const order = await db
      .selectFrom('orders as o')
      .innerJoin('customers as c', 'c.id', 'o.customer_id')
      .select(['o.status', 'c.external_id'])
      .where('o.tenant_id', '=', store.tenantId)
      .where('c.external_id', '=', `web:${sessionId}`)
      .executeTakeFirstOrThrow();
    expect(order.status).toBe('confirmed');

    // Solo los de esta sesión: los otros tests escriben en el mismo negocio.
    const messages = await db
      .selectFrom('messages as m')
      .innerJoin('conversations as cv', 'cv.id', 'm.conversation_id')
      .innerJoin('customers as c', 'c.id', 'cv.customer_id')
      .select(['m.direction', 'm.status'])
      .where('m.tenant_id', '=', store.tenantId)
      .where('c.external_id', '=', `web:${sessionId}`)
      .orderBy('m.created_at')
      .execute();
    expect(messages.filter((m) => m.direction === 'out')).toHaveLength(2);
    expect(messages.every((m) => m.status !== 'received')).toBe(true);
  });

  it('corta al llegar al máximo de mensajes de la sesión', async () => {
    const sessionId = randomUUID();
    for (let i = 0; i < 3; i += 1) await demoChat(deps, { sessionId, text: 'nada que exista' });
    const capped = await demoChat(deps, { sessionId, text: 'otra' });
    expect(capped).toEqual({ reply: { kind: 'text', body: SESSION_CAP_REPLY }, remaining: 0 });
  });

  it('el botón de otra sesión no confirma el pedido ajeno', async () => {
    const owner1 = randomUUID();
    const first = await demoChat(deps, { sessionId: owner1, text: 'Coca-Cola' });
    const confirm = first.reply.buttons?.find((b) => b.id.startsWith('confirmar:'));
    const stranger = await demoChat(deps, { sessionId: randomUUID(), choice: confirm?.id });
    expect(stranger.reply.body).not.toMatch(/confirmado/);
  });
});

describe('vista del negocio de la demo', () => {
  it('muestra el carrito y la reserva de la sesión con el stock de sus productos', async () => {
    const sessionId = randomUUID();
    const slug = deps.tenantSlug;
    expect(await demoBusinessView(db, slug, { sessionId })).toEqual({ orders: [], stock: [] });

    // «Pedir» desde el catálogo: el carrito ya se ve antes de confirmar.
    const first = await demoChat(deps, { sessionId, text: 'quiero 3 Coca-Cola 2,25 l' });
    const cart = await demoBusinessView(db, slug, { sessionId });
    expect(cart.orders).toHaveLength(1);
    expect(cart.orders[0]).toMatchObject({ status: 'cart', fulfillment: 'delivery' });
    expect(cart.orders[0]?.lines).toEqual([
      expect.objectContaining({ product: 'Coca-Cola 2,25 l', quantity: 3 }),
    ]);
    const before = cart.stock.find((s) => s.product === 'Coca-Cola 2,25 l');
    expect(before).toBeDefined();

    const confirm = first.reply.buttons?.find((b) => b.id.startsWith('confirmar:'));
    await demoChat(deps, { sessionId, choice: confirm?.id });
    const view = await demoBusinessView(db, slug, { sessionId });
    expect(view.orders[0]?.status).toBe('confirmed');
    const after = view.stock.find((s) => s.product === 'Coca-Cola 2,25 l');
    // Otros tests reservan en el mismo negocio: alcanza con que lo de esta sesión sume.
    expect(after?.reserved).toBeGreaterThanOrEqual((before?.reserved ?? 0) + 3);
    expect(after?.available).toBe(Math.max(0, (after?.onHand ?? 0) - (after?.reserved ?? 0)));
    expect(Object.keys(after ?? {})).not.toContain('avgCost');
  });

  it('nunca muestra los pedidos de otra sesión', async () => {
    const mine = randomUUID();
    await demoChat(deps, { sessionId: randomUUID(), text: 'Coca-Cola' });
    await demoChat(deps, { sessionId: mine, text: 'nada que exista' });
    expect(await demoBusinessView(db, deps.tenantSlug, { sessionId: mine })).toEqual({
      orders: [],
      stock: [],
    });
  });

  it('valida la sesión y no cruza negocios', async () => {
    await expect(demoBusinessView(db, deps.tenantSlug, { sessionId: 'x' })).rejects.toThrow();
    const sessionId = randomUUID();
    await demoChat(deps, { sessionId, text: 'Coca-Cola' });
    expect(await demoBusinessView(db, `otro-${run}`, { sessionId })).toEqual({
      orders: [],
      stock: [],
    });
  });
});

describe('catálogo público de la demo', () => {
  it('lista productos activos con precio, sin stock, y busca como el bot', async () => {
    const all = await demoCatalog(db, `webchat-${run}`, { pageSize: 50 });
    const names = all.items.map((i) => i.name);
    expect(names).toContain('Yerba Playadito 1 kg');
    // Sin stock también figura: el stock se consulta en el chat.
    expect(names).toContain('Aceite de girasol Natura 1,5 l');
    for (const item of all.items) {
      expect(Object.keys(item).sort()).toEqual([
        'brand',
        'category',
        'id',
        'name',
        'price',
        'unit',
      ]);
    }
    const found = await demoCatalog(db, `webchat-${run}`, { q: 'yerva playadito' });
    expect(found.items[0]).toMatchObject({ name: 'Yerba Playadito 1 kg', price: 3500 });
  });

  it('un negocio que no existe responde 503', async () => {
    await expect(demoCatalog(db, 'no-existe', {})).rejects.toMatchObject({ status: 503 });
  });
});
