import { sql, type Kysely } from 'kysely';

/** Vencimiento de reservas (trabajo programado). El bot corre dentro de la cola `wa-inbound`. */
export const RESERVATION_EXPIRY_QUEUE = 'reservation-expiry';

// Bot y pedidos (Hito 8): zonas de envío, pedidos (el carrito es un pedido en `cart`), líneas,
// reservas de stock con vencimiento y el gasto de Claude por mensaje (`llm_usage`).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`select pgboss.create_queue(${RESERVATION_EXPIRY_QUEUE}, '{"policy":"standard"}'::jsonb)`.execute(
    db,
  );

  // ── Zonas de envío: cada una la entrega una sucursal; se reconoce por palabras de la dirección ──
  await db.schema
    .createTable('delivery_zones')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('keywords', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn('fee', sql`numeric(14,2)`, (c) => c.notNull().defaultTo(0))
    .addColumn('min_order', sql`numeric(14,2)`, (c) => c.notNull().defaultTo(0))
    .addColumn('is_active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('delivery_zones_tenant_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('delivery_zones_tenant_name_key', ['tenant_id', 'name'])
    .addForeignKeyConstraint('delivery_zones_branch_fkey', ['branch_id'], 'branches', ['id'])
    .addCheckConstraint('delivery_zones_amounts', sql`fee >= 0 and min_order >= 0`)
    .execute();

  // ── Pedidos: `cart` (borrador del bot) → `confirmed` (con reserva y vencimiento) → `paid` →
  //    `delivered`; o `cancelled` / `expired`. Un solo carrito abierto por cliente. ──
  await db.schema
    .createTable('orders')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('number', 'integer', (c) => c.generatedAlwaysAsIdentity())
    .addColumn('customer_id', 'uuid', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('cart'))
    .addColumn('address', 'text')
    .addColumn('zone_id', 'uuid')
    .addColumn('branch_id', 'uuid')
    .addColumn('subtotal', sql`numeric(14,2)`)
    .addColumn('delivery_fee', sql`numeric(14,2)`)
    .addColumn('total', sql`numeric(14,2)`)
    .addColumn('reserved_until', 'timestamptz')
    .addColumn('confirmed_at', 'timestamptz')
    .addColumn('closed_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('orders_tenant_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint('orders_customer_fkey', ['tenant_id', 'customer_id'], 'customers', [
      'tenant_id',
      'id',
    ])
    .addForeignKeyConstraint('orders_zone_fkey', ['tenant_id', 'zone_id'], 'delivery_zones', [
      'tenant_id',
      'id',
    ])
    .addCheckConstraint(
      'orders_status_check',
      sql`status in ('cart', 'confirmed', 'paid', 'delivered', 'cancelled', 'expired')`,
    )
    .addCheckConstraint(
      'orders_confirmed_complete',
      sql`status = 'cart' or (zone_id is not null and branch_id is not null and total is not null)`,
    )
    .execute();
  await db.schema
    .createIndex('orders_one_cart_key')
    .on('orders')
    .columns(['tenant_id', 'customer_id'])
    .unique()
    .where(sql.ref('status'), '=', 'cart')
    .execute();
  await db.schema
    .createIndex('orders_customer_idx')
    .on('orders')
    .columns(['tenant_id', 'customer_id', 'created_at'])
    .execute();
  // Lo que vence: solo los confirmados con fecha (el trabajo programado los recorre).
  await db.schema
    .createIndex('orders_reserved_until_idx')
    .on('orders')
    .column('reserved_until')
    .where(sql.ref('status'), '=', 'confirmed')
    .execute();

  // ── Líneas: el precio se congela al confirmar (en el carrito se recalcula con el vigente) ──
  await db.schema
    .createTable('order_lines')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('order_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('unit_price', sql`numeric(14,2)`)
    .addUniqueConstraint('order_lines_order_product_key', ['order_id', 'product_id'])
    .addForeignKeyConstraint(
      'order_lines_order_fkey',
      ['tenant_id', 'order_id'],
      'orders',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint('order_lines_product_fkey', ['product_id'], 'products', ['id'])
    .addCheckConstraint('order_lines_quantity_check', sql`quantity > 0`)
    .execute();

  // ── Reservas: qué saldo (ubicación y lote) quedó comprometido por cada pedido ──
  await db.schema
    .createTable('stock_reservations')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('order_id', 'uuid', (c) => c.notNull())
    .addColumn('balance_id', 'uuid', (c) => c.notNull().references('stock_balances.id'))
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('released_at', 'timestamptz')
    .addColumn('release_reason', 'text')
    .addForeignKeyConstraint('stock_reservations_order_fkey', ['tenant_id', 'order_id'], 'orders', [
      'tenant_id',
      'id',
    ])
    .addCheckConstraint('stock_reservations_quantity_check', sql`quantity > 0`)
    .addCheckConstraint(
      'stock_reservations_release_check',
      sql`(released_at is null) = (release_reason is null)`,
    )
    .execute();
  await db.schema
    .createIndex('stock_reservations_order_idx')
    .on('stock_reservations')
    .column('order_id')
    .execute();

  // ── Gasto de Claude: una fila por mensaje atendido por el bot ──
  await db.schema
    .createTable('llm_usage')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('conversation_id', 'uuid')
    .addColumn('message_id', 'uuid')
    .addColumn('model', 'text', (c) => c.notNull())
    .addColumn('rounds', 'integer', (c) => c.notNull())
    .addColumn('input_tokens', 'integer', (c) => c.notNull())
    .addColumn('output_tokens', 'integer', (c) => c.notNull())
    .addColumn('cache_read_tokens', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('cache_write_tokens', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('cost_usd', sql`numeric(12,6)`, (c) => c.notNull())
    .addColumn('ms', 'integer', (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createIndex('llm_usage_tenant_day_idx')
    .on('llm_usage')
    .columns(['tenant_id', 'created_at'])
    .execute();
  await db.schema
    .createIndex('llm_usage_message_key')
    .on('llm_usage')
    .column('message_id')
    .unique()
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('llm_usage').execute();
  await db.schema.dropTable('stock_reservations').execute();
  await db.schema.dropTable('order_lines').execute();
  await db.schema.dropTable('orders').execute();
  await db.schema.dropTable('delivery_zones').execute();
  await sql`select pgboss.delete_queue(${RESERVATION_EXPIRY_QUEUE})`.execute(db);
}
