import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index.js';
import { recordMovement } from '../inventory/service.js';

// Tienda de prueba para el bot: un negocio nuevo con catálogo, precios, stock y zonas. La usan la
// integración (con la IA simulada) y el set de conversaciones (con la IA de verdad). Siempre
// contra un Postgres local o el del CI, nunca contra Neon.

export const DEMO_PRODUCTS = [
  { key: 'playadito', name: 'Yerba Playadito 1 kg', unit: 'unit', price: 3500, stock: 20 },
  { key: 'taragui', name: 'Yerba Taragüi 500 g', unit: 'unit', price: 1900, stock: 10 },
  { key: 'leche', name: 'Leche entera La Serenísima 1 l', unit: 'unit', price: 1200, stock: 30 },
  {
    key: 'yogur',
    name: 'Yogur bebible frutilla 1 l',
    unit: 'unit',
    price: 2100,
    stock: 6,
    lots: true,
  },
  { key: 'aceite', name: 'Aceite de girasol Natura 1,5 l', unit: 'unit', price: 2800, stock: 0 },
  { key: 'arroz', name: 'Arroz largo fino Gallo 1 kg', unit: 'unit', price: 1500, stock: 15 },
  { key: 'fideos', name: 'Fideos spaghetti Matarazzo 500 g', unit: 'unit', price: 1100, stock: 25 },
  { key: 'coca', name: 'Coca-Cola 2,25 l', unit: 'unit', price: 3200, stock: 12 },
  { key: 'pan', name: 'Pan lactal Bimbo grande', unit: 'unit', price: 2600, stock: 8 },
  { key: 'cafe', name: 'Café molido La Virginia 250 g', unit: 'unit', price: 4500, stock: 5 },
  { key: 'queso', name: 'Queso cremoso', unit: 'kg', price: 9000, stock: 6 },
  { key: 'huevos', name: 'Huevos blancos maple x 30', unit: 'unit', price: 6500, stock: 4 },
] as const;

export type DemoKey = (typeof DEMO_PRODUCTS)[number]['key'];

export interface DemoStore {
  tenantId: string;
  branchId: string;
  locationId: string;
  products: Record<DemoKey, string>;
  /** Un cliente nuevo con su conversación (como los crea el canal). */
  customer(externalId: string): Promise<{ customerId: string; conversationId: string }>;
}

