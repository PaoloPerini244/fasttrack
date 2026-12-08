import { sql, type Kysely } from 'kysely';

// Reservas con retiro o envío (Hito 11): una reserva es un pedido con `fulfillment` (retiro en el
// local o envío) y `scheduled_for` (el día). El retiro no lleva zona ni pago previo y vence al
// cierre del día elegido más un margen; el horario y los plazos son ajustes del negocio.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('tenants')
    .addColumn('timezone', 'text', (c) => c.notNull().defaultTo('America/Argentina/Buenos_Aires'))
    .addColumn('reservation_max_days', 'integer', (c) => c.notNull().defaultTo(3))
    .addColumn('pickup_grace_minutes', 'integer', (c) => c.notNull().defaultTo(30))
    .addColumn('payment_hold_minutes', 'integer', (c) => c.notNull().defaultTo(120))
    .addColumn('max_open_reservations', 'integer', (c) => c.notNull().defaultTo(3))
    .execute();
  await db.schema
    .alterTable('tenants')
    .addCheckConstraint(
      'tenants_reservation_settings_check',
      sql`reservation_max_days between 0 and 30 and pickup_grace_minutes between 0 and 720
        and payment_hold_minutes between 15 and 2880 and max_open_reservations between 1 and 50`,
    )
    .execute();

  // Horario por día de la semana (0 = domingo). Un día sin fila está cerrado; un negocio sin
  // ninguna fila usa el horario por defecto (lunes a sábado de 9 a 21).
  await db.schema
    .createTable('business_hours')
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id').onDelete('cascade'))
    .addColumn('weekday', 'smallint', (c) => c.notNull())
    .addColumn('opens_at', 'time', (c) => c.notNull())
    .addColumn('closes_at', 'time', (c) => c.notNull())
    .addPrimaryKeyConstraint('business_hours_pkey', ['tenant_id', 'weekday'])
    .addCheckConstraint('business_hours_weekday_check', sql`weekday between 0 and 6`)
    .addCheckConstraint('business_hours_range_check', sql`closes_at > opens_at`)
    .execute();

  await db.schema
    .alterTable('orders')
    .addColumn('fulfillment', 'text', (c) => c.notNull().defaultTo('delivery'))
    .addColumn('scheduled_for', 'date')
    .execute();
  await db.schema
    .alterTable('orders')
    .addCheckConstraint('orders_fulfillment_check', sql`fulfillment in ('pickup', 'delivery')`)
    .execute();
  // La zona solo la exige el envío; el retiro sale de la sucursal elegida.
  await db.schema.alterTable('orders').dropConstraint('orders_confirmed_complete').execute();
  await db.schema
    .alterTable('orders')
    .addCheckConstraint(
      'orders_confirmed_complete',
      sql`status = 'cart' or (branch_id is not null and total is not null
        and (fulfillment = 'pickup' or zone_id is not null))`,
    )
    .execute();
  // La página Reservados lista por estado y día.
  await db.schema
    .createIndex('orders_reservations_idx')
    .on('orders')
    .columns(['tenant_id', 'status', 'scheduled_for'])
    .execute();

  // Retiro parcial: lo que se llevó de cada línea (el resto se libera).
  await db.schema.alterTable('order_lines').addColumn('delivered_quantity', 'numeric').execute();
  await db.schema
    .alterTable('order_lines')
    .addCheckConstraint(
      'order_lines_delivered_check',
      sql`delivered_quantity is null or (delivered_quantity >= 0 and delivered_quantity <= quantity)`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('order_lines').dropConstraint('order_lines_delivered_check').execute();
  await db.schema.alterTable('order_lines').dropColumn('delivered_quantity').execute();
  await db.schema.dropIndex('orders_reservations_idx').execute();
  await db.schema.alterTable('orders').dropConstraint('orders_confirmed_complete').execute();
  await db.schema
    .alterTable('orders')
    .addCheckConstraint(
      'orders_confirmed_complete',
      sql`status = 'cart' or (zone_id is not null and branch_id is not null and total is not null)`,
    )
    .execute();
  await db.schema.alterTable('orders').dropConstraint('orders_fulfillment_check').execute();
  await db.schema
    .alterTable('orders')
    .dropColumn('fulfillment')
    .dropColumn('scheduled_for')
    .execute();
  await db.schema.dropTable('business_hours').execute();
  await db.schema
    .alterTable('tenants')
    .dropConstraint('tenants_reservation_settings_check')
    .execute();
  await db.schema
    .alterTable('tenants')
    .dropColumn('timezone')
    .dropColumn('reservation_max_days')
    .dropColumn('pickup_grace_minutes')
    .dropColumn('payment_hold_minutes')
    .dropColumn('max_open_reservations')
    .execute();
}
