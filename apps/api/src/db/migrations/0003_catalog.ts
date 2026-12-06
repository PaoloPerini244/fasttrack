import { sql, type Kysely } from 'kysely';

// Catálogo: categorías, marcas, productos (por unidad, kilo o litro; pesables con PLU de balanza),
// códigos de barras con factor de presentación, sinónimos para el bot, proveedores y listas de
// precios con vigencia. La búsqueda tolera errores de tipeo con pg_trgm sobre el nombre normalizado
// (minúsculas y sin acentos, con unaccent).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`create extension if not exists pg_trgm`.execute(db);
  await sql`create extension if not exists unaccent`.execute(db);
  await sql`create extension if not exists btree_gist`.execute(db);
  // unaccent() no es IMMUTABLE (depende del search_path); con el diccionario calificado sí lo es,
  // y así puede usarse en columnas generadas e índices.
  await sql`
    create function catalog_norm(text) returns text
    language sql immutable parallel safe strict
    as $$ select lower(public.unaccent('public.unaccent'::regdictionary, $1)) $$
  `.execute(db);

  await db.schema
    .createTable('categories')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) =>
      c.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('parent_id', 'uuid')
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('is_active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('categories_tenant_id_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('categories_tenant_name_key', ['tenant_id', 'name'])
    .addForeignKeyConstraint(
      'categories_parent_fkey',
      ['tenant_id', 'parent_id'],
      'categories',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('restrict'),
    )
    .addCheckConstraint('categories_not_own_parent', sql`parent_id is distinct from id`)
    .execute();
  await db.schema
    .createIndex('categories_parent_idx')
    .on('categories')
    .columns(['tenant_id', 'parent_id'])
    .execute();

  for (const table of ['brands', 'suppliers'] as const) {
    await db.schema
      .createTable(table)
      .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
      .addColumn('tenant_id', 'uuid', (c) =>
        c.notNull().references('tenants.id').onDelete('restrict'),
      )
      .addColumn('name', 'text', (c) => c.notNull())
      .$call((t) =>
        table === 'suppliers'
          ? t
              .addColumn('tax_id', 'text')
              .addColumn('phone', 'text')
              .addColumn('email', 'text')
              .addColumn('notes', 'text')
          : t,
      )
      .addColumn('is_active', 'boolean', (c) => c.notNull().defaultTo(true))
      .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
      .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
      .addUniqueConstraint(`${table}_tenant_id_id_key`, ['tenant_id', 'id'])
      .addUniqueConstraint(`${table}_tenant_name_key`, ['tenant_id', 'name'])
      .execute();
  }

  await db.schema
    .createTable('products')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) =>
      c.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('sku', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('name_norm', 'text', (c) => c.generatedAlwaysAs(sql`catalog_norm(name)`).stored())
    .addColumn('description', 'text')
    .addColumn('category_id', 'uuid')
    .addColumn('brand_id', 'uuid')
    .addColumn('unit', 'text', (c) => c.notNull().defaultTo('unit'))
    .addColumn('is_weighable', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('plu', 'text')
    .addColumn('vat_rate', sql`numeric(5,2)`, (c) => c.notNull().defaultTo(21))
    .addColumn('tracks_lots', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('tracks_expiry', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('is_active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('products_tenant_id_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('products_tenant_sku_key', ['tenant_id', 'sku'])
    .addUniqueConstraint('products_tenant_plu_key', ['tenant_id', 'plu'])
    .addForeignKeyConstraint(
      'products_category_fkey',
      ['tenant_id', 'category_id'],
      'categories',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('restrict'),
    )
    .addForeignKeyConstraint(
      'products_brand_fkey',
      ['tenant_id', 'brand_id'],
      'brands',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('restrict'),
    )
    .addCheckConstraint('products_unit_check', sql`unit in ('unit', 'kg', 'l')`)
    .addCheckConstraint('products_weighable_kg', sql`not is_weighable or unit = 'kg'`)
    .addCheckConstraint('products_plu_weighable', sql`plu is null or is_weighable`)
    .addCheckConstraint('products_plu_format', sql`plu ~ '^[0-9]{1,5}$'`)
    .addCheckConstraint('products_vat_rate_check', sql`vat_rate >= 0 and vat_rate <= 100`)
    .execute();
  await db.schema
    .createIndex('products_category_idx')
    .on('products')
    .columns(['tenant_id', 'category_id'])
    .execute();
  await db.schema
    .createIndex('products_brand_idx')
    .on('products')
    .columns(['tenant_id', 'brand_id'])
    .execute();
  await sql`create index products_name_trgm_idx on products using gin (name_norm gin_trgm_ops)`.execute(
    db,
  );

  await db.schema
    .createTable('product_barcodes')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('factor', sql`numeric(12,3)`, (c) => c.notNull().defaultTo(1))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addForeignKeyConstraint(
      'product_barcodes_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addUniqueConstraint('product_barcodes_tenant_code_key', ['tenant_id', 'code'])
    .addCheckConstraint(
      'product_barcodes_kind_check',
      sql`kind in ('ean13', 'ean8', 'upca', 'gtin14', 'internal')`,
    )
    .addCheckConstraint('product_barcodes_factor_check', sql`factor > 0`)
    .execute();
  await db.schema
    .createIndex('product_barcodes_product_idx')
    .on('product_barcodes')
    .columns(['tenant_id', 'product_id'])
    .execute();

  await db.schema
    .createTable('product_synonyms')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('term', 'text', (c) => c.notNull())
    .addColumn('term_norm', 'text', (c) => c.generatedAlwaysAs(sql`catalog_norm(term)`).stored())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addForeignKeyConstraint(
      'product_synonyms_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addUniqueConstraint('product_synonyms_product_term_key', [
      'tenant_id',
      'product_id',
      'term_norm',
    ])
    .execute();
  await sql`create index product_synonyms_term_trgm_idx on product_synonyms using gin (term_norm gin_trgm_ops)`.execute(
    db,
  );

  await db.schema
    .createTable('supplier_products')
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('supplier_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('supplier_code', 'text')
    .addColumn('last_cost', sql`numeric(14,2)`)
    .addColumn('purchase_factor', sql`numeric(12,3)`, (c) => c.notNull().defaultTo(1))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('supplier_products_pkey', ['tenant_id', 'supplier_id', 'product_id'])
    .addForeignKeyConstraint(
      'supplier_products_supplier_fkey',
      ['tenant_id', 'supplier_id'],
      'suppliers',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('restrict'),
    )
    .addForeignKeyConstraint(
      'supplier_products_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addCheckConstraint('supplier_products_cost_check', sql`last_cost is null or last_cost >= 0`)
    .addCheckConstraint('supplier_products_factor_check', sql`purchase_factor > 0`)
    .execute();
  await db.schema
    .createIndex('supplier_products_product_idx')
    .on('supplier_products')
    .columns(['tenant_id', 'product_id'])
    .execute();

  await db.schema
    .createTable('price_lists')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) =>
      c.notNull().references('tenants.id').onDelete('restrict'),
    )
    .addColumn('code', 'text', (c) => c.notNull())
    .addColumn('name', 'text', (c) => c.notNull())
    .addColumn('is_default', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('is_active', 'boolean', (c) => c.notNull().defaultTo(true))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('price_lists_tenant_id_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('price_lists_tenant_code_key', ['tenant_id', 'code'])
    .execute();
  await db.schema
    .createIndex('price_lists_one_default_key')
    .on('price_lists')
    .column('tenant_id')
    .unique()
    .where(sql.ref('is_default'), '=', true)
    .execute();

  // Historial de precios (con IVA): no se pisan, se cierran. La restricción de exclusión impide
  // dos precios vigentes a la vez para el mismo producto en la misma lista.
  await db.schema
    .createTable('prices')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('price_list_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('price', sql`numeric(14,2)`, (c) => c.notNull())
    .addColumn('valid_from', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('valid_to', 'timestamptz')
    .addColumn('created_by', 'uuid', (c) => c.references('users.id').onDelete('set null'))
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addForeignKeyConstraint(
      'prices_price_list_fkey',
      ['tenant_id', 'price_list_id'],
      'price_lists',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('restrict'),
    )
    .addForeignKeyConstraint(
      'prices_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
      (fk) => fk.onDelete('cascade'),
    )
    .addCheckConstraint('prices_price_check', sql`price >= 0`)
    .addCheckConstraint('prices_range_check', sql`valid_to is null or valid_to > valid_from`)
    .execute();
  await sql`
    alter table prices add constraint prices_no_overlap exclude using gist (
      price_list_id with =,
      product_id with =,
      tstzrange(valid_from, valid_to) with &&
    )
  `.execute(db);
  await db.schema
    .createIndex('prices_product_idx')
    .on('prices')
    .columns(['tenant_id', 'product_id'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const table of [
    'prices',
    'price_lists',
    'supplier_products',
    'product_synonyms',
    'product_barcodes',
    'products',
    'suppliers',
    'brands',
    'categories',
  ]) {
    await db.schema.dropTable(table).execute();
  }
  await sql`drop function catalog_norm(text)`.execute(db);
}
