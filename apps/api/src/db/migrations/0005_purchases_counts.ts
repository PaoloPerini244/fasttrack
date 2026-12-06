import { sql, type Kysely } from 'kysely';

// Operaciones de depósito (📦 Reglas de negocio de stock › 10 y 11): órdenes de compra con
// recepciones parciales y sus diferencias, inventario físico ciego con recuento y aprobación, y los
// umbrales de cada negocio. El stock lo mueve siempre el servicio de inventario: acá solo se guarda
// qué operación generó cada recepción o ajuste.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tenants')
    .addColumn('count_recount_quantity', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(10))
    .addColumn('count_recount_value', sql`numeric(14,2)`, (c) => c.notNull().defaultTo(20000))
    .addColumn('manager_adjust_limit', sql`numeric(14,2)`, (c) => c.notNull().defaultTo(100000))
    .execute();

  // ── Compras ────────────────────────────────────────────────────────────────
  await db.schema
    .createTable('purchase_orders')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('number', 'bigint', (c) => c.notNull().generatedAlwaysAsIdentity())
    .addColumn('supplier_id', 'uuid', (c) => c.notNull())
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('location_id', 'uuid', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('open'))
    .addColumn('notes', 'text')
    .addColumn('created_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('purchase_orders_tenant_id_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'purchase_orders_supplier_fkey',
      ['tenant_id', 'supplier_id'],
      'suppliers',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'purchase_orders_location_fkey',
      ['tenant_id', 'branch_id', 'location_id'],
      'locations',
      ['tenant_id', 'branch_id', 'id'],
    )
    .addCheckConstraint(
      'purchase_orders_status_check',
      sql`status in ('open', 'partial', 'received', 'closed', 'cancelled')`,
    )
    .execute();
  await db.schema
    .createIndex('purchase_orders_status_idx')
    .on('purchase_orders')
    .columns(['tenant_id', 'status', 'created_at'])
    .execute();

  await db.schema
    .createTable('purchase_order_lines')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('order_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('unit_cost', sql`numeric(14,4)`, (c) => c.notNull())
    .addColumn('received_quantity', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(0))
    .addColumn('damaged_quantity', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(0))
    .addUniqueConstraint('purchase_order_lines_tenant_id_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('purchase_order_lines_product_key', ['order_id', 'product_id'])
    .addForeignKeyConstraint(
      'purchase_order_lines_order_fkey',
      ['tenant_id', 'order_id'],
      'purchase_orders',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'purchase_order_lines_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint('purchase_order_lines_quantity_check', sql`quantity > 0`)
    .addCheckConstraint(
      'purchase_order_lines_received_check',
      sql`unit_cost >= 0 and received_quantity >= 0 and damaged_quantity >= 0`,
    )
    .execute();

  await db.schema
    .createTable('receipts')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('order_id', 'uuid', (c) => c.notNull())
    .addColumn('operation_id', 'uuid', (c) => c.notNull().unique())
    .addColumn('notes', 'text')
    .addColumn('user_id', 'uuid', (c) => c.references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('receipts_tenant_id_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'receipts_order_fkey',
      ['tenant_id', 'order_id'],
      'purchase_orders',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'receipts_operation_fkey',
      ['tenant_id', 'operation_id'],
      'stock_operations',
      ['tenant_id', 'id'],
    )
    .execute();
  await db.schema
    .createIndex('receipts_order_idx')
    .on('receipts')
    .columns(['tenant_id', 'order_id'])
    .execute();

  await db.schema
    .createTable('receipt_lines')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('receipt_id', 'uuid', (c) => c.notNull())
    .addColumn('order_line_id', 'uuid')
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('damaged', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(0))
    .addColumn('unit_cost', sql`numeric(14,4)`, (c) => c.notNull())
    .addColumn('lot_code', 'text')
    .addColumn('expires_on', 'date')
    .addForeignKeyConstraint(
      'receipt_lines_receipt_fkey',
      ['tenant_id', 'receipt_id'],
      'receipts',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'receipt_lines_order_line_fkey',
      ['tenant_id', 'order_line_id'],
      'purchase_order_lines',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'receipt_lines_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'receipt_lines_quantity_check',
      sql`quantity >= 0 and damaged >= 0 and quantity + damaged > 0 and unit_cost >= 0`,
    )
    .execute();
  await db.schema
    .createIndex('receipt_lines_receipt_idx')
    .on('receipt_lines')
    .columns(['tenant_id', 'receipt_id'])
    .execute();

  // ── Inventario físico ──────────────────────────────────────────────────────
  await db.schema
    .createTable('inventory_counts')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('number', 'bigint', (c) => c.notNull().generatedAlwaysAsIdentity())
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('location_id', 'uuid', (c) => c.notNull())
    .addColumn('scope', 'text', (c) => c.notNull())
    .addColumn('category_id', 'uuid')
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('counting'))
    // Último movimiento del libro al tomar la foto: los posteriores se descuentan al comparar.
    .addColumn('snapshot_seq', 'bigint', (c) => c.notNull())
    .addColumn('notes', 'text')
    .addColumn('created_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('submitted_at', 'timestamptz')
    .addColumn('approved_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('approved_at', 'timestamptz')
    .addColumn('operation_id', 'uuid')
    .addUniqueConstraint('inventory_counts_tenant_id_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'inventory_counts_location_fkey',
      ['tenant_id', 'branch_id', 'location_id'],
      'locations',
      ['tenant_id', 'branch_id', 'id'],
    )
    .addForeignKeyConstraint(
      'inventory_counts_category_fkey',
      ['tenant_id', 'category_id'],
      'categories',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'inventory_counts_operation_fkey',
      ['tenant_id', 'operation_id'],
      'stock_operations',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'inventory_counts_scope_check',
      sql`scope in ('cycle', 'full') and (scope = 'full' or category_id is not null)`,
    )
    .addCheckConstraint(
      'inventory_counts_status_check',
      sql`status in ('counting', 'recount', 'review', 'approved', 'cancelled')`,
    )
    .execute();
  // Un solo conteo abierto por ubicación: dos a la vez se pisarían los ajustes.
  await sql`
    create unique index inventory_counts_open_location_key on inventory_counts (tenant_id, location_id)
    where status in ('counting', 'recount', 'review')
  `.execute(db);

  await db.schema
    .createTable('inventory_count_lines')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('count_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('expected', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('unit_cost', sql`numeric(14,4)`, (c) => c.notNull())
    .addColumn('counted', sql`numeric(14,3)`)
    .addColumn('counted_at', 'timestamptz')
    .addColumn('recount', sql`numeric(14,3)`)
    .addColumn('recounted_at', 'timestamptz')
    .addColumn('needs_recount', 'boolean', (c) => c.notNull().defaultTo(false))
    .addUniqueConstraint('inventory_count_lines_product_key', ['count_id', 'product_id'])
    .addForeignKeyConstraint(
      'inventory_count_lines_count_fkey',
      ['tenant_id', 'count_id'],
      'inventory_counts',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'inventory_count_lines_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'inventory_count_lines_quantity_check',
      sql`counted >= 0 and recount >= 0 and unit_cost >= 0`,
    )
    .execute();

  // Movimientos de una ubicación después de la foto de un conteo.
  await db.schema
    .createIndex('stock_movements_location_seq_idx')
    .on('stock_movements')
    .columns(['tenant_id', 'location_id', 'product_id', 'seq'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('stock_movements_location_seq_idx').execute();
  for (const table of [
    'inventory_count_lines',
    'inventory_counts',
    'receipt_lines',
    'receipts',
    'purchase_order_lines',
    'purchase_orders',
  ]) {
    await db.schema.dropTable(table).execute();
  }
  await db.schema
    .alterTable('tenants')
    .dropColumn('count_recount_quantity')
    .dropColumn('count_recount_value')
    .dropColumn('manager_adjust_limit')
    .execute();
}
