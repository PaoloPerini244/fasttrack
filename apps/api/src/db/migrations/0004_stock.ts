import { sql, type Kysely } from 'kysely';

// Núcleo de stock (📦 Reglas de negocio de stock): libro de movimientos inmutable, saldos por
// (ubicación, producto, lote) con costo promedio ponderado, lotes con vencimiento, operaciones con
// clave de idempotencia, transferencias con tránsito y la configuración de cada producto por sucursal.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('branches')
    .addColumn('allow_negative_stock', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
  // Las FK compuestas (tenant_id, location_id) y (tenant_id, branch_id, location_id) necesitan
  // estas claves únicas en locations.
  await db.schema
    .alterTable('locations')
    .addUniqueConstraint('locations_tenant_id_id_key', ['tenant_id', 'id'])
    .execute();
  await db.schema
    .alterTable('locations')
    .addUniqueConstraint('locations_tenant_branch_id_key', ['tenant_id', 'branch_id', 'id'])
    .execute();

  await db.schema
    .createTable('product_branch_settings')
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('min_stock', sql`numeric(14,3)`)
    .addColumn('reorder_point', sql`numeric(14,3)`)
    .addColumn('max_stock', sql`numeric(14,3)`)
    .addColumn('is_active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('product_branch_settings_pkey', [
      'tenant_id',
      'product_id',
      'branch_id',
    ])
    .addForeignKeyConstraint(
      'product_branch_settings_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'product_branch_settings_branch_fkey',
      ['tenant_id', 'branch_id'],
      'branches',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addCheckConstraint(
      'product_branch_settings_values_check',
      sql`coalesce(min_stock, 0) >= 0 and coalesce(reorder_point, 0) >= 0
        and (max_stock is null or max_stock >= coalesce(reorder_point, min_stock, 0))`,
    )
    .execute();

  await db.schema
    .createTable('lots')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('expires_on', 'date')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('lots_tenant_id_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('lots_tenant_product_code_key', ['tenant_id', 'product_id', 'code'])
    .addForeignKeyConstraint(
      'lots_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('restrict'),
    )
    .execute();

  // Una operación = un pedido de cambio de stock (un ingreso con varias líneas, una transferencia,
  // un contramovimiento). Su clave de idempotencia evita duplicar si el escáner o el bot reintentan.
  await db.schema
    .createTable('stock_operations')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('idempotency_key', 'text', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('request_hash', 'text', (c) => c.notNull())
    .addColumn('reason', 'text')
    .addColumn('document_ref', 'text')
    .addColumn('reverses_operation_id', 'uuid', (c) => c.unique())
    .addColumn('user_id', 'uuid', (c) => c.references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('stock_operations_tenant_id_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('stock_operations_tenant_key_key', ['tenant_id', 'idempotency_key'])
    .addForeignKeyConstraint(
      'stock_operations_reverses_fkey',
      ['tenant_id', 'reverses_operation_id'],
      'stock_operations',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'stock_operations_kind_check',
      sql`kind in ('movement', 'transfer_send', 'transfer_receive', 'reversal')`,
    )
    .execute();

  await db.schema
    .createTable('transfers')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('from_location_id', 'uuid', (c) => c.notNull())
    .addColumn('to_location_id', 'uuid', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('send_operation_id', 'uuid', (c) => c.notNull())
    .addColumn('receive_operation_id', 'uuid')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('received_at', 'timestamptz')
    .addUniqueConstraint('transfers_tenant_id_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'transfers_from_fkey',
      ['tenant_id', 'from_location_id'],
      'locations',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint('transfers_to_fkey', ['tenant_id', 'to_location_id'], 'locations', [
      'tenant_id',
      'id',
    ])
    .addForeignKeyConstraint(
      'transfers_send_fkey',
      ['tenant_id', 'send_operation_id'],
      'stock_operations',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'transfers_receive_fkey',
      ['tenant_id', 'receive_operation_id'],
      'stock_operations',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'transfers_status_check',
      sql`status in ('in_transit', 'received', 'cancelled')`,
    )
    .addCheckConstraint('transfers_distinct_check', sql`from_location_id <> to_location_id`)
    .execute();
  await db.schema
    .createIndex('transfers_status_idx')
    .on('transfers')
    .columns(['tenant_id', 'status', 'created_at'])
    .execute();

  await db.schema
    .createTable('transfer_lines')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('transfer_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('lot_id', 'uuid')
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('unit_cost', sql`numeric(14,4)`, (c) => c.notNull())
    .addColumn('received_quantity', sql`numeric(14,3)`)
    .addForeignKeyConstraint(
      'transfer_lines_transfer_fkey',
      ['tenant_id', 'transfer_id'],
      'transfers',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addForeignKeyConstraint(
      'transfer_lines_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint('transfer_lines_lot_fkey', ['tenant_id', 'lot_id'], 'lots', [
      'tenant_id',
      'id',
    ])
    .addCheckConstraint('transfer_lines_quantity_check', sql`quantity > 0`)
    .addCheckConstraint(
      'transfer_lines_received_check',
      sql`received_quantity is null or (received_quantity >= 0 and received_quantity <= quantity)`,
    )
    .execute();
  await db.schema
    .createIndex('transfer_lines_transfer_idx')
    .on('transfer_lines')
    .columns(['tenant_id', 'transfer_id'])
    .execute();

  // Saldos: una fila por (ubicación, producto, lote); sin lote, lot_id es null y NULLS NOT DISTINCT
  // hace que también sea única. Se bloquean con select … for update en cada movimiento.
  await db.schema
    .createTable('stock_balances')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('location_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('lot_id', 'uuid')
    .addColumn('on_hand', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(0))
    .addColumn('reserved', sql`numeric(14,3)`, (c) => c.notNull().defaultTo(0))
    .addColumn('avg_cost', sql`numeric(14,4)`, (c) => c.notNull().defaultTo(0))
    .addColumn('version', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addForeignKeyConstraint(
      'stock_balances_location_fkey',
      ['tenant_id', 'branch_id', 'location_id'],
      'locations',
      ['tenant_id', 'branch_id', 'id'],
    )
    .addForeignKeyConstraint(
      'stock_balances_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint('stock_balances_lot_fkey', ['tenant_id', 'lot_id'], 'lots', [
      'tenant_id',
      'id',
    ])
    .addCheckConstraint('stock_balances_reserved_check', sql`reserved >= 0`)
    .addCheckConstraint('stock_balances_avg_cost_check', sql`avg_cost >= 0`)
    .execute();
  await sql`
    alter table stock_balances add constraint stock_balances_key
    unique nulls not distinct (tenant_id, location_id, product_id, lot_id)
  `.execute(db);
  await db.schema
    .createIndex('stock_balances_product_idx')
    .on('stock_balances')
    .columns(['tenant_id', 'product_id', 'branch_id'])
    .execute();

  // Libro de movimientos: no se edita ni se borra (trigger); un error se corrige con un
  // contramovimiento que apunta al original (reverses_movement_id, único: una sola vez).
  await db.schema
    .createTable('stock_movements')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('seq', 'bigint', (c) => c.generatedAlwaysAsIdentity())
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('operation_id', 'uuid', (c) => c.notNull())
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('location_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('lot_id', 'uuid')
    .addColumn('type', 'text', (c) => c.notNull())
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('unit_cost', sql`numeric(14,4)`, (c) => c.notNull())
    .addColumn('balance_after', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('avg_cost_after', sql`numeric(14,4)`, (c) => c.notNull())
    .addColumn('needs_review', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('transfer_id', 'uuid')
    .addColumn('reverses_movement_id', 'uuid', (c) => c.unique())
    .addColumn('user_id', 'uuid', (c) => c.references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('stock_movements_tenant_id_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'stock_movements_operation_fkey',
      ['tenant_id', 'operation_id'],
      'stock_operations',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'stock_movements_location_fkey',
      ['tenant_id', 'branch_id', 'location_id'],
      'locations',
      ['tenant_id', 'branch_id', 'id'],
    )
    .addForeignKeyConstraint(
      'stock_movements_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint('stock_movements_lot_fkey', ['tenant_id', 'lot_id'], 'lots', [
      'tenant_id',
      'id',
    ])
    .addForeignKeyConstraint(
      'stock_movements_transfer_fkey',
      ['tenant_id', 'transfer_id'],
      'transfers',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'stock_movements_reverses_fkey',
      ['tenant_id', 'reverses_movement_id'],
      'stock_movements',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'stock_movements_type_check',
      sql`type in ('RECEIPT', 'CUSTOMER_RETURN', 'TRANSFER_IN', 'TRANSFER_OUT', 'SALE',
        'SUPPLIER_RETURN', 'WASTE', 'EXPIRY', 'ADJUSTMENT')`,
    )
    .addCheckConstraint('stock_movements_quantity_check', sql`quantity <> 0`)
    .addCheckConstraint('stock_movements_unit_cost_check', sql`unit_cost >= 0`)
    .execute();
  await db.schema
    .createIndex('stock_movements_kardex_idx')
    .on('stock_movements')
    .columns(['tenant_id', 'product_id', 'created_at'])
    .execute();
  await db.schema
    .createIndex('stock_movements_operation_idx')
    .on('stock_movements')
    .columns(['tenant_id', 'operation_id'])
    .execute();
  await sql`
    create function stock_movements_append_only() returns trigger language plpgsql as $$
    begin
      raise exception 'stock_movements es de solo agregar' using errcode = '42501';
    end $$
  `.execute(db);
  await sql`
    create trigger stock_movements_append_only before update or delete on stock_movements
    for each row execute function stock_movements_append_only()`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`drop trigger stock_movements_append_only on stock_movements`.execute(db);
  await sql`drop function stock_movements_append_only()`.execute(db);
  for (const table of [
    'stock_movements',
    'stock_balances',
    'transfer_lines',
    'transfers',
    'stock_operations',
    'lots',
    'product_branch_settings',
  ]) {
    await db.schema.dropTable(table).execute();
  }
  await db.schema
    .alterTable('locations')
    .dropConstraint('locations_tenant_branch_id_key')
    .execute();
  await db.schema.alterTable('locations').dropConstraint('locations_tenant_id_id_key').execute();
  await db.schema.alterTable('branches').dropColumn('allow_negative_stock').execute();
}
