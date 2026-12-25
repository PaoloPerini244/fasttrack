import {
  fromMilli,
  needsRecount,
  toMilli,
  type Count,
  type CountData,
  type CountEntryData,
  type CountStatus,
} from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { recordMovement, type Actor, type Trx } from '../inventory/service.js';
import { stockSettings } from '../inventory/settings.js';
import { destination } from '../purchases/service.js';

// Inventario físico (📦 Reglas de negocio de stock › 11). Al iniciar se guarda el saldo teórico de
// cada producto y el último movimiento del libro (`snapshot_seq`). Se cuenta a ciegas; al cerrar,
// la diferencia de cada producto es lo contado menos el teórico de la foto más lo que se movió en
// la ubicación entre la foto y el momento en que se contó. Si una diferencia pasa el umbral, se
// recuenta; después el encargado (hasta su umbral) o el dueño aprueba y el ajuste pasa por el
// servicio de inventario.

const notFound = () => new AppError(404, 'not_found', 'No existe el conteo');
const label = (n: number) => `INV-${String(n).padStart(5, '0')}`;
const OPEN: CountStatus[] = ['counting', 'recount', 'review'];

async function lockCount(trx: Trx, actor: Actor, id: string) {
  const count = await trx
    .selectFrom('inventory_counts')
    .select([
      'id',
      sql<number>`number::int`.as('number'),
      'status',
      'branch_id',
      'location_id',
      'snapshot_seq',
    ])
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!count || (actor.branchId !== null && count.branch_id !== actor.branchId)) throw notFound();
  return count;
}

/** Saldo de un producto en la ubicación al momento de la foto: el de hoy menos lo movido después. */
const snapshotBalance = sql<string>`(
  coalesce((select sum(b.on_hand) from stock_balances b
    where b.tenant_id = c.tenant_id and b.location_id = c.location_id and b.product_id = p.id), 0)
  - coalesce((select sum(m.quantity) from stock_movements m
    where m.tenant_id = c.tenant_id and m.location_id = c.location_id and m.product_id = p.id
      and m.seq > c.snapshot_seq), 0)
)`;
/** Costo promedio del producto en la ubicación (ponderado entre sus lotes). */
const locationCost = sql<string>`coalesce((
  select case when sum(b.on_hand) > 0 then sum(b.on_hand * b.avg_cost) / sum(b.on_hand)
    else max(b.avg_cost) end
  from stock_balances b
  where b.tenant_id = c.tenant_id and b.location_id = c.location_id and b.product_id = p.id
), 0)`;

