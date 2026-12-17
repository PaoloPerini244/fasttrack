import { sql, type Kysely } from 'kysely';

export const REPLENISHMENT_QUEUE = 'replenishment';

// Reposición automática (Hito R4). El negocio elige cada cuánto se pide (diario, semanal o mensual,
// con día y hora entre 8 y 21 de su zona); el trabajo horario anota en `replenishment_items` lo
// que queda bajo mínimo o en el punto de pedido y, al cumplirse el período, arma una orden de
// compra `source='auto'` por proveedor y sucursal y un mail por proveedor. Arranca apagada.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tenants')
    .addColumn('replenishment_enabled', 'boolean', (c) => c.notNull().defaultTo(false))
    .addColumn('replenishment_frequency', 'text', (c) => c.notNull().defaultTo('weekly'))
    .addColumn('replenishment_weekday', 'smallint', (c) => c.notNull().defaultTo(1))
    .addColumn('replenishment_monthday', 'smallint', (c) => c.notNull().defaultTo(1))
    .addColumn('replenishment_hour', 'smallint', (c) => c.notNull().defaultTo(9))
    .addColumn('replenishment_last_run_at', 'timestamptz')
    .execute();
  await db.schema
    .alterTable('tenants')
    .addCheckConstraint(
      'tenants_replenishment_check',
      sql`replenishment_frequency in ('daily', 'weekly', 'monthly')
        and replenishment_weekday between 1 and 7
        and replenishment_monthday between 1 and 31
        and replenishment_hour between 8 and 21`,
    )
    .execute();

  await db.schema
    .alterTable('purchase_orders')
    .addColumn('source', 'text', (c) => c.notNull().defaultTo('manual'))
    .addColumn('sent_at', 'timestamptz')
    .addColumn('mail_delivery_id', 'uuid', (c) =>
      c.references('mail_deliveries.id').onDelete('set null'),
    )
    .execute();
  await db.schema
    .alterTable('purchase_orders')
    .addCheckConstraint('purchase_orders_source_check', sql`source in ('manual', 'auto')`)
    .execute();

  await db.schema
    .createTable('replenishment_items')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id').onDelete('cascade'))
    .addColumn('branch_id', 'uuid', (c) =>
      c.notNull().references('branches.id').onDelete('cascade'),
    )
    .addColumn('product_id', 'uuid', (c) =>
      c.notNull().references('products.id').onDelete('cascade'),
    )
    .addColumn('supplier_id', 'uuid', (c) => c.references('suppliers.id').onDelete('set null'))
    .addColumn('first_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('last_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('excluded_at', 'timestamptz')
    .addColumn('excluded_by', 'uuid', (c) => c.references('users.id').onDelete('set null'))
    .execute();
  // Un pendiente por producto y sucursal: al enviarse (o al sacarse) la fila se borra.
  await db.schema
    .createIndex('replenishment_items_uq')
    .on('replenishment_items')
    .columns(['tenant_id', 'branch_id', 'product_id'])
    .unique()
    .execute();
  await sql`select pgboss.create_queue(${REPLENISHMENT_QUEUE}, '{"policy":"singleton"}'::jsonb)`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`select pgboss.delete_queue(${REPLENISHMENT_QUEUE})`.execute(db);
  await db.schema.dropTable('replenishment_items').execute();
  await db.schema
    .alterTable('purchase_orders')
    .dropConstraint('purchase_orders_source_check')
    .execute();
  await db.schema
    .alterTable('purchase_orders')
    .dropColumn('mail_delivery_id')
    .dropColumn('sent_at')
    .dropColumn('source')
    .execute();
  await db.schema.alterTable('tenants').dropConstraint('tenants_replenishment_check').execute();
  await db.schema
    .alterTable('tenants')
    .dropColumn('replenishment_last_run_at')
    .dropColumn('replenishment_hour')
    .dropColumn('replenishment_monthday')
    .dropColumn('replenishment_weekday')
    .dropColumn('replenishment_frequency')
    .dropColumn('replenishment_enabled')
    .execute();
}
