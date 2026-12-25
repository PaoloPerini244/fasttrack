import { sql, type Kysely } from 'kysely';

export const MAIL_QUEUE = 'mail-send';

// Mails salientes (Hito R3): cada mail queda anotado acá en la misma transacción que lo origina y
// lo manda el worker desde la cola `mail-send`, con reintentos. `to_address` es el destinatario
// pedido; `sent_to`, a quién salió de verdad (en la demo, MAIL_DEMO_TO). El tope diario de la demo
// cuenta los `sent` del día.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('mail_deliveries')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id').onDelete('cascade'))
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('to_address', 'text', (c) => c.notNull())
    .addColumn('subject', 'text', (c) => c.notNull())
    .addColumn('html', 'text', (c) => c.notNull())
    .addColumn('text_body', 'text', (c) => c.notNull())
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('queued'))
    .addColumn('sent_to', 'text')
    .addColumn('attempts', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('provider_id', 'text')
    .addColumn('last_error', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('sent_at', 'timestamptz')
    .addCheckConstraint(
      'mail_deliveries_status_check',
      sql`status in ('queued', 'sent', 'blocked', 'failed')`,
    )
    .execute();
  await db.schema
    .createIndex('mail_deliveries_tenant_idx')
    .on('mail_deliveries')
    .columns(['tenant_id', 'created_at'])
    .execute();
  await sql`select pgboss.create_queue(${MAIL_QUEUE}, '{"policy":"standard"}'::jsonb)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`select pgboss.delete_queue(${MAIL_QUEUE})`.execute(db);
  await db.schema.dropTable('mail_deliveries').execute();
}
