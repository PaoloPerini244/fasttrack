import { sql, type Kysely } from 'kysely';

// Crear cuenta con permiso: además del código para el bot (`bot`), el dueño del portafolio da
// códigos para crear una cuenta en el negocio de la demo (`signup`, de un solo uso:
// `max_messages` = 1). Los dos tipos no se cruzan: un código del bot no crea cuentas.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('demo_invites')
    .addColumn('kind', 'text', (c) => c.notNull().defaultTo('bot'))
    .execute();
  await db.schema
    .alterTable('demo_invites')
    .addCheckConstraint('demo_invites_kind_check', sql`kind in ('bot', 'signup')`)
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('demo_invites').dropColumn('kind').execute();
}
