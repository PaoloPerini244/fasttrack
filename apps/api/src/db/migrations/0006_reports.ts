import { getConstructionPlans } from 'pg-boss';
import { sql, type Kysely } from 'kysely';

/** Colas del worker (sin particiones: viven en `pgboss.job_common` y no piden DDL al rol de la API). */
export const JOB_QUEUES = ['stock-snapshot', 'stock-alerts'] as const;

// Reportes y alertas (📦 Reglas de negocio de stock › 14): fotos diarias del stock valorizado,
// alertas de bajo mínimo y vencimientos, y la cola de trabajos de pg-boss. El esquema de pg-boss lo
// crea esta migración (como dueño); el worker arranca con `migrate: false` y usa el rol de la API.
// Al subir pg-boss de versión de esquema hace falta otra migración con `getMigrationPlans`.
export async function up(db: Kysely<unknown>): Promise<void> {
  // El plan trae su propio BEGIN/COMMIT: la migración ya corre en una transacción.
  const plan = getConstructionPlans('pgboss').replace(/^\s*(BEGIN|COMMIT);\s*$/gm, '');
  await sql.raw(plan).execute(db);
  for (const queue of JOB_QUEUES) {
    await sql`select pgboss.create_queue(${queue}, '{"policy":"standard"}'::jsonb)`.execute(db);
  }
  // El rol de la API (`fasttrack_app` salvo que se diga otro) trabaja con los datos de la cola.
  const appRole = process.env.DATABASE_APP_ROLE ?? 'fasttrack_app';
  await sql`
    do $$ begin
      if exists (select from pg_roles where rolname = ${sql.lit(appRole)}) then
        execute format('grant usage on schema pgboss to %I', ${sql.lit(appRole)});
        execute format('grant select, insert, update, delete on all tables in schema pgboss to %I', ${sql.lit(appRole)});
        execute format('grant usage, select on all sequences in schema pgboss to %I', ${sql.lit(appRole)});
        execute format('grant execute on all functions in schema pgboss to %I', ${sql.lit(appRole)});
      end if;
    end $$`.execute(db);

  await db.schema.alterTable('tenants').addColumn('alerts_checked_at', 'timestamptz').execute();

  // ── Fotos diarias: saldo y valor por ubicación y producto al cierre del día ──
  await db.schema
    .createTable('stock_daily_snapshots')
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('snapshot_date', 'date', (c) => c.notNull())
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('location_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('on_hand', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('value', sql`numeric(16,2)`, (c) => c.notNull())
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('stock_daily_snapshots_pkey', [
      'tenant_id',
      'snapshot_date',
      'location_id',
      'product_id',
    ])
    .addForeignKeyConstraint(
      'stock_daily_snapshots_location_fkey',
      ['tenant_id', 'branch_id', 'location_id'],
      'locations',
      ['tenant_id', 'branch_id', 'id'],
    )
    .addForeignKeyConstraint(
      'stock_daily_snapshots_product_fkey',
      ['tenant_id', 'product_id'],
      'products',
      ['tenant_id', 'id'],
    )
    .execute();

  // ── Alertas: una abierta por tipo, sucursal, producto y lote; se resuelven solas ──
  await db.schema
    .createTable('stock_alerts')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('kind', 'text', (c) =>
      c.notNull().check(sql`kind in ('below_min', 'expiring', 'expired')`),
    )
    .addColumn('branch_id', 'uuid', (c) => c.notNull())
    .addColumn('product_id', 'uuid', (c) => c.notNull())
    .addColumn('lot_id', 'uuid')
    .addColumn('quantity', sql`numeric(14,3)`, (c) => c.notNull())
    .addColumn('threshold', sql`numeric(14,3)`)
    .addColumn('expires_on', 'date')
    .addColumn('first_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('last_seen_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('resolved_at', 'timestamptz')
    .addForeignKeyConstraint('stock_alerts_branch_fkey', ['tenant_id', 'branch_id'], 'branches', [
      'tenant_id',
      'id',
    ])
    .addForeignKeyConstraint('stock_alerts_product_fkey', ['tenant_id', 'product_id'], 'products', [
      'tenant_id',
      'id',
    ])
    .execute();
  await sql`
    create unique index stock_alerts_open_key
      on stock_alerts (tenant_id, kind, branch_id, product_id, lot_id) nulls not distinct
      where resolved_at is null`.execute(db);
  await db.schema
    .createIndex('stock_alerts_tenant_open_idx')
    .on('stock_alerts')
    .columns(['tenant_id', 'resolved_at', 'last_seen_at'])
    .execute();
  // Ventas y mermas por período: el libro se recorre por negocio, tipo y fecha.
  await db.schema
    .createIndex('stock_movements_type_created_idx')
    .on('stock_movements')
    .columns(['tenant_id', 'type', 'created_at'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('stock_movements_type_created_idx').execute();
  await db.schema.dropTable('stock_alerts').execute();
  await db.schema.dropTable('stock_daily_snapshots').execute();
  await db.schema.alterTable('tenants').dropColumn('alerts_checked_at').execute();
  await sql`drop schema pgboss cascade`.execute(db);
}
