import type { BalancePage, KardexEntry, ProductBranchSettings, Transfer } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { BUSINESS_TZ } from '../business-day.js';
import { availableSql } from './available.js';
import type { Actor } from './service.js';

/** Sucursal efectiva: quien está atado a una sucursal solo ve la suya. */
const scopeBranch = (actor: Actor, branchId: string | undefined) => actor.branchId ?? branchId;

/** Saldos por producto y ubicación (sumando lotes), con el valor al costo promedio. */
export async function listBalances(
  db: Db,
  actor: Actor,
  f: {
    branchId?: string | undefined;
    locationId?: string | undefined;
    q?: string | undefined;
    onlyWithStock: boolean;
    page: number;
    pageSize: number;
  },
): Promise<BalancePage> {
  const branchId = scopeBranch(actor, f.branchId);
  const { locationId } = f;
  const rows = await db
    .selectFrom('stock_balances as s')
    .innerJoin('products as p', 'p.id', 's.product_id')
    .innerJoin('locations as l', 'l.id', 's.location_id')
    .innerJoin('branches as b', 'b.id', 's.branch_id')
    .leftJoin('lots', 'lots.id', 's.lot_id')
    .leftJoin('product_branch_settings as pbs', (join) =>
      join.onRef('pbs.product_id', '=', 's.product_id').onRef('pbs.branch_id', '=', 's.branch_id'),
    )
    .select([
      'p.id as productId',
      'p.sku',
      'p.name as productName',
      'p.unit',
      'b.id as branchId',
      'b.name as branchName',
      'l.id as locationId',
      'l.name as locationName',
      sql<string>`sum(s.on_hand)::numeric(14,3)::text`.as('onHand'),
      sql<string>`sum(s.reserved)::numeric(14,3)::text`.as('reserved'),
      sql<string>`(sum(s.on_hand) - sum(s.reserved))::numeric(14,3)::text`.as('available'),
      'p.tracks_lots as tracksLots',
      'p.tracks_expiry as tracksExpiry',
      sql<string>`${availableSql(
        sql`${actor.tenantId}::uuid`,
        sql.ref('p.id'),
        sql.ref('b.id'),
      )}::numeric(14,3)::text`.as('branchAvailable'),
      sql<string>`coalesce(round(sum(s.on_hand * s.avg_cost) / nullif(sum(s.on_hand), 0), 4), max(s.avg_cost))::text`.as(
        'avgCost',
      ),
      sql<string>`round(sum(s.on_hand * s.avg_cost), 2)::text`.as('value'),
      sql<BalancePage['items'][number]['lots']>`coalesce(
        json_agg(json_build_object('lotId', lots.id, 'code', lots.code, 'expiresOn', lots.expires_on,
          'onHand', s.on_hand::text) order by lots.expires_on nulls last, lots.code)
        filter (where s.lot_id is not null and s.on_hand <> 0), '[]')`.as('lots'),
      sql<string | null>`pbs.min_stock::text`.as('minStock'),
      sql<boolean>`sum(s.on_hand) < 0`.as('needsReview'),
      sql<string>`count(*) over ()`.as('total'),
    ])
    .where('s.tenant_id', '=', actor.tenantId)
    .$call((q) => (branchId === undefined ? q : q.where('s.branch_id', '=', branchId)))
    .$call((q) => (locationId === undefined ? q : q.where('s.location_id', '=', locationId)))
    .$if(!!f.q, (q) =>
      q.where((eb) =>
        eb.or([
          sql<boolean>`p.name_norm like '%' || catalog_norm(${f.q}) || '%'`,
          eb('p.sku', 'ilike', `${f.q}%`),
        ]),
      ),
    )
    .groupBy(['p.id', 'b.id', 'l.id', 'pbs.min_stock'])
    .$if(f.onlyWithStock, (q) => q.having(sql<boolean>`sum(s.on_hand) <> 0`))
    .orderBy('p.name')
    .orderBy('b.name')
    .orderBy('l.name')
    .limit(f.pageSize)
    .offset((f.page - 1) * f.pageSize)
    .execute();
  return {
    total: Number(rows[0]?.total ?? 0),
    items: rows.map(({ total: _t, ...r }) => r),
  };
}

/**
 * Kardex: movimientos del producto con el saldo acumulado en el alcance pedido (todo el negocio,
 * una sucursal o una ubicación). Devuelve los últimos `limit`, del más viejo al más nuevo.
 */