export async function startCount(db: Db, actor: Actor, input: CountData): Promise<string> {
  const location = await destination(db, actor, input.locationId);
  if (input.categoryId) {
    const category = await db
      .selectFrom('categories')
      .select('id')
      .where('tenant_id', '=', actor.tenantId)
      .where('id', '=', input.categoryId)
      .executeTakeFirst();
    if (!category) throw new AppError(422, 'validation_error', 'No existe la categoría');
  }
  try {
    return await db.transaction().execute(async (trx) => {
      const count = await trx
        .insertInto('inventory_counts')
        .values({
          tenant_id: actor.tenantId,
          branch_id: location.branchId,
          location_id: location.id,
          scope: input.scope,
          category_id: input.scope === 'cycle' ? (input.categoryId ?? null) : null,
          snapshot_seq: sql`(select coalesce(max(seq), 0) from stock_movements where tenant_id = ${actor.tenantId})`,
          notes: input.notes ?? null,
          created_by: actor.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      // Cíclico: todos los productos activos de la categoría. Total: los que tienen saldo ahí.
      await sql`
        insert into inventory_count_lines (tenant_id, count_id, product_id, expected, unit_cost)
        select c.tenant_id, c.id, p.id, ${snapshotBalance}, ${locationCost}
        from inventory_counts c
        join products p on p.tenant_id = c.tenant_id and p.is_active
        where c.id = ${count.id}
          and (
            (c.scope = 'cycle' and p.category_id = c.category_id)
            or (c.scope = 'full' and exists (
              select 1 from stock_balances b
              where b.tenant_id = c.tenant_id and b.location_id = c.location_id
                and b.product_id = p.id and b.on_hand <> 0))
          )
      `.execute(trx);
      return count.id;
    });
  } catch (err) {
    const { code, constraint } = (err ?? {}) as { code?: string; constraint?: string };
    if (code === '23505' && constraint === 'inventory_counts_open_location_key') {
      throw new AppError(409, 'conflict', 'Ya hay un conteo abierto en esa ubicación');
    }
    throw err;
  }
}

/** Una lectura o una corrección del contador (en recuento, solo los productos marcados). */
export async function recordEntry(
  db: Db,
  actor: Actor,
  countId: string,
  input: CountEntryData,
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const count = await lockCount(trx, actor, countId);
    if (count.status !== 'counting' && count.status !== 'recount') {
      throw new AppError(409, 'conflict', 'El conteo ya se cerró');
    }
    const product = await trx
      .selectFrom('products')
      .select(['name', 'unit'])
      .where('tenant_id', '=', actor.tenantId)
      .where('id', '=', input.productId)
      .executeTakeFirst();
    if (!product) throw new AppError(422, 'validation_error', 'No existe el producto');
    if (product.unit === 'unit' && toMilli(input.quantity) % 1000 !== 0) {
      throw new AppError(422, 'validation_error', `${product.name} se cuenta por unidades enteras`);
    }
    if (count.status === 'counting') {
      // Un producto que no estaba en la foto (otra categoría, sin saldo) se suma al conteo.
      await sql`
        insert into inventory_count_lines (tenant_id, count_id, product_id, expected, unit_cost)
        select c.tenant_id, c.id, p.id, ${snapshotBalance}, ${locationCost}
        from inventory_counts c
        join products p on p.tenant_id = c.tenant_id and p.id = ${input.productId}
        where c.id = ${countId}
        on conflict (count_id, product_id) do nothing
      `.execute(trx);
    }
    const column = count.status === 'counting' ? 'counted' : 'recount';
    const at = count.status === 'counting' ? 'counted_at' : 'recounted_at';
    const updated = await trx
      .updateTable('inventory_count_lines')
      .set({
        [column]:
          input.mode === 'add'
            ? sql`coalesce(${sql.ref(column)}, 0) + ${input.quantity}`
            : input.quantity,
        [at]: new Date(),
      })
      .where('count_id', '=', countId)
      .where('product_id', '=', input.productId)
      .$if(count.status === 'recount', (q) => q.where('needs_recount', '=', true))
      .executeTakeFirst();
    if (updated.numUpdatedRows === 0n) {
      throw new AppError(422, 'validation_error', `${product.name} no está para recontar`);
    }
  });
}

interface LineDiff {
  productId: string;
  unitCost: string;
  expected: string;
  final: string;
  difference: string;
}

/**
 * Teórico al momento de contar y diferencia de cada línea. Lo no contado vale 0; en las líneas
 * recontadas vale el recuento.
 */
function lineDiffs(db: Trx | Db, tenantId: string, countId: string) {
  return db
    .selectFrom('inventory_count_lines as l')
    .innerJoin('inventory_counts as c', 'c.id', 'l.count_id')
    .select([
      'l.product_id as productId',
      sql<string>`l.unit_cost::text`.as('unitCost'),
      sql<string>`(l.expected + coalesce((
        select sum(m.quantity) from stock_movements m
        where m.tenant_id = c.tenant_id and m.location_id = c.location_id
          and m.product_id = l.product_id and m.seq > c.snapshot_seq
          and m.created_at <= coalesce(
            case when l.recount is not null then l.recounted_at else l.counted_at end,
            c.submitted_at, now())
      ), 0))::text`.as('expected'),
      sql<string>`coalesce(l.recount, l.counted, 0)::text`.as('final'),
    ])
    .where('l.tenant_id', '=', tenantId)
    .where('l.count_id', '=', countId)
    .execute()
    .then((rows) =>
      rows.map((r): LineDiff => ({
        ...r,
        difference: fromMilli(toMilli(r.final) - toMilli(r.expected)),
      })),
    );
}

/**
 * Cierra el conteo. La primera vez marca para recuento las diferencias que pasan el umbral (si hay,
 * vuelve a los contadores); después queda para aprobar.
 */
