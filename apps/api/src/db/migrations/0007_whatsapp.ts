import { sql, type Kysely } from 'kysely';

/** Cola de mensajes entrantes: un trabajo por mensaje nuevo (clave única = wamid). */
export const WHATSAPP_QUEUE = 'wa-inbound';

// WhatsApp, canal (Hito 7): eventos crudos del webhook, clientes, conversación y mensajes. El dedupe
// lo hace `messages (tenant_id, wamid)`: un webhook repetido no crea mensaje ni trabajo nuevo.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`select pgboss.create_queue(${WHATSAPP_QUEUE}, '{"policy":"standard"}'::jsonb)`.execute(
    db,
  );

  // ── Eventos crudos (solo con firma válida): para auditar y reprocesar ──
  await db.schema
    .createTable('webhook_events')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.references('tenants.id'))
    .addColumn('source', 'text', (c) => c.notNull().check(sql`source in ('whatsapp')`))
    .addColumn('payload', 'jsonb', (c) => c.notNull())
    .addColumn('messages', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('statuses', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('received_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createIndex('webhook_events_received_idx')
    .on('webhook_events')
    .column('received_at')
    .execute();
  await db.schema
    .createIndex('webhook_events_tenant_idx')
    .on('webhook_events')
    .columns(['tenant_id', 'received_at'])
    .execute();

  // ── Clientes: teléfono (wa_id) y/o BSUID (user_id), únicos por negocio ──
  await db.schema
    .createTable('customers')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('wa_id', 'text')
    .addColumn('bsuid', 'text')
    .addColumn('name', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('customers_tenant_id_key', ['tenant_id', 'id'])
    .addUniqueConstraint('customers_tenant_wa_id_key', ['tenant_id', 'wa_id'])
    .addUniqueConstraint('customers_tenant_bsuid_key', ['tenant_id', 'bsuid'])
    .addCheckConstraint('customers_identity', sql`wa_id is not null or bsuid is not null`)
    .execute();

  // ── Conversación: un hilo por cliente; last_inbound_at abre la ventana de 24 h ──
  await db.schema
    .createTable('conversations')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('customer_id', 'uuid', (c) => c.notNull())
    .addColumn('last_inbound_at', 'timestamptz')
    .addColumn('last_outbound_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('conversations_tenant_customer_key', ['tenant_id', 'customer_id'])
    .addUniqueConstraint('conversations_tenant_id_key', ['tenant_id', 'id'])
    .addForeignKeyConstraint(
      'conversations_customer_fkey',
      ['tenant_id', 'customer_id'],
      'customers',
      ['tenant_id', 'id'],
    )
    .execute();

  // ── Mensajes entrantes y salientes, con su traza («caja negra») ──
  await db.schema
    .createTable('messages')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull())
    .addColumn('conversation_id', 'uuid', (c) => c.notNull())
    .addColumn('direction', 'text', (c) => c.notNull().check(sql`direction in ('in', 'out')`))
    .addColumn('wamid', 'text')
    .addColumn('kind', 'text', (c) => c.notNull())
    .addColumn('body', 'text')
    .addColumn('payload', 'jsonb')
    .addColumn('status', 'text', (c) =>
      c
        .notNull()
        .check(
          sql`status in ('received', 'handled', 'pending', 'accepted', 'sent', 'delivered', 'read', 'failed')`,
        ),
    )
    .addColumn('status_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('error', 'jsonb')
    .addColumn('reply_to', 'uuid', (c) => c.references('messages.id'))
    .addColumn('purpose', 'text', (c) => c.check(sql`purpose in ('reply', 'cap_notice')`))
    .addColumn('trace', 'jsonb', (c) => c.notNull().defaultTo(sql`'[]'::jsonb`))
    .addColumn('sent_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addForeignKeyConstraint(
      'messages_conversation_fkey',
      ['tenant_id', 'conversation_id'],
      'conversations',
      ['tenant_id', 'id'],
    )
    .addCheckConstraint(
      'messages_direction_fields',
      sql`(direction = 'in' and wamid is not null and purpose is null)
        or (direction = 'out' and purpose is not null)`,
    )
    .execute();
  await db.schema
    .createIndex('messages_tenant_wamid_key')
    .on('messages')
    .columns(['tenant_id', 'wamid'])
    .unique()
    .execute();
  // Una sola respuesta de cada tipo por mensaje entrante: el reintento del trabajo no duplica.
  await sql`
    create unique index messages_reply_key on messages (reply_to, purpose)
      where direction = 'out'`.execute(db);
  await db.schema
    .createIndex('messages_conversation_idx')
    .on('messages')
    .columns(['tenant_id', 'conversation_id', 'created_at'])
    .execute();
  // Topes por día: salientes del negocio por fecha.
  await db.schema
    .createIndex('messages_outbound_day_idx')
    .on('messages')
    .columns(['tenant_id', 'direction', 'purpose', 'created_at'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('messages').execute();
  await db.schema.dropTable('conversations').execute();
  await db.schema.dropTable('customers').execute();
  await db.schema.dropTable('webhook_events').execute();
  await sql`select pgboss.delete_queue(${WHATSAPP_QUEUE})`.execute(db);
}
