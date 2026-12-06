import { ALERT_KINDS, EXPIRY_WARNING_DAYS, type Dashboard } from '@fasttrack/shared';
import { sql, type RawBuilder } from 'kysely';
import type { Db } from '../../db/index.js';
import type { Actor } from '../inventory/service.js';
import { BUSINESS_TZ } from './jobs.js';

type Rows<K extends keyof Dashboard> = Dashboard[K];

async function rows<T>(db: Db, query: RawBuilder<T>): Promise<T[]> {
  return (await query.execute(db)).rows;
}

/**
 * Tablero de reportes (📦 › 14): stock valorizado, bajo mínimo con sugerencia de compra, próximos a
 * vencer, mermas por motivo y rotación con días de cobertura. Quien está atado a una sucursal solo
 * ve la suya. Los importes salen como texto decimal, igual que en el resto de la API.
 */
export async function dashboard(
  db: Db,
  actor: Actor,
  f: { branchId?: string | undefined; days: number },
): Promise<Dashboard> {
  const branchId = actor.branchId ?? f.branchId;
  const t = actor.tenantId;
  const inBranch = (col: string) =>
    branchId === undefined ? sql`true` : sql`${sql.ref(col)} = ${branchId}`;
  const today = sql`(now() at time zone ${BUSINESS_TZ})::date`;
  const since = sql`now() - make_interval(days => ${f.days}::int)`;

  const [byBranch, byCategory, series, belowMin, expiring, waste, rotation, alerts, tenant] =
    await Promise.all([
      rows(
        db,
        sql<Rows<'valuation'>['byBranch'][number]>`
          select b.id as "branchId", b.name as "branchName",
                 coalesce(round(sum(s.on_hand * s.avg_cost), 2), 0)::text as value
          from branches b
          left join stock_balances s on s.branch_id = b.id
          where b.tenant_id = ${t} and ${inBranch('b.id')}
          group by b.id, b.name order by b.name`,
      ),
      rows(
        db,
        sql<Rows<'valuation'>['byCategory'][number]>`
          select coalesce(c.name, 'Sin categoría') as category,
                 round(sum(s.on_hand * s.avg_cost), 2)::text as value
          from stock_balances s
          join products p on p.id = s.product_id
          left join categories c on c.id = p.category_id
          where s.tenant_id = ${t} and ${inBranch('s.branch_id')}
          group by 1 having sum(s.on_hand * s.avg_cost) > 0
          order by sum(s.on_hand * s.avg_cost) desc limit 8`,
      ),
      rows(
        db,
        sql<Rows<'valuation'>['series'][number]>`
          select snapshot_date::text as date, sum(value)::text as value
          from stock_daily_snapshots
          where tenant_id = ${t} and ${inBranch('branch_id')}
            and snapshot_date > ${today} - ${f.days}::int
          group by snapshot_date order by snapshot_date`,
      ),
      // Sugerencia: completar hasta el máximo (o el doble del punto de pedido o del mínimo),
      // descontando lo que ya está pedido a proveedores y todavía no llegó.
      rows(
        db,
        sql<Rows<'belowMin'>[number]>`
          with bal as (
            select branch_id, product_id, sum(on_hand - reserved) as available
            from stock_balances where tenant_id = ${t}
            group by branch_id, product_id
          ), ord as (
            select o.branch_id, l.product_id,
                   sum(greatest(l.quantity - l.received_quantity, 0)) as on_order
            from purchase_orders o join purchase_order_lines l on l.order_id = o.id
            where o.tenant_id = ${t} and o.status in ('open', 'partial')
            group by o.branch_id, l.product_id
          ), need as (
            select pbs.*, p.sku, p.name, p.unit, b.name as branch_name,
                   coalesce(bal.available, 0) as available,
                   coalesce(ord.on_order, 0) as on_order,
                   greatest(coalesce(pbs.max_stock,
                     greatest(coalesce(pbs.reorder_point, 0), coalesce(pbs.min_stock, 0)) * 2)
                     - coalesce(bal.available, 0) - coalesce(ord.on_order, 0), 0) as raw
            from product_branch_settings pbs
            join products p on p.id = pbs.product_id and p.is_active
            join branches b on b.id = pbs.branch_id
            left join bal on bal.branch_id = pbs.branch_id and bal.product_id = pbs.product_id
            left join ord on ord.branch_id = pbs.branch_id and ord.product_id = pbs.product_id
            where pbs.tenant_id = ${t} and pbs.is_active and ${inBranch('pbs.branch_id')}
              and (coalesce(bal.available, 0) < pbs.min_stock
                   or coalesce(bal.available, 0) <= pbs.reorder_point)
          )
          select product_id as "productId", sku, name as "productName", unit,
                 branch_id as "branchId", branch_name as "branchName",
                 available::numeric(14,3)::text as available,
                 min_stock::text as "minStock", reorder_point::text as "reorderPoint",
                 max_stock::text as "maxStock", on_order::numeric(14,3)::text as "onOrder",
                 (case when unit = 'unit' then ceil(raw) else round(raw, 3) end)
                   ::numeric(14,3)::text as suggested
          from need order by available - coalesce(min_stock, reorder_point) , name limit 50`,
      ),
      rows(
        db,
        sql<Rows<'expiring'>[number]>`
          select lots.id as "lotId", lots.code, lots.expires_on::text as "expiresOn",
                 (lots.expires_on - ${today})::int as "daysLeft",
                 p.sku, p.name as "productName", b.name as "branchName",
                 sum(s.on_hand)::numeric(14,3)::text as "onHand",
                 round(sum(s.on_hand * s.avg_cost), 2)::text as value
          from stock_balances s
          join lots on lots.id = s.lot_id
          join products p on p.id = s.product_id
          join branches b on b.id = s.branch_id
          where s.tenant_id = ${t} and ${inBranch('s.branch_id')} and s.on_hand > 0
            and lots.expires_on <= ${today} + ${EXPIRY_WARNING_DAYS}::int
          group by lots.id, p.id, b.id
          order by lots.expires_on, p.name limit 50`,
      ),
      rows(
        db,
        sql<Rows<'waste'>['byReason'][number]>`
          select m.type, coalesce(nullif(trim(o.reason), ''), 'Sin motivo') as reason,
                 sum(-m.quantity)::numeric(14,3)::text as quantity,
                 round(sum(-m.quantity * coalesce(m.unit_cost, m.avg_cost_after, 0)), 2)::text as value
          from stock_movements m
          join stock_operations o on o.id = m.operation_id
          where m.tenant_id = ${t} and m.type in ('WASTE', 'EXPIRY') and m.created_at >= ${since}
            and ${inBranch('m.branch_id')}
          group by 1, 2 order by sum(-m.quantity * coalesce(m.unit_cost, m.avg_cost_after, 0)) desc`,
      ),
      // Rotación: lo vendido en el período (neto de devoluciones de clientes) y cuántos días
      // alcanza el disponible a ese ritmo.
      rows(
        db,
        sql<Rows<'rotation'>[number]>`
          with sold as (
            select product_id, sum(-quantity) as sold
            from stock_movements
            where tenant_id = ${t} and type in ('SALE', 'CUSTOMER_RETURN')
              and created_at >= ${since} and ${inBranch('branch_id')}
            group by product_id having sum(-quantity) > 0
          ), bal as (
            select product_id, sum(on_hand - reserved) as available
            from stock_balances where tenant_id = ${t} and ${inBranch('branch_id')}
            group by product_id
          )
          select p.id as "productId", p.sku, p.name as "productName", p.unit,
                 sold.sold::numeric(14,3)::text as sold,
                 round(sold.sold / ${f.days}::int, 3)::text as "avgDaily",
                 coalesce(bal.available, 0)::numeric(14,3)::text as available,
                 round(greatest(coalesce(bal.available, 0), 0) / (sold.sold / ${f.days}::int), 1)::text
                   as "coverageDays"
          from sold join products p on p.id = sold.product_id
          left join bal on bal.product_id = sold.product_id
          order by sold.sold desc, p.name limit 10`,
      ),
      rows(
        db,
        sql<{ kind: (typeof ALERT_KINDS)[number]; n: number }>`
          select kind, count(*)::int as n from stock_alerts
          where tenant_id = ${t} and resolved_at is null and ${inBranch('branch_id')}
          group by kind`,
      ),
      db
        .selectFrom('tenants')
        .select('alerts_checked_at')
        .where('id', '=', t)
        .executeTakeFirstOrThrow(),
    ]);

  const total = byBranch.reduce((acc, b) => acc + Math.round(Number(b.value) * 100), 0) / 100;
  const wasteTotal = waste.reduce((acc, w) => acc + Math.round(Number(w.value) * 100), 0) / 100;
  const open = Object.fromEntries(ALERT_KINDS.map((k) => [k, 0])) as Record<
    (typeof ALERT_KINDS)[number],
    number
  >;
  for (const a of alerts) open[a.kind] = a.n;

  return {
    days: f.days,
    valuation: { total: total.toFixed(2), byBranch, byCategory, series },
    belowMin,
    expiring,
    waste: { total: wasteTotal.toFixed(2), byReason: waste },
    rotation,
    alerts: { open, lastRunAt: tenant.alerts_checked_at?.toISOString() ?? null },
  };
}
