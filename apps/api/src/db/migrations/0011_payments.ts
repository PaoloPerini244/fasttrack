import { sql, type Kysely } from 'kysely';

// Pagos y ciclo del pedido (Hito 9): estados nuevos del pedido, comprobantes de pago (el archivo
// vive en el almacenamiento S3; acá, la clave y lo que leyó Claude), el alias del negocio para
// comparar y los eventos de estado (bandeja de salida que el worker avisa por WhatsApp).
export async function up(db: Kysely<unknown>): Promise<void> {
  // A dónde transfiere el cliente: se muestra al confirmar y se compara con el comprobante.
  await db.schema
    .alterTable('tenants')
    .addColumn('payment_alias', 'text')
    .addColumn('payment_cbu', 'text')
    .execute();

  await db.schema.alterTable('orders').dropConstraint('orders_status_check').execute();
  await db.schema
    .alterTable('orders')
    .addColumn('payment_reported_at', 'timestamptz')
    .addColumn('paid_at', 'timestamptz')
    .addColumn('delivered_at', 'timestamptz')
    .addColumn('cancel_reason', 'text')
    .execute();
  await db.schema
    .alterTable('orders')
    .addCheckConstraint(
      'orders_status_check',
      sql`status in ('cart', 'confirmed', 'payment_reported', 'paid', 'preparing', 'on_the_way',
        'delivered', 'cancelled', 'expired')`,
    )
    .execute();
  // El panel lista los pedidos abiertos por estado.
  await db.schema
    .createIndex('orders_status_idx')
    .on('orders')
    .columns(['tenant_id', 'status', 'updated_at'])
    .execute();

  // ── Comprobantes: uno por mensaje; siempre los aprueba una persona ──
  await db.schema
    .createTable('payment_receipts')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('order_id', 'uuid', (c) => c.notNull().references('orders.id'))
    .addColumn('message_id', 'uuid', (c) => c.notNull().unique().references('messages.id'))
    .addColumn('storage_key', 'text', (c) => c.notNull())
    .addColumn('content_type', 'text', (c) => c.notNull())
    .addColumn('size_bytes', 'integer', (c) => c.notNull())
    // Lo que leyó Claude (null si no se pudo leer).
    .addColumn('amount', sql`numeric(14,2)`)
    .addColumn('paid_on', 'date')
    .addColumn('destination', 'text')
    .addColumn('operation_number', 'text')
    .addColumn('payer_name', 'text')
    // Diferencias con el pedido (monto, destino, repetido…): se marcan, no bloquean.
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
  // Un número de operación no se aprueba dos veces (comprobante repetido).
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

  // ── Eventos de estado: el worker avisa al cliente (texto en la ventana; si no, plantilla) ──
  await db.schema
    .createTable('order_events')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id'))
    .addColumn('order_id', 'uuid', (c) => c.notNull().references('orders.id'))
    .addColumn('status', 'text', (c) => c.notNull())
    .addColumn('note', 'text')
    .addColumn('user_id', 'uuid', (c) => c.references('users.id'))
    .addColumn('message_id', 'uuid', (c) => c.references('messages.id'))
    .addColumn('notified_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await db.schema
    .createIndex('order_events_order_idx')
    .on('order_events')
    .columns(['order_id', 'created_at'])
    .execute();
  // Bandeja de salida: el worker recorre los eventos sin avisar.
  await db.schema
    .createIndex('order_events_pending_idx')
    .on('order_events')
    .column('created_at')
    .where(sql.ref('notified_at'), 'is', null)
    .execute();

  // Salientes que no responden a un entrante: el aviso de estado del pedido.
  await db.schema.alterTable('messages').dropConstraint('messages_purpose_check').execute();
  await db.schema
    .alterTable('messages')
    .addCheckConstraint(
      'messages_purpose_check',
      sql`purpose in ('reply', 'cap_notice', 'order_update')`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('messages').dropConstraint('messages_purpose_check').execute();
  await db.schema
    .alterTable('messages')
    .addCheckConstraint('messages_purpose_check', sql`purpose in ('reply', 'cap_notice')`)
    .execute();
  await db.schema.dropTable('order_events').execute();
  await db.schema.dropTable('payment_receipts').execute();
  await db.schema.dropIndex('orders_status_idx').execute();
  await db.schema.alterTable('orders').dropConstraint('orders_status_check').execute();
  await db.schema
    .alterTable('orders')
    .dropColumn('payment_reported_at')
    .dropColumn('paid_at')
    .dropColumn('delivered_at')
    .dropColumn('cancel_reason')
    .execute();
  await db.schema
    .alterTable('orders')
    .addCheckConstraint(
      'orders_status_check',
      sql`status in ('cart', 'confirmed', 'paid', 'delivered', 'cancelled', 'expired')`,
    )
    .execute();
  await db.schema
    .alterTable('tenants')
    .dropColumn('payment_alias')
    .dropColumn('payment_cbu')
    .execute();
}
