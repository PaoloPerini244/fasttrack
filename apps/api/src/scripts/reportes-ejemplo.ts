// Datos de ejemplo para el tablero: 12 productos «EJ-…» en la Casa central con mínimos, 45 días de
// compras, ventas diarias y mermas, y las fotos diarias y alertas de esos días. Es determinista; si
// los movimientos de ejemplo ya están completos, solo rehace las fotos y las alertas. Corre con el rol dueño,
// después de `pnpm db:seed`: `pnpm reports:sample`. Nunca contra producción.
//
// Las operaciones se registran con el servicio de inventario (saldos, PPP y FEFO reales) y después
// se les pone la fecha del día simulado: solo acá se apaga el trigger del libro, en una transacción.
import { sql } from 'kysely';
import { loadDotenv, parseOwnerUrl } from '../config/env.js';
import { createDb } from '../db/index.js';
import { recordMovement, type Actor } from '../modules/inventory/service.js';
import { businessToday, refreshAlerts, takeSnapshot } from '../modules/reports/jobs.js';

loadDotenv();
if (process.env.NODE_ENV === 'production')
  throw new Error('Los datos de ejemplo no van a producción');

interface Sample {
  sku: string;
  name: string;
  category: string;
  unit: 'unit' | 'kg';
  cost: number;
  /** Venta media por día. */
  rate: number;
  /** Días hasta el vencimiento del lote de la segunda compra (perecederos). */
  expiresIn?: number;
  /** Sin segunda compra: termina bajo el mínimo. */
  noRestock?: boolean;
}

const SAMPLES: Sample[] = [
  {
    sku: 'EJ-LECHE',
    name: 'Leche entera 1 L',
    category: 'Lácteos',
    unit: 'unit',
    cost: 900,
    rate: 8,
    expiresIn: 12,
  },
  {
    sku: 'EJ-YOGUR',
    name: 'Yogur bebible 1 L',
    category: 'Lácteos',
    unit: 'unit',
    cost: 1300,
    rate: 4,
    expiresIn: 5,
  },
  {
    sku: 'EJ-QUESO',
    name: 'Queso cremoso',
    category: 'Lácteos',
    unit: 'kg',
    cost: 6500,
    rate: 1.5,
    expiresIn: 25,
  },
  {
    sku: 'EJ-PAN',
    name: 'Pan lactal 500 g',
    category: 'Panadería',
    unit: 'unit',
    cost: 1800,
    rate: 5,
    expiresIn: 3,
  },
  {
    sku: 'EJ-ARROZ',
    name: 'Arroz largo fino 1 kg',
    category: 'Almacén',
    unit: 'unit',
    cost: 1100,
    rate: 3,
  },
  {
    sku: 'EJ-FIDEOS',
    name: 'Fideos tirabuzón 500 g',
    category: 'Almacén',
    unit: 'unit',
    cost: 700,
    rate: 6,
  },
  {
    sku: 'EJ-ACEITE',
    name: 'Aceite de girasol 1,5 L',
    category: 'Almacén',
    unit: 'unit',
    cost: 2600,
    rate: 2,
    noRestock: true,
  },
  {
    sku: 'EJ-YERBA',
    name: 'Yerba mate 1 kg',
    category: 'Almacén',
    unit: 'unit',
    cost: 3900,
    rate: 4,
    noRestock: true,
  },
  {
    sku: 'EJ-COLA',
    name: 'Gaseosa cola 2,25 L',
    category: 'Bebidas',
    unit: 'unit',
    cost: 1900,
    rate: 6,
  },
  {
    sku: 'EJ-AGUA',
    name: 'Agua mineral 2 L',
    category: 'Bebidas',
    unit: 'unit',
    cost: 800,
    rate: 5,
  },
  {
    sku: 'EJ-DETER',
    name: 'Detergente 750 ml',
    category: 'Limpieza',
    unit: 'unit',
    cost: 1400,
    rate: 1,
    noRestock: true,
  },
  {
    sku: 'EJ-LAVAN',
    name: 'Lavandina 1 L',
    category: 'Limpieza',
    unit: 'unit',
    cost: 900,
    rate: 1,
  },
];
const DAYS = 45;
const RESTOCK_DAY = 20;
const WASTE_REASONS = ['Envase roto', 'Producto dañado en góndola', 'Faltante sin explicación'];

