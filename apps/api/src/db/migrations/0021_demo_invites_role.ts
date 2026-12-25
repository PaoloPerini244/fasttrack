import { sql, type Kysely } from 'kysely';

// Un código de cuenta por rol: el código de crear cuenta (`signup`) dice con qué rol entra la
// persona al negocio de la demo, para que vea cómo funciona desde cada rol. Los códigos que ya
// existen y los del bot quedan en `manager` (lo que daba la ruta hasta ahora).
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('demo_invites')
    .addColumn('role', 'text', (c) => c.notNull().defaultTo('manager'))
    .execute();
  await db.schema
    .alterTable('demo_invites')
    .addCheckConstraint(
      'demo_invites_role_check',
      sql`role in ('owner', 'manager', 'clerk', 'viewer')`,
    )
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('demo_invites').dropColumn('role').execute();
}
