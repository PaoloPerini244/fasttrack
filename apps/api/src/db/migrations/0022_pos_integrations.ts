import { sql, type Kysely } from 'kysely';

// Integración de caja (Berry y otros puntos de venta): una clave de API por integración (en la base
// solo su SHA-256), un secreto de firma cifrado (AES-GCM) y la sucursal, la ubicación y la lista de
// precios de donde vende. `pos_documents` ata cada venta, devolución, merma o anulación del punto
// de venta con su operación de stock, para encontrar la venta original y no duplicar.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('pos_integrations')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('location_id', 'uuid', (c) => c.notNull().references('locations.id'))
    .addColumn('price_list_id', 'uuid', (c) => c.notNull())
    .addColumn('key_prefix', 'text', (c) => c.notNull())
    .addColumn('key_hash', 'text', (c) => c.notNull().unique())
    .addColumn('signing_secret_enc', 'text', (c) => c.notNull())
    .addColumn('scopes', sql`text[]`, (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('active'))
    .addColumn('last_used_at', 'timestamptz')
    .addColumn('revoked_at', 'timestamptz')
    .addColumn('created_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('pos_integrations_tenant_id_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'pos_integrations_branch_fkey',
      ['tenant_id', 'branch_id'],
      'branches',
      ['tenant_id', 'id'],
    )
    .addForeignKeyConstraint(
      'pos_integrations_price_list_fkey',
      ['tenant_id', 'price_list_id'],
      'price_lists',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint('pos_integrations_status_check', sql`status in ('active', 'revoked')`)
    .addCheckConstraint(
      'pos_integrations_scopes_check',
      sql`scopes <@ array['catalog.read', 'catalog.write', 'stock.read', 'stock.sales']::text[]`,
    )
    .execute();
  await db.schema
    .createIndex('pos_integrations_tenant_idx')
    .on('pos_integrations')
    .columns(['tenant_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('pos_documents')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('integration_id', 'uuid', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('external_id', 'text', (c) => c.notNull())
    .addColumn('sale_external_id', 'text', (c) => c.notNull())
    .addColumn('operation_id', 'uuid', (c) =>
      c.notNull().unique().references('stock_operations.id'),
    )
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addForeignKeyConstraint(
      'pos_documents_integration_fkey',
      ['tenant_id', 'integration_id'],
      'pos_integrations',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'pos_documents_kind_check',
      sql`kind in ('sale', 'return', 'waste', 'void')`,
    )
    .addUniqueConstraint('pos_documents_external_key', ['integration_id', 'kind', 'external_id'])
    .execute();
  await db.schema
    .createIndex('pos_documents_sale_idx')
    .on('pos_documents')
    .columns(['integration_id', 'sale_external_id'])
    .execute();

  // Catálogo incremental por cursor: un código o un precio que cambia «toca» su producto.
  await sql`
    create function touch_product_from_child() returns trigger language plpgsql as $$
    begin
      update products set updated_at = now()
        where id = coalesce(new.product_id, old.product_id);
      if tg_op = 'UPDATE' and new.product_id <> old.product_id then
        update products set updated_at = now() where id = old.product_id;
      end if;
      return null;
    end $$`.execute(db);
  for (const table of ['product_barcodes', 'prices']) {
    await sql`
      create trigger ${sql.raw(`${table}_touch_product`)}
        after insert or update or delete on ${sql.table(table)}
        for each row execute function touch_product_from_child()`.execute(db);
  }
  await db.schema
    .createIndex('products_tenant_updated_idx')
    .on('products')
    .columns(['tenant_id', 'updated_at', 'id'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('products_tenant_updated_idx').execute();
  for (const table of ['product_barcodes', 'prices']) {
    await sql`drop trigger ${sql.raw(`${table}_touch_product`)} on ${sql.table(table)}`.execute(db);
  }
  await sql`drop function touch_product_from_child()`.execute(db);
  await db.schema.dropTable('pos_documents').execute();
  await db.schema.dropTable('pos_integrations').execute();
}
