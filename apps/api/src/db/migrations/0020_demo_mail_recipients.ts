import { sql, type Kysely } from 'kysely';

// Mails de reposición para los visitantes de la demo (Hito R4b). Quien prueba la demo anota su mail
// y recibe el pedido acumulado; los automáticos del negocio de la demo van a todos los anotados (si
// no hay ninguno, a MAIL_DEMO_TO). El token sirve para darse de baja desde la tarjeta o el mail. La
// base de la demo se rehace cada día, así que la lista dura hasta el reinicio.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('demo_mail_recipients')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id').onDelete('cascade'))
    .addColumn('email', 'text', (c) => c.notNull())
    .addColumn('token', 'text', (c) => c.notNull().unique())
    .addColumn('ip', 'text')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .execute();
  await sql`create unique index demo_mail_recipients_email_uq
    on demo_mail_recipients (tenant_id, lower(email))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('demo_mail_recipients').execute();
}
