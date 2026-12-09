// Stock inicial de la demo pública: un ingreso en el Depósito para cada producto activo del negocio
// de la demo que todavía no tiene stock. Corre en el deploy sobre la branch `main` de Neon (la base
// limpia), después de migrar: `pnpm demo:stock` con DATABASE_URL_OWNER. Es idempotente (una clave
// por producto y solo productos sin saldo), así que repetirlo no cambia nada.
//
// Lo que espera la caja negra (`eval-cases.ts`, destino remoto): el aceite Cocinero agotado y el
// chocolate Felfort con 5 unidades; el resto con stock de sobra.
import { z } from 'zod';
import { loadDotenv, parseOwnerUrl } from '../config/env.js';
import { createDb } from '../db/index.js';
import { recordMovement } from '../modules/inventory/service.js';

const UNITS = 24;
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
} finally {
  await db.destroy();
}
