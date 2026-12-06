import { EXPIRY_WARNING_DAYS } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';

/** Zona horaria del negocio: define qué es «hoy» y dónde cierra cada día. */
export const BUSINESS_TZ = 'America/Argentina/Buenos_Aires';

/** Fecha de hoy (`YYYY-MM-DD`) en la zona del negocio, según el reloj de la base. */
export async function businessToday(db: Db): Promise<string> {
  const { rows } = await sql<{ today: string }>`
    select (now() at time zone ${BUSINESS_TZ})::date::text as today`.execute(db);
  return rows[0]?.today ?? '';
}

export async function tenantIds(db: Db): Promise<string[]> {
  const rows = await db.selectFrom('tenants').select('id').execute();
  return rows.map((r) => r.id);
}

/**
 * Foto del stock al cierre de `date` (zona del negocio), por ubicación y producto, calculada desde
 * el libro: sirve igual para la foto de hoy que para rehacer un día pasado. El valor de cada lote
 * es su saldo por el costo promedio que dejó su último movimiento de ese día o antes.
 */
export async function takeSnapshot(db: Db, tenantId: string, date: string): Promise<number> {
  return db.transaction().execute(async (trx) => {
    await trx
      .deleteFrom('stock_daily_snapshots')
      .where('tenant_id', '=', tenantId)
      .where('snapshot_date', '=', date)
      .execute();
    const result = await sql`
      insert into stock_daily_snapshots
        (tenant_id, snapshot_date, branch_id, location_id, product_id, on_hand, value)
      select ${tenantId}, ${date}::date, branch_id, location_id, product_id,
             sum(qty), round(sum(qty * cost), 2)
      from (
        select m.branch_id, m.location_id, m.product_id, m.lot_id,
               sum(m.quantity) as qty,
               coalesce((array_agg(m.avg_cost_after order by m.seq desc))[1], 0) as cost
        from stock_movements m
        where m.tenant_id = ${tenantId}
          and m.created_at < ((${date}::date + 1)::timestamp at time zone ${BUSINESS_TZ})
        group by m.branch_id, m.location_id, m.product_id, m.lot_id
      ) lots
      group by branch_id, location_id, product_id
      having sum(qty) <> 0`.execute(trx);
    return Number(result.numAffectedRows ?? 0);
  });
}

export interface AlertsRun {
  open: number;
  resolved: number;
}

/**
 * Recalcula las alertas del negocio: bajo mínimo (disponible de la sucursal menor que su mínimo),
 * lotes por vencer dentro de `EXPIRY_WARNING_DAYS` y vencidos con stock. Una alerta abierta que ya
 * no se cumple se resuelve. Solo la escribe este trabajo, así que va en una transacción por negocio.
 */
export async function refreshAlerts(db: Db, tenantId: string): Promise<AlertsRun> {
  return db.transaction().execute(async (trx) => {
    const today = sql`(now() at time zone ${BUSINESS_TZ})::date`;
    await sql`
      insert into stock_alerts (tenant_id, kind, branch_id, product_id, lot_id, quantity, threshold)
      select pbs.tenant_id, 'below_min', pbs.branch_id, pbs.product_id, null,
             coalesce(bal.available, 0), pbs.min_stock
      from product_branch_settings pbs
      join products p on p.id = pbs.product_id and p.is_active
      left join (
        select branch_id, product_id, sum(on_hand - reserved) as available
        from stock_balances where tenant_id = ${tenantId}
        group by branch_id, product_id
      ) bal on bal.branch_id = pbs.branch_id and bal.product_id = pbs.product_id
      where pbs.tenant_id = ${tenantId} and pbs.is_active and pbs.min_stock is not null
        and coalesce(bal.available, 0) < pbs.min_stock
      on conflict (tenant_id, kind, branch_id, product_id, lot_id) where resolved_at is null
      do update set quantity = excluded.quantity, threshold = excluded.threshold,
                    last_seen_at = now()`.execute(trx);
    await sql`
      insert into stock_alerts (tenant_id, kind, branch_id, product_id, lot_id, quantity, expires_on)
      select s.tenant_id, case when lots.expires_on < ${today} then 'expired' else 'expiring' end,
             s.branch_id, s.product_id, s.lot_id, sum(s.on_hand), lots.expires_on
      from stock_balances s
      join lots on lots.id = s.lot_id
      where s.tenant_id = ${tenantId} and s.on_hand > 0
        and lots.expires_on <= ${today} + ${EXPIRY_WARNING_DAYS}::int
      group by s.tenant_id, s.branch_id, s.product_id, s.lot_id, lots.expires_on
      on conflict (tenant_id, kind, branch_id, product_id, lot_id) where resolved_at is null
      do update set quantity = excluded.quantity, last_seen_at = now()`.execute(trx);
    // `now()` es el inicio de la transacción: lo que no se tocó recién dejó de cumplirse.
    const resolved = await trx
      .updateTable('stock_alerts')
      .set({ resolved_at: sql<Date>`now()` })
      .where('tenant_id', '=', tenantId)
      .where('resolved_at', 'is', null)
      .where('last_seen_at', '<', sql<Date>`now()`)
      .executeTakeFirst();
    await trx
      .updateTable('tenants')
      .set({ alerts_checked_at: sql<Date>`now()` })
      .where('id', '=', tenantId)
      .execute();
    const open = await trx
      .selectFrom('stock_alerts')
      .select((eb) => eb.fn.countAll<string>().as('n'))
      .where('tenant_id', '=', tenantId)
      .where('resolved_at', 'is', null)
      .executeTakeFirstOrThrow();
    return { open: Number(open.n), resolved: Number(resolved.numUpdatedRows) };
  });
}