export async function submitCount(db: Db, actor: Actor, countId: string): Promise<void> {
  const settings = await stockSettings(db, actor.tenantId);
  await db.transaction().execute(async (trx) => {
    const count = await lockCount(trx, actor, countId);
    if (count.status !== 'counting' && count.status !== 'recount') {
      throw new AppError(409, 'conflict', 'El conteo ya se cerró');
    }
    const now = new Date();
    if (count.status === 'counting') {
      await trx
        .updateTable('inventory_count_lines')
        .set({ counted: 0, counted_at: now })
        .where('count_id', '=', countId)
        .where('counted', 'is', null)
        .execute();
      const flagged = (await lineDiffs(trx, actor.tenantId, countId))
        .filter((d) => needsRecount(toMilli(d.difference), Number(d.unitCost), settings))
        .map((d) => d.productId);
      if (flagged.length > 0) {
        await trx
          .updateTable('inventory_count_lines')
          .set({ needs_recount: true })
          .where('count_id', '=', countId)
          .where('product_id', 'in', flagged)
          .execute();
        await trx
          .updateTable('inventory_counts')
          .set({ status: 'recount' })
          .where('id', '=', countId)
          .execute();
        return;
      }
    } else {
      await trx
        .updateTable('inventory_count_lines')
        .set({ recount: 0, recounted_at: now })
        .where('count_id', '=', countId)
        .where('needs_recount', '=', true)
        .where('recount', 'is', null)
        .execute();
    }
    await trx
      .updateTable('inventory_counts')
      .set({ status: 'review', submitted_at: now })
      .where('id', '=', countId)
      .execute();
  });
}

/** Lote al que entra un sobrante de un producto con lote: el de vencimiento más lejano. */
async function surplusLot(db: Db, tenantId: string, locationId: string, productId: string) {
  const lot = await db
    .selectFrom('lots as t')
    .leftJoin('stock_balances as b', (j) =>
      j.onRef('b.lot_id', '=', 't.id').on('b.location_id', '=', locationId),
    )
    .select('t.id')
    .where('t.tenant_id', '=', tenantId)
    .where('t.product_id', '=', productId)
    .orderBy(sql`b.id is null`)
    .orderBy(sql`t.expires_on desc nulls last`)
    .executeTakeFirst();
  return lot?.id;
}

/** Aprueba el ajuste: un movimiento ADJUSTMENT por diferencia, dentro del umbral de quien aprueba. */
export async function approveCount(
  db: Db,
  actor: Actor,
  countId: string,
  idempotencyKey: string,
  maxValue: number | undefined,
): Promise<{ operationId: string | null; replayed: boolean }> {
  const count = await db
    .selectFrom('inventory_counts')
    .select([
      sql<number>`number::int`.as('number'),
      'status',
      'branch_id',
      'location_id',
      'operation_id',
    ])
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', countId)
    .executeTakeFirst();
  if (!count || (actor.branchId !== null && count.branch_id !== actor.branchId)) throw notFound();
  if (count.status === 'approved') return { operationId: count.operation_id, replayed: true };
  if (count.status !== 'review') {
    throw new AppError(409, 'conflict', 'El conteo todavía no está cerrado para aprobar');
  }
  const markApproved = async (trx: Trx, operationId: string | null) => {
    const locked = await lockCount(trx, actor, countId);
    if (locked.status !== 'review') throw new AppError(409, 'conflict', 'El conteo ya cambió');
    await trx
      .updateTable('inventory_counts')
      .set({
        status: 'approved',
        approved_by: actor.userId,
        approved_at: new Date(),
        operation_id: operationId,
      })
      .where('id', '=', countId)
      .execute();
  };

  const diffs = (await lineDiffs(db, actor.tenantId, countId)).filter(
    (d) => toMilli(d.difference) !== 0,
  );
  if (diffs.length === 0) {
    await db.transaction().execute((trx) => markApproved(trx, null));
    return { operationId: null, replayed: false };
  }
  const tracked = new Set(
    (
      await db
        .selectFrom('products')
        .select('id')
        .where('tenant_id', '=', actor.tenantId)
        .where(
          'id',
          'in',
          diffs.map((d) => d.productId),
        )
        .where((eb) => eb.or([eb('tracks_lots', '=', true), eb('tracks_expiry', '=', true)]))
        .execute()
    ).map((p) => p.id),
  );
  const lines = [];
  for (const d of diffs) {
    const quantity = Number(d.difference);
    let lotId: string | undefined;
    if (quantity > 0 && tracked.has(d.productId)) {
      lotId = await surplusLot(db, actor.tenantId, count.location_id, d.productId);
      if (!lotId) {
        throw new AppError(
          422,
          'validation_error',
          'Sobra un producto con lote que nunca tuvo lote: cargalo con un ingreso',
        );
      }
    }
    lines.push({
      productId: d.productId,
      quantity,
      unitCost: Number(d.unitCost),
      ...(lotId && { lotId }),
    });
  }
  const result = await recordMovement(
    db,
    actor,
    {
      idempotencyKey,
      type: 'ADJUSTMENT',
      locationId: count.location_id,
      reason: `Inventario físico ${label(count.number)}`,
      documentRef: label(count.number),
      lines,
    },
    {
      allowInactive: true,
      ...(maxValue !== undefined && { maxValue }),
      within: (trx, operationId) => markApproved(trx, operationId),
    },
  );
  return { operationId: result.operationId, replayed: result.replayed };
}