/** Pseudoaleatorio con semilla fija (mulberry32): mismo resultado en cada corrida. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
/** Hora local de Argentina (UTC−3, sin horario de verano) del día `date`. */
const at = (date: string, hour: number, minute = 0) =>
  new Date(`${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00-03:00`);

const db = createDb(parseOwnerUrl(process.env), 2);
try {
  const tenant = await db
    .selectFrom('tenants')
    .select('id')
    .where('slug', '=', process.env.SEED_TENANT_SLUG ?? 'demo')
    .executeTakeFirstOrThrow(() => new Error('Falta el negocio de la demo: correr pnpm db:seed'));
  const branch = await db
    .selectFrom('branches')
    .select('id')
    .where('tenant_id', '=', tenant.id)
    .where('code', '=', 'CENTRAL')
    .executeTakeFirstOrThrow();
  const location = await db
    .selectFrom('locations')
    .select('id')
    .where('branch_id', '=', branch.id)
    .orderBy('name')
    .executeTakeFirstOrThrow();
  const actor: Actor = { tenantId: tenant.id, userId: null, branchId: null };

  // Productos y mínimos (mín. = 7 días de venta, punto de pedido = 10, máximo = 30).
  const products = new Map<string, string>();
  for (const s of SAMPLES) {
    await db
      .insertInto('categories')
      .values({ tenant_id: tenant.id, name: s.category })
      .onConflict((oc) => oc.constraint('categories_tenant_name_key').doNothing())
      .execute();
    const category = await db
      .selectFrom('categories')
      .select('id')
      .where('tenant_id', '=', tenant.id)
      .where('name', '=', s.category)
      .executeTakeFirstOrThrow();
    const perishable = s.expiresIn !== undefined;
    await db
      .insertInto('products')
      .values({
        tenant_id: tenant.id,
        sku: s.sku,
        name: s.name,
        unit: s.unit,
        is_weighable: s.unit === 'kg',
        category_id: category.id,
        tracks_lots: perishable,
        tracks_expiry: perishable,
      })
      .onConflict((oc) => oc.constraint('products_tenant_sku_key').doNothing())
      .execute();
    const product = await db
      .selectFrom('products')
      .select('id')
      .where('tenant_id', '=', tenant.id)
      .where('sku', '=', s.sku)
      .executeTakeFirstOrThrow();
    products.set(s.sku, product.id);
    await db
      .insertInto('product_branch_settings')
      .values({
        tenant_id: tenant.id,
        product_id: product.id,
        branch_id: branch.id,
        min_stock: s.rate * 7,
        reorder_point: s.rate * 10,
        max_stock: s.rate * 30,
      })
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'product_id', 'branch_id']).doUpdateSet({
          min_stock: s.rate * 7,
          reorder_point: s.rate * 10,
          max_stock: s.rate * 30,
        }),
      )
      .execute();
  }

  const today = await businessToday(db);
  const rnd = random(20261206);
  const stock = new Map(SAMPLES.map((s) => [s.sku, 0]));
  const dated: { operationId: string; at: Date }[] = [];
  const round = (s: Sample, q: number) =>
    s.unit === 'kg' ? Math.round(q * 100) / 100 : Math.round(q);
  const move = async (
    key: string,
    when: Date,
    input: Omit<Parameters<typeof recordMovement>[2], 'idempotencyKey'>,
  ) => {
    const result = await recordMovement(db, actor, {
      ...input,
      idempotencyKey: `ejemplo-v2-${key}`,
    });
    dated.push({ operationId: result.operationId, at: when });
  };

  const already = await db
    .selectFrom('stock_operations')
    .select('id')
    .where('tenant_id', '=', tenant.id)
    .where('idempotency_key', '=', 'ejemplo-v2-venta-1') // la última: una corrida a medias se retoma
    .executeTakeFirst();
  for (let back = DAYS; back >= 0 && !already; back--) {
    const day = addDays(today, -back);
    // Compras: la inicial (lote que vence antes del reabastecimiento) y la de reposición.
    if (back === DAYS || back === RESTOCK_DAY) {
      const first = back === DAYS;
      const lines = SAMPLES.filter((s) => first || !s.noRestock).map((s) => {
        const quantity = round(s, s.rate * (first ? 28 : 30));
        stock.set(s.sku, (stock.get(s.sku) ?? 0) + quantity);
        const expires =
          s.expiresIn === undefined
            ? {}
            : {
                lotCode: `${s.sku.slice(3)}-V2-${day.replaceAll('-', '')}`,
                expiresOn: first ? addDays(today, 1) : addDays(today, s.expiresIn),
              };
        return {
          productId: products.get(s.sku) ?? '',
          quantity,
          unitCost: s.cost * (first ? 1 : 1.08),
          ...expires,
        };
      });
      await move(`compra-${back}`, at(day, 8), {
        type: 'RECEIPT',
        locationId: location.id,
        documentRef: `FC-EJ-${back}`,
        lines,
      });
    }
    if (back === 0) break; // hoy: sin ventas todavía
    // Ventas del día, en una operación; nunca más que lo que hay.
    const lines = SAMPLES.flatMap((s) => {
      const quantity = Math.min(
        round(s, s.rate * (0.6 + rnd() * 0.8)),
        (stock.get(s.sku) ?? 0) - (s.unit === 'kg' ? 0.5 : 1),
      );
      if (quantity <= 0) return [];
      stock.set(s.sku, (stock.get(s.sku) ?? 0) - quantity);
      return [{ productId: products.get(s.sku) ?? '', quantity: round(s, quantity) }];
    });
    if (lines.length > 0) {
      await move(`venta-${back}`, at(day, 19), { type: 'SALE', locationId: location.id, lines });
    }
    // Mermas: cada 4 días, un producto al azar.
    if (back % 4 === 0) {
      const s = SAMPLES[Math.floor(rnd() * SAMPLES.length)] ?? SAMPLES[0];
      const perishable = s?.expiresIn !== undefined;
      const quantity = s && round(s, 1 + rnd() * 2);
      if (s && quantity && (stock.get(s.sku) ?? 0) > quantity + 1) {
        stock.set(s.sku, (stock.get(s.sku) ?? 0) - quantity);
        await move(`merma-${back}`, at(day, 20), {
          type: perishable && back % 8 === 0 ? 'EXPIRY' : 'WASTE',
          locationId: location.id,
          reason:
            perishable && back % 8 === 0
              ? 'Vencido en góndola'
              : (WASTE_REASONS[back % 3] ?? 'Merma'),
          lines: [{ productId: products.get(s.sku) ?? '', quantity }],
        });
      }
    }
  }

  // Fecha simulada de cada operación (el orden del libro ya es el cronológico).
  await db.transaction().execute(async (trx) => {
    await sql`alter table stock_movements disable trigger stock_movements_append_only`.execute(trx);
    for (const { operationId, at: when } of dated) {
      await sql`update stock_movements set created_at = ${when} where operation_id = ${operationId}`.execute(
        trx,
      );
      await sql`update stock_operations set created_at = ${when} where id = ${operationId}`.execute(
        trx,
      );
    }
    await sql`alter table stock_movements enable trigger stock_movements_append_only`.execute(trx);
  });

  for (let back = DAYS; back >= 0; back--) await takeSnapshot(db, tenant.id, addDays(today, -back));
  const alerts = await refreshAlerts(db, tenant.id);
  console.log(
    `✔ ${dated.length} operaciones, ${DAYS + 1} fotos diarias, ${alerts.open} alertas abiertas`,
  );
} finally {
  await db.destroy();
}
