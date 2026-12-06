import { sql, type Kysely } from 'kysely';

export const DRAIN_QUEUE = 'wa-drain';

// Deploy (Hito 10): el webhook de Meta lo atiende el Worker de Cloudflare, que solo guarda el
// evento crudo y responde 200 al instante; la API (en Render) lo procesa después. `processed_at`
// marca los ya procesados (los que entran por la API quedan procesados en la misma transacción).
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('webhook_events').addColumn('processed_at', 'timestamptz').execute();
  await sql`update webhook_events set processed_at = received_at`.execute(db);
  await sql`create index webhook_events_pending_idx on webhook_events (received_at)
    where processed_at is null`.execute(db);
  await sql`select pgboss.create_queue(${DRAIN_QUEUE}, '{"policy":"singleton"}'::jsonb)`.execute(
    db,
  );
  // El Worker entra con un rol propio que solo puede insertar eventos (si existe en esta base).
  const edgeRole = process.env.DATABASE_EDGE_ROLE ?? 'fasttrack_edge';
  await sql`
    do $$ begin
      if exists (select 1 from pg_roles where rolname = ${sql.lit(edgeRole)}) then
        execute format('grant usage on schema public to %I', ${sql.lit(edgeRole)});
        execute format('grant insert (source, payload, messages, statuses) on webhook_events to %I',
          ${sql.lit(edgeRole)});
      end if;
    end $$`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`select pgboss.delete_queue(${DRAIN_QUEUE})`.execute(db);
  await db.schema.alterTable('webhook_events').dropColumn('processed_at').execute();
}