export async function cancelCount(db: Db, actor: Actor, countId: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const count = await lockCount(trx, actor, countId);
    if (!OPEN.includes(count.status)) throw new AppError(409, 'conflict', 'El conteo ya se cerró');
    await trx
      .updateTable('inventory_counts')
      .set({ status: 'cancelled' })
      .where('id', '=', countId)
      .execute();
  });
}

function summaries(db: Db, actor: Actor) {
  return db
    .selectFrom('inventory_counts as c')
    .innerJoin('locations as l', 'l.id', 'c.location_id')
    .innerJoin('branches as b', 'b.id', 'c.branch_id')
    .leftJoin('categories as k', 'k.id', 'c.category_id')
    .leftJoin('users as u', 'u.id', 'c.created_by')
    .select([
      'c.id',
      sql<number>`c.number::int`.as('number'),
      'c.status',
      'c.scope',
      'c.location_id as locationId',
      sql<string>`b.name || ' · ' || l.name`.as('locationName'),
      'k.name as categoryName',
      'c.created_at as createdAt',
      'u.name as createdBy',
    ])
    .where('c.tenant_id', '=', actor.tenantId)
    .$if(actor.branchId !== null, (q) => q.where('c.branch_id', '=', actor.branchId ?? ''));
}

export function listCounts(db: Db, actor: Actor) {
  return summaries(db, actor).orderBy('c.created_at', 'desc').limit(100).execute();
}

/**
 * Detalle del conteo. El teórico y las diferencias solo los ve quien aprueba y recién cuando el
 * conteo está cerrado: mientras se cuenta (o recuenta) es ciego para todos.
 */
export async function countDetail(
  db: Db,
  actor: Actor,
  id: string,
  canApprove: boolean,
): Promise<Count> {
  const count = await summaries(db, actor)
    .leftJoin('users as a', 'a.id', 'c.approved_by')
    .select([
      'c.approved_at as approvedAt',
      'a.name as approvedBy',
      'c.operation_id as operationId',
    ])
    .where('c.id', '=', id)
    .executeTakeFirst();
  if (!count) throw notFound();
  const lines = await db
    .selectFrom('inventory_count_lines as l')
    .innerJoin('products as p', 'p.id', 'l.product_id')
    .select([
      'l.product_id as productId',
      'p.name as productName',
      'p.sku',
      'p.unit',
      sql<string | null>`l.counted::text`.as('counted'),
      sql<string | null>`l.recount::text`.as('recount'),
      'l.needs_recount as needsRecount',
    ])
    .where('l.tenant_id', '=', actor.tenantId)
    .where('l.count_id', '=', id)
    .orderBy('p.name')
    .execute();
  const visible = canApprove && (count.status === 'review' || count.status === 'approved');
  const diffs = visible
    ? new Map((await lineDiffs(db, actor.tenantId, id)).map((d) => [d.productId, d]))
    : null;
  let total = 0;
  const out = lines.map((l) => {
    const d = diffs?.get(l.productId);
    const value = d ? (toMilli(d.difference) * Number(d.unitCost)) / 1000 : null;
    if (value !== null) total += Math.abs(value);
    return {
      ...l,
      expected: d?.expected ?? null,
      difference: d?.difference ?? null,
      differenceValue: value === null ? null : value.toFixed(2),
    };
  });
  return { ...count, lines: out, totalDifferenceValue: diffs ? total.toFixed(2) : null };
}
