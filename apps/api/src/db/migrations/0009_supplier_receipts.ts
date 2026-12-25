import { sql, type Kysely } from 'kysely';

// Recepción automática desde el mensaje del proveedor (Hito 8.5). Cada mensaje (WhatsApp o MCP)
// deja una fila en `supplier_receipts`, única por canal y referencia (wamid o id del pedido MCP):
// `registered` si coincidió con la orden y se recibió sola; `draft` si hay diferencias y espera
// que alguien la confirme (`confirmed`) o la descarte (`discarded`).
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tenants')
    // Diferencia de precio aceptada contra la orden (0.02 = 2 %).
    .addColumn('receipt_price_tolerance', sql`numeric(5,4)`, (c) => c.notNull().defaultTo(0.02))
    .execute();

  // El proveedor se reconoce por `phone` (E.164) la primera vez y después por su BSUID.
  await db.schema.alterTable('suppliers').addColumn('wa_bsuid', 'text').execute();
  await db.schema
    .createIndex('suppliers_wa_bsuid_key')
    .on('suppliers')
    .columns(['tenant_id', 'wa_bsuid'])
    .unique()
    .where(sql.ref('wa_bsuid'), 'is not', null)
    .execute();

  // Quién y por dónde cargó cada recepción, con el texto original.
  await db.schema
    .alterTable('receipts')
    .addColumn('channel', 'text', (c) => c.notNull().defaultTo('panel'))
    .addColumn('source_text', 'text')
    .execute();
  await db.schema
    .alterTable('receipts')
    .addCheckConstraint('receipts_channel', sql`channel in ('panel', 'whatsapp', 'mcp')`)
    .execute();

  await db.schema
    .createTable('supplier_receipts')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('supplier_id', 'uuid', (c) => c.notNull().references('suppliers.id'))
    .addColumn('channel', 'text', (c) => c.notNull())
    .addColumn('source_ref', 'text', (c) => c.notNull())
    .addColumn('source_text', 'text', (c) => c.notNull())
    .addColumn('order_id', 'uuid', (c) => c.references('purchase_orders.id'))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('draft'))
    // Lo que se entendió del mensaje, línea por línea, con lo que no coincidió (`issues`).
    .addColumn('lines', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('issues', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn('receipt_id', 'uuid', (c) => c.references('receipts.id'))
    .addColumn('created_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('resolved_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('resolved_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('supplier_receipts_source_key', ['tenant_id', 'channel', 'source_ref'])
    .addCheckConstraint('supplier_receipts_channel', sql`channel in ('whatsapp', 'mcp')`)
    .addCheckConstraint(
      'supplier_receipts_status',
      sql`status in ('registered', 'draft', 'confirmed', 'discarded')`,
    )
    .addCheckConstraint(
      'supplier_receipts_receipt',
      sql`(status in ('registered', 'confirmed')) = (receipt_id is not null)`,
    )
    .execute();
  await db.schema
    .createIndex('supplier_receipts_pending_idx')
    .on('supplier_receipts')
    .columns(['tenant_id', 'created_at'])
    .where(sql.ref('status'), '=', 'draft')
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('supplier_receipts').execute();
  await db.schema.alterTable('receipts').dropConstraint('receipts_channel').execute();
  await db.schema.alterTable('receipts').dropColumn('channel').dropColumn('source_text').execute();
  await db.schema.dropIndex('suppliers_wa_bsuid_key').execute();
  await db.schema.alterTable('suppliers').dropColumn('wa_bsuid').execute();
  await db.schema.alterTable('tenants').dropColumn('receipt_price_tolerance').execute();
}
