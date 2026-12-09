import { sql, type Kysely } from 'kysely';

// Demo con permiso (Hito H): el chat «Probá el bot», su catálogo y la vista del negocio exigen un
// código que da el dueño del portafolio (`pnpm demo:invite`). Se guarda el hash del código, nunca
// el código. El tope es de mensajes al bot; el catálogo y la vista del negocio no lo descuentan.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('demo_invites')
    .addColumn('id', 'uuid', (c) => c.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('tenant_id', 'uuid', (c) => c.notNull().references('tenants.id').onDelete('cascade'))
    .addColumn('code_hash', 'text', (c) => c.notNull().unique())
    .addColumn('label', 'text', (c) => c.notNull())
    .addColumn('expires_at', 'timestamptz', (c) => c.notNull())
    .addColumn('max_messages', 'integer', (c) => c.notNull())
    .addColumn('used_messages', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('revoked_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (c) => c.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'demo_invites_messages_check',
      sql`max_messages > 0 and used_messages >= 0 and length(label) between 1 and 120`,
    )
    .execute();
  await db.schema
    .createIndex('demo_invites_tenant_idx')
    .on('demo_invites')
    .columns(['tenant_id', 'created_at'])
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('demo_invites').execute();
}
