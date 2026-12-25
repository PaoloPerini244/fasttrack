// Crea (si no existen) el negocio de la demo, su sucursal central con dos ubicaciones y el dueño.
// Corre con el rol dueño: `pnpm db:seed` con DATABASE_URL_OWNER y SEED_OWNER_* en el entorno.
import { createUserSchema } from '@fasttrack/shared';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { loadDotenv, parseOwnerUrl } from '../config/env.js';
import { createDb } from '../db/index.js';
import { hashPassword } from '../modules/auth/passwords.js';
import { hashDemoCode } from '../modules/demo-chat/invites.js';

loadDotenv();
const env = z
  .object({
    SEED_TENANT_NAME: z.string().min(1).default('Fasttrack Demo'),
    SEED_TENANT_SLUG: z.string().min(1).default('demo'),
    SEED_OWNER_NAME: z.string().min(1).default('Dueño'),
    SEED_OWNER_EMAIL: z.string(),
    SEED_OWNER_PASSWORD: z.string(),
    // Demo pública: usuario de solo lectura con el que entra cualquiera (sin contraseña usable).
    DEMO_VIEWER_EMAIL: z.email().optional(),
    // Solo el CI: invitación fija para los E2E de la demo con permiso.
    SEED_DEMO_CODE: z.string().min(1).optional(),
  })
  .parse(process.env);
const owner = createUserSchema.parse({
  email: env.SEED_OWNER_EMAIL,
  name: env.SEED_OWNER_NAME,
  password: env.SEED_OWNER_PASSWORD,
  role: 'owner',
});

const db = createDb(parseOwnerUrl(process.env), 1);
try {
  await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('tenants')
      .values({ name: env.SEED_TENANT_NAME, slug: env.SEED_TENANT_SLUG })
      .onConflict((oc) => oc.column('slug').doNothing())
      .execute();
    const tenant = await trx
      .selectFrom('tenants')
      .select('id')
      .where('slug', '=', env.SEED_TENANT_SLUG)
      .executeTakeFirstOrThrow();
    // Alias de la demo: el bot lo muestra al confirmar y se compara con el comprobante.
    await trx
      .updateTable('tenants')
      .set({ payment_alias: 'FASTTRACK.DEMO' })
      .where('id', '=', tenant.id)
      .where('payment_alias', 'is', null)
      .execute();

    await trx
      .insertInto('branches')
      .values({ tenant_id: tenant.id, code: 'CENTRAL', name: 'Casa central' })
      .onConflict((oc) => oc.constraint('branches_tenant_code_key').doNothing())
      .execute();
    const branch = await trx
      .selectFrom('branches')
      .select('id')
      .where('tenant_id', '=', tenant.id)
      .where('code', '=', 'CENTRAL')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('locations')
      .values([
        {
          tenant_id: tenant.id,
          branch_id: branch.id,
          code: 'DEP',
          name: 'Depósito',
          kind: 'storage',
        },
        {
          tenant_id: tenant.id,
          branch_id: branch.id,
          code: 'SALON',
          name: 'Salón',
          kind: 'sales_floor',
        },
      ])
      .onConflict((oc) => oc.constraint('locations_tenant_branch_code_key').doNothing())
      .execute();
    // Zonas de envío de la demo (el bot reconoce el barrio en la dirección).
    await trx
      .insertInto('delivery_zones')
      .values([
        {
          tenant_id: tenant.id,
          branch_id: branch.id,
          name: 'Centro',
          keywords: ['microcentro', 'san nicolas', 'monserrat', 'retiro'],
          fee: 1500,
          min_order: 5000,
        },
        {
          tenant_id: tenant.id,
          branch_id: branch.id,
          name: 'Palermo',
          keywords: ['palermo soho', 'palermo hollywood', 'villa crespo', 'colegiales'],
          fee: 2500,
          min_order: 8000,
        },
        {
          tenant_id: tenant.id,
          branch_id: branch.id,
          name: 'Caballito',
          keywords: ['almagro', 'boedo', 'flores'],
          fee: 2500,
          min_order: 8000,
        },
      ])
      .onConflict((oc) => oc.constraint('delivery_zones_tenant_name_key').doNothing())
      .execute();

    const existing = await trx
      .selectFrom('users')
      .select('id')
      .where('email', '=', owner.email)
      .executeTakeFirst();
    const userId =
      existing?.id ??
      (
        await trx
          .insertInto('users')
          .values({
            email: owner.email,
            name: owner.name,
            password_hash: await hashPassword(owner.password),
          })
          .returning('id')
          .executeTakeFirstOrThrow()
      ).id;
    await trx
      .insertInto('memberships')
      .values({ tenant_id: tenant.id, user_id: userId, role: 'owner' })
      .onConflict((oc) => oc.constraint('memberships_tenant_user_key').doNothing())
      .execute();

    if (env.DEMO_VIEWER_EMAIL) {
      const viewer = await trx
        .insertInto('users')
        .values({
          email: env.DEMO_VIEWER_EMAIL,
          name: 'Visitante de la demo',
          // Nadie la conoce: el visitante entra por /v1/auth/demo, nunca con contraseña.
          password_hash: await hashPassword(randomBytes(32).toString('base64url')),
        })
        .onConflict((oc) => oc.column('email').doUpdateSet({ name: 'Visitante de la demo' }))
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('memberships')
        .values({ tenant_id: tenant.id, user_id: viewer.id, role: 'viewer' })
        .onConflict((oc) => oc.constraint('memberships_tenant_user_key').doNothing())
        .execute();
    }

    if (env.SEED_DEMO_CODE) {
      await trx
        .insertInto('demo_invites')
        .values({
          tenant_id: tenant.id,
          code_hash: hashDemoCode(env.SEED_DEMO_CODE),
          label: 'E2E',
          expires_at: new Date(Date.now() + 365 * 24 * 60 * 60_000),
          max_messages: 100_000,
        })
        .onConflict((oc) => oc.column('code_hash').doNothing())
        .execute();
    }
  });
  console.log(`Seed listo: ${env.SEED_TENANT_NAME} con el dueño ${owner.email}`);
} finally {
  await db.destroy();
}
