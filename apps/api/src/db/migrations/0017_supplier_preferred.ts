import { sql, type Kysely } from 'kysely';

// Proveedor principal por producto: es al que la reposición automática le pide (Hito R4).
// Uno solo por producto, garantizado por un índice único parcial.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('supplier_products')
    .addColumn('is_preferred', 'boolean', (c) => c.notNull().defaultTo(false))
    .execute();
  await db.schema
    .createIndex('supplier_products_preferred_uq')
    .on('supplier_products')
    .columns(['tenant_id', 'product_id'])
    .unique()
    .where(sql.ref('is_preferred'), '=', true)
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('supplier_products_preferred_uq').execute();
  await db.schema.alterTable('supplier_products').dropColumn('is_preferred').execute();
}
