import { sql, type RawBuilder } from 'kysely';
import { businessDateSql } from '../business-day.js';

/** Ubicaciones de donde se puede vender (no la de mermas ni la de tránsito). */
export const SELLABLE_KINDS = ['storage', 'sales_floor'] as const;

/**
 * Disponible de un producto en una sucursal: físico − reservado en ubicaciones vendibles y activas,
 * sin lotes vencidos, nunca negativo. Es la misma regla que usa el bot para vender
 * (`availability()` de orders/service.ts); acá va como subconsulta correlacionada.
 */
export function availableSql(
  tenantId: RawBuilder<unknown>,
  productId: RawBuilder<unknown>,
  branchId: RawBuilder<unknown>,
): RawBuilder<number> {
  return sql<number>`(
    select greatest(coalesce(sum(s.on_hand - s.reserved), 0), 0)::float8
    from stock_balances s
    join locations l on l.id = s.location_id
    left join lots on lots.id = s.lot_id
    where s.tenant_id = ${tenantId} and s.product_id = ${productId} and s.branch_id = ${branchId}
      and l.kind in (${sql.join([...SELLABLE_KINDS])}) and l.is_active
      and (lots.expires_on is null or lots.expires_on >= ${businessDateSql})
  )`;
}

/**
 * La misma regla que `availableSql`, para todo el negocio de una vez: subconsulta con
 * `branch_id`, `product_id` y `available` (los que no tienen saldo vendible no aparecen).
 */
export function sellableBalancesSql(tenantId: string): RawBuilder<unknown> {
  return sql`(
    select s.branch_id, s.product_id, greatest(sum(s.on_hand - s.reserved), 0) as available
    from stock_balances s
    join locations l on l.id = s.location_id
    left join lots on lots.id = s.lot_id
    where s.tenant_id = ${tenantId}
      and l.kind in (${sql.join([...SELLABLE_KINDS])}) and l.is_active
      and (lots.expires_on is null or lots.expires_on >= ${businessDateSql})
    group by s.branch_id, s.product_id
  )`;
}

/** Disponible del producto `p` en cada sucursal activa, con su mínimo, punto de pedido y máximo. */
export function branchStockSql(): RawBuilder<BranchStockRow[]> {
  const available = availableSql(sql.ref('p.tenant_id'), sql.ref('p.id'), sql.ref('b.id'));
  return sql<BranchStockRow[]>`coalesce((
    select json_agg(json_build_object(
      'branchId', b.id, 'branchName', b.name, 'available', ${available},
      'minStock', pbs.min_stock::float8, 'reorderPoint', pbs.reorder_point::float8,
      'maxStock', pbs.max_stock::float8) order by b.name)
    from branches b
    left join product_branch_settings pbs on pbs.tenant_id = b.tenant_id
      and pbs.branch_id = b.id and pbs.product_id = p.id and pbs.is_active
    where b.tenant_id = p.tenant_id and b.is_active
  ), '[]')`;
}

/** Filtro del catálogo por stock sobre el producto `p`. */
export function stockFilterSql(filter: 'out' | 'low'): RawBuilder<boolean> {
  const available = availableSql(sql.ref('p.tenant_id'), sql.ref('p.id'), sql.ref('b.id'));
  if (filter === 'out')
    return sql<boolean>`not exists (
      select 1 from branches b
      where b.tenant_id = p.tenant_id and b.is_active and ${available} > 0
    )`;
  return sql<boolean>`exists (
    select 1 from branches b
    join product_branch_settings pbs on pbs.tenant_id = b.tenant_id
      and pbs.branch_id = b.id and pbs.product_id = p.id and pbs.is_active
    where b.tenant_id = p.tenant_id and b.is_active
      and (${available} < pbs.min_stock or ${available} <= pbs.reorder_point)
  )`;
}

export interface BranchStockRow {
  branchId: string;
  branchName: string;
  available: number;
  minStock: number | null;
  reorderPoint: number | null;
  maxStock: number | null;
}