export async function kardex(
  db: Db,
  actor: Actor,
  productId: string,
  f: {
    branchId?: string | undefined;
    locationId?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    limit: number;
  },
): Promise<KardexEntry[]> {
  const branchId = scopeBranch(actor, f.branchId);
  const { locationId } = f;
  const inner = db
    .selectFrom('stock_movements as m')
    .innerJoin('locations as l', 'l.id', 'm.location_id')
    .innerJoin('branches as b', 'b.id', 'm.branch_id')
    .innerJoin('stock_operations as op', 'op.id', 'm.operation_id')
    .leftJoin('lots', 'lots.id', 'm.lot_id')
    .leftJoin('users as u', 'u.id', 'm.user_id')
    .select([
      'm.id',
      'm.seq',
      'm.operation_id as operationId',
      'm.created_at as createdAt',
      'm.type',
      'm.location_id as locationId',
      sql<string>`b.name || ' · ' || l.name`.as('locationName'),
      'lots.code as lotCode',
      'm.quantity',
      'm.unit_cost as unitCost',
      sql<string>`sum(m.quantity) over (order by m.seq)::numeric(14,3)::text`.as('balance'),
      'op.reason',
      'op.document_ref as documentRef',
      'u.name as userName',
      'm.needs_review as needsReview',
      'm.reverses_movement_id as reversesMovementId',
      sql<
        string | null
      >`(select r.id from stock_movements r where r.reverses_movement_id = m.id)`.as('reversedBy'),
    ])
    .where('m.tenant_id', '=', actor.tenantId)
    .where('m.product_id', '=', productId)
    .$call((q) => (branchId === undefined ? q : q.where('m.branch_id', '=', branchId)))
    .$call((q) => (locationId === undefined ? q : q.where('m.location_id', '=', locationId)));
  const rows = await db
    .selectFrom(inner.as('k'))
    .selectAll()
    .$if(f.from !== undefined, (q) =>
      q.where(
        'k.createdAt',
        '>=',
        sql<Date>`${f.from}::date::timestamp at time zone ${BUSINESS_TZ}`,
      ),
    )
    .$if(f.to !== undefined, (q) =>
      q.where(
        'k.createdAt',
        '<',
        sql<Date>`(${f.to}::date + 1)::timestamp at time zone ${BUSINESS_TZ}`,
      ),
    )
    .orderBy('k.seq', 'desc')
    .limit(f.limit)
    .execute();
  return rows.reverse().map(({ seq: _s, ...r }) => r);
}

/** Transferencias, las en tránsito primero. */
export async function listTransfers(db: Db, actor: Actor, status?: string): Promise<Transfer[]> {
  const own = actor.branchId;
  const rows = await db
    .selectFrom('transfers as t')
    .innerJoin('locations as lf', 'lf.id', 't.from_location_id')
    .innerJoin('branches as bf', 'bf.id', 'lf.branch_id')
    .innerJoin('locations as lt', 'lt.id', 't.to_location_id')
    .innerJoin('branches as bt', 'bt.id', 'lt.branch_id')
    .select([
      't.id',
      't.status',
      't.from_location_id as fromLocationId',
      sql<string>`bf.name || ' · ' || lf.name`.as('fromName'),
      't.to_location_id as toLocationId',
      sql<string>`bt.name || ' · ' || lt.name`.as('toName'),
      't.created_at as createdAt',
      't.received_at as receivedAt',
      't.send_operation_id as sendOperationId',
      sql<Transfer['lines']>`(
        select coalesce(json_agg(json_build_object('id', tl.id, 'productId', tl.product_id,
          'productName', p.name, 'lotCode', lots.code, 'quantity', tl.quantity::text,
          'receivedQuantity', tl.received_quantity::text) order by p.name), '[]')
        from transfer_lines tl join products p on p.id = tl.product_id
        left join lots on lots.id = tl.lot_id where tl.transfer_id = t.id)`.as('lines'),
    ])
    .where('t.tenant_id', '=', actor.tenantId)
    .$call((q) =>
      own === null
        ? q
        : q.where((eb) => eb.or([eb('lf.branch_id', '=', own), eb('lt.branch_id', '=', own)])),
    )
    .$if(status !== undefined, (q) => q.where('t.status', '=', status as Transfer['status']))
    .orderBy(sql`t.status = 'in_transit'`, 'desc')
    .orderBy('t.created_at', 'desc')
    .limit(100)
    .execute();
  return rows;
}

export async function productSettings(
  db: Db,
  actor: Actor,
  productId: string,
): Promise<ProductBranchSettings[]> {
  const own = actor.branchId;
  return db
    .selectFrom('product_branch_settings')
    .select([
      'product_id as productId',
      'branch_id as branchId',
      sql<string | null>`min_stock::text`.as('minStock'),
      sql<string | null>`reorder_point::text`.as('reorderPoint'),
      sql<string | null>`max_stock::text`.as('maxStock'),
      'is_active as isActive',
    ])
    .where('tenant_id', '=', actor.tenantId)
    .where('product_id', '=', productId)
    .$call((q) => (own === null ? q : q.where('branch_id', '=', own)))
    .execute();
}
