// Stock inicial de la demo pública: un ingreso en el Depósito para cada producto activo del negocio
// de la demo que todavía no tiene stock. Corre en el deploy sobre la branch `main` de Neon (la base
// limpia), después de migrar: `pnpm demo:stock` con DATABASE_URL_OWNER. Es idempotente (una clave
// por producto y solo productos sin saldo), así que repetirlo no cambia nada.
//
// Lo que espera la caja negra (`eval-cases.ts`, destino remoto): el aceite Cocinero agotado y el
// chocolate Felfort con 5 unidades; el resto con stock de sobra.
//
// Reposición (Hito R4b): un proveedor de la demo con mail, principal de los productos con mínimos
// que todavía no tienen proveedor, y la reposición semanal activada. Sus mails nunca le llegan: la
// guardia de la demo los manda a los visitantes anotados o a MAIL_DEMO_TO.
import { sql } from 'kysely';
import { z } from 'zod';
import { loadDotenv, parseOwnerUrl } from '../config/env.js';
import { createDb } from '../db/index.js';
import { recordMovement } from '../modules/inventory/service.js';

const UNITS = 24;
const DEMO_SUPPLIER_EMAIL = 'pedidos@proveedor.fasttrack.demo';
const KILOS = 10;
const SPECIAL: [RegExp, number][] = [
  [/^Aceite Cocinero/i, 0],
  [/^Chocolate Felfort Con Leche 100 g Pack/i, 0],
  [/^Chocolate Felfort Con Leche 100 g$/i, 5],
];

loadDotenv();
const env = z.object({ SEED_TENANT_SLUG: z.string().min(1).default('demo') }).parse(process.env);

const db = createDb(parseOwnerUrl(process.env), 1);
try {
  const tenant = await db
    .selectFrom('tenants')
    .select('id')
    .where('slug', '=', env.SEED_TENANT_SLUG)
    .executeTakeFirstOrThrow();
  const location = await db
    .selectFrom('locations')
    .select('id')
    .where('tenant_id', '=', tenant.id)
    .where('code', '=', 'DEP')
    .executeTakeFirstOrThrow();
  const products = await db
    .selectFrom('products as p')
    .innerJoin('prices as pr', (j) =>
      j.onRef('pr.product_id', '=', 'p.id').on('pr.valid_to', 'is', null),
    )
    .innerJoin('price_lists as pl', (j) =>
      j.onRef('pl.id', '=', 'pr.price_list_id').on('pl.is_default', '=', true),
    )
    .select(['p.id', 'p.sku', 'p.name', 'p.unit', 'p.tracks_lots', 'p.tracks_expiry', 'pr.price'])
    .where('p.tenant_id', '=', tenant.id)
    .where('p.is_active', '=', true)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('stock_balances as b')
            .select('b.id')
            .whereRef('b.product_id', '=', 'p.id')
            .where('b.tenant_id', '=', tenant.id),
        ),
      ),
    )
    .orderBy('p.sku')
    .execute();

  const actor = { tenantId: tenant.id, userId: null, branchId: null };
  const expiresOn = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
  let loaded = 0;
  for (const p of products) {
    const quantity =
      SPECIAL.find(([re]) => re.test(p.name))?.[1] ?? (p.unit === 'kg' ? KILOS : UNITS);
    if (quantity === 0) continue;
    const lot = p.tracks_lots || p.tracks_expiry ? { lotCode: 'INICIAL', expiresOn } : {};
    await recordMovement(db, actor, {
      idempotencyKey: `stock-inicial-${p.sku}`,
      type: 'RECEIPT',
      locationId: location.id,
      reason: 'Stock inicial de la demo',
      lines: [
        {
          productId: p.id,
          quantity,
          unitCost: Math.round(Number(p.price) * 0.6 * 100) / 100,
          ...lot,
        },
      ],
    });
    loaded += 1;
  }
  console.log(`Stock inicial: ${loaded} productos cargados (${products.length} sin stock).`);

  const supplierName = 'Distribuidora de la demo';
  const supplier =
    (await db
      .selectFrom('suppliers')
      .select('id')
      .where('tenant_id', '=', tenant.id)
      .where('name', '=', supplierName)
      .executeTakeFirst()) ??
    (await db
      .insertInto('suppliers')
      .values({ tenant_id: tenant.id, name: supplierName, email: DEMO_SUPPLIER_EMAIL })
      .returning('id')
      .executeTakeFirstOrThrow());
  const linked = await sql`
    insert into supplier_products (tenant_id, supplier_id, product_id, last_cost, is_preferred)
    select distinct on (p.id) p.tenant_id, ${supplier.id}::uuid, p.id,
           (select round(pr.price * 0.6, 2) from prices pr
              join price_lists pl on pl.id = pr.price_list_id and pl.is_default
            where pr.product_id = p.id and pr.valid_to is null limit 1), true
    from products p
    join product_branch_settings pbs on pbs.product_id = p.id and pbs.tenant_id = p.tenant_id
      and pbs.is_active and pbs.min_stock > 0
    where p.tenant_id = ${tenant.id} and p.is_active
      and not exists (select 1 from supplier_products sp where sp.product_id = p.id)
    on conflict do nothing`.execute(db);
  // Solo la primera vez: después manda lo que elija el dueño en el panel.
  const enabled = await db
    .updateTable('tenants')
    .set({
      replenishment_enabled: true,
      replenishment_frequency: 'weekly',
      replenishment_weekday: 1,
      replenishment_hour: 9,
      replenishment_last_run_at: new Date(),
    })
    .where('id', '=', tenant.id)
    .where('replenishment_last_run_at', 'is', null)
    .executeTakeFirst();
  console.log(
    `Reposición: ${String(linked.numAffectedRows ?? 0)} productos con proveedor de la demo` +
      (Number(enabled.numUpdatedRows) > 0 ? ', semanal activada.' : '.'),
  );
} finally {
  await db.destroy();
}
