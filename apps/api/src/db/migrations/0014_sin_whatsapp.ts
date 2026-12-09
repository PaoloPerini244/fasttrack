import { sql, type Kysely } from 'kysely';

// Sin WhatsApp (Hito 0 de la ficha «Caja negra y respuesta del bot en 5 s»): el chat web «Probá el
// bot» es el único canal. Se borran los eventos del webhook, los comprobantes (el pago lo marca una
// persona en el panel), los avisos pendientes y los ids de Meta. Clientes y mensajes quedan con un
// id externo propio del canal (`web:<sesión>`).
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`select pgboss.delete_queue('wa-inbound')`.execute(db);
  await sql`select pgboss.delete_queue('wa-drain')`.execute(db);
  await db.schema.dropTable('webhook_events').execute();
  await db.schema.dropTable('payment_receipts').execute();

  await db.schema.dropIndex('order_events_pending_idx').execute();
  await db.schema.alterTable('order_events').dropColumn('notified_at').execute();
  await db.schema.dropIndex('suppliers_wa_bsuid_key').execute();
  await db.schema.alterTable('suppliers').dropColumn('wa_bsuid').execute();
  await db.schema.alterTable('tenants').dropColumn('whatsapp_phone_number_id').execute();

  // Recepciones del proveedor: solo por MCP. Los borradores que entraron por WhatsApp eran de prueba;
  // las recepciones ya registradas quedan como cargadas en el panel (el stock no se toca).
  await sql`delete from supplier_receipts where channel = 'whatsapp'`.execute(db);
  await sql`update receipts set channel = 'panel' where channel = 'whatsapp'`.execute(db);
  await db.schema.alterTable('receipts').dropConstraint('receipts_channel').execute();
  await db.schema
    .alterTable('receipts')
    .addCheckConstraint('receipts_channel', sql`channel in ('panel', 'mcp')`)
    .execute();
  await db.schema
    .alterTable('supplier_receipts')
    .dropConstraint('supplier_receipts_channel')
    .execute();
  await db.schema
    .alterTable('supplier_receipts')
    .addCheckConstraint('supplier_receipts_channel', sql`channel = 'mcp'`)
    .execute();

  // Clientes: los que solo tenían teléfono de WhatsApp quedan con un id que no lo muestra.
  await sql`update customers set bsuid = 'legacy:' || id where bsuid is null`.execute(db);
  await db.schema.alterTable('customers').dropConstraint('customers_identity').execute();
  await db.schema.alterTable('customers').dropConstraint('customers_tenant_wa_id_key').execute();
  await db.schema.alterTable('customers').dropColumn('wa_id').execute();
  await db.schema.alterTable('customers').renameColumn('bsuid', 'external_id').execute();
  await db.schema
    .alterTable('customers')
    .alterColumn('external_id', (c) => c.setNotNull())
    .execute();
  await sql`alter table customers rename constraint customers_tenant_bsuid_key
    to customers_tenant_external_id_key`.execute(db);

  // Mensajes: el id del entrante (dedupe) deja de ser el de Meta.
  await db.schema.alterTable('messages').renameColumn('wamid', 'external_id').execute();
  await sql`alter index messages_tenant_wamid_key rename to messages_tenant_external_id_key`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  for (const [table, values] of [
    ['receipts', `'panel', 'whatsapp', 'mcp'`],
    ['supplier_receipts', `'whatsapp', 'mcp'`],
  ] as const) {
    await db.schema.alterTable(table).dropConstraint(`${table}_channel`).execute();
    await db.schema
      .alterTable(table)
      .addCheckConstraint(`${table}_channel`, sql`channel in (${sql.raw(values)})`)
      .execute();
  }
  await sql`alter index messages_tenant_external_id_key rename to messages_tenant_wamid_key`.execute(
    db,
  );
  await db.schema.alterTable('messages').renameColumn('external_id', 'wamid').execute();

  await sql`alter table customers rename constraint customers_tenant_external_id_key
    to customers_tenant_bsuid_key`.execute(db);
  await db.schema
    .alterTable('customers')
    .alterColumn('external_id', (c) => c.dropNotNull())
    .execute();
  await db.schema.alterTable('customers').renameColumn('external_id', 'bsuid').execute();
  await db.schema.alterTable('customers').addColumn('wa_id', 'text').execute();
  await db.schema
    .alterTable('customers')
    .addUniqueConstraint('customers_tenant_wa_id_key', ['tenant_id', 'wa_id'])
    .execute();
  await db.schema
    .alterTable('customers')
    .addCheckConstraint('customers_identity', sql`wa_id is not null or bsuid is not null`)
    .execute();

  await db.schema
    .alterTable('tenants')
    .addColumn('whatsapp_phone_number_id', 'text', (c) => c.unique())
    .execute();
  await db.schema.alterTable('suppliers').addColumn('wa_bsuid', 'text').execute();
  await db.schema
    .createIndex('suppliers_wa_bsuid_key')
    .on('suppliers')
    .columns(['tenant_id', 'wa_bsuid'])
    .unique()
    .where(sql.ref('wa_bsuid'), 'is not', null)
    .execute();
  await db.schema.alterTable('order_events').addColumn('notified_at', 'timestamptz').execute();
  await sql`update order_events set notified_at = created_at`.execute(db);
  await db.schema
    .createIndex('order_events_pending_idx')
    .on('order_events')
    .column('created_at')
    .where(sql.ref('notified_at'), 'is', null)
    .execute();

  await db.schema
    .createTable('payment_receipts')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('order_id', 'uuid', (c) => c.notNull().references('orders.id'))
    .addColumn('message_id', 'uuid', (c) => c.notNull().unique().references('messages.id'))
    .addColumn('storage_key', 'text', (c) => c.notNull())
    .addColumn('content_type', 'text', (c) => c.notNull())
    .addColumn('size_bytes', 'integer', (c) => c.notNull())
    .addColumn('amount', sql`numeric(14,2)`)
    .addColumn('paid_on', 'date')
    .addColumn('destination', 'text')
    .addColumn('operation_number', 'text')
    .addColumn('payer_name', 'text')
    .addColumn('issues', sql`text[]`, (c) => c.notNull().defaultTo(sql`'{}'`))
    .addColumn('status', 'text', (c) => c.notNull().defaultTo('pending'))
    .addColumn('reject_reason', 'text')
    .addColumn('reviewed_by', 'uuid', (c) => c.references('users.id'))
    .addColumn('reviewed_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'payment_receipts_status',
      sql`status in ('pending', 'approved', 'rejected')`,
    )
    .addCheckConstraint(
      'payment_receipts_reviewed',
      sql`(status = 'pending') = (reviewed_at is null)`,
    )
    .execute();
  await db.schema
    .createIndex('payment_receipts_operation_key')
    .on('payment_receipts')
    .columns(['tenant_id', 'operation_number'])
    .unique()
    .where(sql<boolean>`status = 'approved' and operation_number is not null`)
    .execute();
  await db.schema
    .createIndex('payment_receipts_order_idx')
    .on('payment_receipts')
    .columns(['order_id', 'created_at'])
    .execute();

  await db.schema
    .createTable('webhook_events')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.references('tenants.id'))
    .addColumn('source', 'text', (c) => c.notNull().check(sql`source in ('whatsapp')`))
    .addColumn('payload', 'jsonb', (c) => c.notNull())
    .addColumn('messages', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('statuses', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('received_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addColumn('processed_at', 'timestamptz')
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
  await sql`create index webhook_events_pending_idx on webhook_events (received_at)
    where processed_at is null`.execute(db);
  await sql`select pgboss.create_queue('wa-inbound', '{"policy":"standard"}'::jsonb)`.execute(db);
  await sql`select pgboss.create_queue('wa-drain', '{"policy":"singleton"}'::jsonb)`.execute(db);
}