/** `owner` crea el catálogo (como el seed); `db` (rol de la API) mueve el stock. */
export async function createDemoStore(owner: Db, db: Db, slug: string): Promise<DemoStore> {
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Almacén de prueba', slug })
    .returning('id')
    .executeTakeFirstOrThrow();
  const tenantId = tenant.id;
  const branch = await owner
    .insertInto('branches')
    .values({ tenant_id: tenantId, code: 'CENTRAL', name: 'Casa central' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const location = await owner
    .insertInto('locations')
    .values({
      tenant_id: tenantId,
      branch_id: branch.id,
      code: 'DEP',
      name: 'Depósito',
      kind: 'storage',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  // Un depósito de cuarentena con stock: el bot no lo tiene que ofrecer.
  const quarantine = await owner
    .insertInto('locations')
    .values({
      tenant_id: tenantId,
      branch_id: branch.id,
      code: 'CUA',
      name: 'Cuarentena',
      kind: 'quarantine',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const list = await owner
    .insertInto('price_lists')
    .values({ tenant_id: tenantId, code: 'GENERAL', name: 'General', is_default: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  await owner
    .insertInto('delivery_zones')
    .values([
      {
        tenant_id: tenantId,
        branch_id: branch.id,
        name: 'Centro',
        keywords: ['microcentro', 'san nicolas', 'monserrat'],
        fee: 1500,
        min_order: 5000,
      },
      {
        tenant_id: tenantId,
        branch_id: branch.id,
        name: 'Palermo',
        keywords: ['villa crespo', 'colegiales'],
        fee: 2500,
        min_order: 8000,
      },
    ])
    .execute();

  const products = {} as Record<DemoKey, string>;
  const actor = { tenantId, userId: null, branchId: null };
  const future = (days: number) =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  for (const p of DEMO_PRODUCTS) {
    const lots = 'lots' in p && p.lots;
    const row = await owner
      .insertInto('products')
      .values({
        tenant_id: tenantId,
        sku: p.key.toUpperCase(),
        name: p.name,
        unit: p.unit,
        is_weighable: p.unit === 'kg',
        description: null,
        category_id: null,
        brand_id: null,
        plu: null,
        ...(lots ? { tracks_lots: true, tracks_expiry: true } : {}),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    products[p.key] = row.id;
    await owner
      .insertInto('prices')
      .values({ tenant_id: tenantId, price_list_id: list.id, product_id: row.id, price: p.price })
      .execute();
    if (p.stock === 0) continue;
    const lines = lots
      ? [
          {
            productId: row.id,
            quantity: p.stock / 2,
            unitCost: p.price / 2,
            lotCode: 'L-LEJOS',
            expiresOn: future(40),
          },
          {
            productId: row.id,
            quantity: p.stock / 2,
            unitCost: p.price / 2,
            lotCode: 'L-CERCA',
            expiresOn: future(5),
          },
        ]
      : [{ productId: row.id, quantity: p.stock, unitCost: p.price / 2 }];
    await recordMovement(db, actor, {
      idempotencyKey: `demo-${slug}-${p.key}`,
      type: 'RECEIPT',
      locationId: location.id,
      lines,
    });
  }
  await recordMovement(db, actor, {
    idempotencyKey: `demo-${slug}-cuarentena`,
    type: 'RECEIPT',
    locationId: quarantine.id,
    lines: [{ productId: products.aceite, quantity: 10, unitCost: 1400 }],
  });

  return {
    tenantId,
    branchId: branch.id,
    locationId: location.id,
    products,
    async customer(externalId) {
      // Como el canal: un mismo id es siempre el mismo cliente, con una sola conversación.
      const existing = await db
        .selectFrom('customers')
        .innerJoin('conversations', (j) =>
          j
            .onRef('conversations.tenant_id', '=', 'customers.tenant_id')
            .onRef('conversations.customer_id', '=', 'customers.id'),
        )
        .select(['customers.id as customerId', 'conversations.id as conversationId'])
        .where('customers.tenant_id', '=', tenantId)
        .where('customers.external_id', '=', externalId)
        .executeTakeFirst();
      if (existing) return existing;
      const customer = await db
        .insertInto('customers')
        .values({ tenant_id: tenantId, external_id: externalId, name: 'Cliente' })
        .returning('id')
        .executeTakeFirstOrThrow();
      const conversation = await db
        .insertInto('conversations')
        .values({ tenant_id: tenantId, customer_id: customer.id, last_inbound_at: new Date() })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { customerId: customer.id, conversationId: conversation.id };
    },
  };
}

/**
 * Guarda un mensaje de la conversación como lo haría el canal (para que el bot vea el historial).
 * Respeta `messages_direction_fields`: los entrantes llevan un id externo (inventado, único) y los
 * salientes, su propósito (`reply`).
 */
export async function storeMessage(
  db: Db,
  store: { tenantId: string },
  conversationId: string,
  direction: 'in' | 'out',
  body: string,
  extra: { kind?: string; choice?: string } = {},
): Promise<string> {
  const row = await db
    .insertInto('messages')
    .values({
      tenant_id: store.tenantId,
      conversation_id: conversationId,
      direction,
      external_id: direction === 'in' ? `demo:${randomUUID()}` : null,
      purpose: direction === 'out' ? 'reply' : null,
      kind: extra.kind ?? 'text',
      body,
      payload: JSON.stringify(extra.choice ? { type: 'interactive', choice: extra.choice } : {}),
      status: direction === 'in' ? 'handled' : 'accepted',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}
