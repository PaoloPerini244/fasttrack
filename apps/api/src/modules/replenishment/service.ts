import type {
  ReplenishmentItem,
  ReplenishmentOrder,
  ReplenishmentSettings,
  ReplenishmentSettingsData,
} from '@fasttrack/shared';
import { sql, type Transaction } from 'kysely';
import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import type { Database, ProductUnit } from '../../db/types.js';
import { AppError } from '../../http/errors.js';
import { availableSql } from '../inventory/available.js';
import type { Actor } from '../inventory/service.js';
import { enqueueMail } from '../mail/queue.js';
import { BUSINESS_TZ, tenantIds } from '../reports/jobs.js';
import { groupBySupplier, orderMail, suggestedQuantity, type PlanLine } from './plan.js';
import { isDue, nextSlot, type ReplenishmentSchedule } from './schedule.js';

// Reposición automática (📦 § 9 y ficha R4): el trabajo horario anota lo que queda bajo mínimo o en
// el punto de pedido y, al cumplirse el período que eligió el dueño, arma una orden de compra por
// proveedor y sucursal y un mail por proveedor con todo lo acumulado.

type Conn = Db | Transaction<Database>;

const label = (n: number | string) => `OC-${String(n).padStart(5, '0')}`;

/** Proveedor del pedido: el principal; si el producto tiene un solo proveedor activo, ese. */
const supplierFor = sql<string | null>`coalesce(
  (select sp.supplier_id from supplier_products sp
     join suppliers s on s.id = sp.supplier_id and s.is_active
   where sp.tenant_id = pbs.tenant_id and sp.product_id = pbs.product_id and sp.is_preferred
   limit 1),
  (select (array_agg(sp.supplier_id))[1] from supplier_products sp
     join suppliers s on s.id = sp.supplier_id and s.is_active
   where sp.tenant_id = pbs.tenant_id and sp.product_id = pbs.product_id
   having count(*) = 1))`;

/**
 * Anota (o refresca) lo que hoy está bajo mínimo o en el punto de pedido. Lo ya anotado queda hasta
 * el envío aunque se recupere: al enviar se recalcula la cantidad y, si no hace falta, se descarta.
 */
export async function collectItems(trx: Conn, tenantId: string): Promise<number> {
  const available = availableSql(
    sql.ref('pbs.tenant_id'),
    sql.ref('pbs.product_id'),
    sql.ref('pbs.branch_id'),
  );
  const result = await sql`
    insert into replenishment_items (tenant_id, branch_id, product_id, supplier_id)
    select pbs.tenant_id, pbs.branch_id, pbs.product_id, ${supplierFor}
    from product_branch_settings pbs
    join products p on p.id = pbs.product_id and p.is_active
    join branches b on b.id = pbs.branch_id and b.is_active
    where pbs.tenant_id = ${tenantId} and pbs.is_active
      and (${available} < pbs.min_stock or ${available} <= pbs.reorder_point)
    on conflict (tenant_id, branch_id, product_id)
    do update set last_seen_at = now(), supplier_id = excluded.supplier_id`.execute(trx);
  return Number(result.numAffectedRows ?? 0);
}

interface ItemRow {
  id: string;
  productId: string;
  branchId: string;
  supplierId: string | null;
  firstSeenAt: Date;
  excluded: boolean;
  sku: string;
  productName: string;
  unit: ProductUnit;
  branchName: string;
  supplierName: string | null;
  supplierEmail: string | null;
  supplierActive: boolean | null;
  supplierCode: string | null;
  lastCost: number | null;
  available: number;
  onOrder: number;
  minStock: number | null;
  reorderPoint: number | null;
  maxStock: number | null;
}

async function loadItems(conn: Conn, tenantId: string, branchId: string | null = null) {
  const available = availableSql(
    sql.ref('ri.tenant_id'),
    sql.ref('ri.product_id'),
    sql.ref('ri.branch_id'),
  );
  const { rows } = await sql<ItemRow>`
    select ri.id, ri.product_id as "productId", ri.branch_id as "branchId",
           ri.supplier_id as "supplierId", ri.first_seen_at as "firstSeenAt",
           ri.excluded_at is not null as excluded,
           p.sku, p.name as "productName", p.unit, b.name as "branchName",
           s.name as "supplierName", nullif(trim(s.email), '') as "supplierEmail",
           s.is_active as "supplierActive", sp.supplier_code as "supplierCode",
           sp.last_cost::float8 as "lastCost", ${available} as available,
           coalesce((
             select sum(greatest(l.quantity - l.received_quantity, 0))
             from purchase_orders o join purchase_order_lines l on l.order_id = o.id
             where o.tenant_id = ri.tenant_id and o.branch_id = ri.branch_id
               and l.product_id = ri.product_id and o.status in ('open', 'partial')
           ), 0)::float8 as "onOrder",
           pbs.min_stock::float8 as "minStock", pbs.reorder_point::float8 as "reorderPoint",
           pbs.max_stock::float8 as "maxStock"
    from replenishment_items ri
    join products p on p.id = ri.product_id
    join branches b on b.id = ri.branch_id
    left join suppliers s on s.id = ri.supplier_id
    left join supplier_products sp on sp.tenant_id = ri.tenant_id
      and sp.supplier_id = ri.supplier_id and sp.product_id = ri.product_id
    left join product_branch_settings pbs on pbs.tenant_id = ri.tenant_id
      and pbs.branch_id = ri.branch_id and pbs.product_id = ri.product_id
    where ri.tenant_id = ${tenantId} ${branchId ? sql`and ri.branch_id = ${branchId}` : sql``}
    order by b.name, p.name`.execute(conn);
  return rows;
}

const quantityOf = (r: ItemRow) => suggestedQuantity(r);

export interface RunResult {
  due: boolean;
  orders: number;
  mails: number;
  pending: number;
}

/**
 * Una corrida para un negocio: anota y, si toca (o `force`), envía. Va en una transacción con
 * advisory lock: dos corridas a la vez (cron y endpoint interno) no mandan dos veces.
 */
export async function runTenant(
  db: Db,
  boss: PgBoss,
  tenantId: string,
  { now = new Date(), force = false }: { now?: Date; force?: boolean } = {},
): Promise<RunResult> {
  return db.transaction().execute(async (trx) => {
    await sql`select pg_advisory_xact_lock(hashtext('replenishment'), hashtext(${tenantId}))`.execute(
      trx,
    );
    await collectItems(trx, tenantId);
    const tenant = await trx
      .selectFrom('tenants')
      .select([
        'name',
        'replenishment_enabled as enabled',
        'replenishment_frequency as frequency',
        'replenishment_weekday as weekday',
        'replenishment_monthday as monthday',
        'replenishment_hour as hour',
        'replenishment_last_run_at as lastRunAt',
      ])
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow();
    const items = await loadItems(trx, tenantId);
    if (!force && !isDue(tenant, now, tenant.lastRunAt, BUSINESS_TZ)) {
      return { due: false, orders: 0, mails: 0, pending: items.length };
    }

    const locations = await sql<{ id: string; branchId: string }>`
      select distinct on (branch_id) id, branch_id as "branchId"
      from locations
      where tenant_id = ${tenantId} and is_active
        and kind in ('receiving', 'storage', 'sales_floor')
      order by branch_id, array_position(array['receiving', 'storage', 'sales_floor'], kind), name`.execute(
      trx,
    );
    const locationOf = new Map(locations.rows.map((l) => [l.branchId, l.id]));

    const lines: PlanLine[] = [];
    const done: string[] = [];
    for (const item of items) {
      // Sacado por el dueño: sale de este pedido (si sigue bajo mínimo, se vuelve a anotar).
      if (item.excluded) {
        done.push(item.id);
        continue;
      }
      // Sin proveedor con mail o sin ubicación de destino: queda esperando y el panel lo avisa.
      if (!item.supplierId || !item.supplierEmail || !item.supplierActive) continue;
      if (!locationOf.has(item.branchId)) continue;
      const quantity = quantityOf(item);
      done.push(item.id);
      if (quantity <= 0) continue;
      lines.push({
        itemId: item.id,
        productId: item.productId,
        sku: item.sku,
        productName: item.productName,
        supplierCode: item.supplierCode,
        unit: item.unit,
        unitCost: item.lastCost ?? 0,
        branchId: item.branchId,
        branchName: item.branchName,
        supplierId: item.supplierId,
        supplierName: item.supplierName ?? '',
        supplierEmail: item.supplierEmail,
        quantity,
      });
    }

    let orders = 0;
    const plans = groupBySupplier(lines);
    for (const plan of plans) {
      const numbers = new Map<string, string>();
      const orderIds: string[] = [];
      for (const branch of plan.branches) {
        const order = await trx
          .insertInto('purchase_orders')
          .values({
            tenant_id: tenantId,
            supplier_id: plan.supplierId,
            branch_id: branch.branchId,
            location_id: locationOf.get(branch.branchId) ?? '',
            notes: 'Pedido automático de reposición',
            source: 'auto',
            sent_at: now,
          })
          .returning(['id', 'number'])
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('purchase_order_lines')
          .values(
            branch.lines.map((l) => ({
              tenant_id: tenantId,
              order_id: order.id,
              product_id: l.productId,
              quantity: l.quantity,
              unit_cost: l.unitCost,
            })),
          )
          .execute();
        numbers.set(branch.branchId, label(order.number));
        orderIds.push(order.id);
        orders += 1;
      }
      const mail = orderMail(tenant.name, plan, numbers);
      const deliveryId = await enqueueMail(trx, boss, {
        tenantId,
        kind: 'replenishment',
        to: plan.supplierEmail,
        ...mail,
      });
      await trx
        .updateTable('purchase_orders')
        .set({ mail_delivery_id: deliveryId })
        .where('id', 'in', orderIds)
        .execute();
    }

    if (done.length > 0)
      await trx.deleteFrom('replenishment_items').where('id', 'in', done).execute();
    await trx
      .updateTable('tenants')
      .set({ replenishment_last_run_at: now })
      .where('id', '=', tenantId)
      .execute();
    return { due: true, orders, mails: plans.length, pending: items.length - done.length };
  });
}

/** Corrida de todos los negocios (trabajo horario y endpoint interno). */
export async function runReplenishment(
  db: Db,
  boss: PgBoss,
  logger: Logger,
  options: { force?: boolean } = {},
): Promise<RunResult[]> {
  const results: RunResult[] = [];
  for (const tenantId of await tenantIds(db)) {
    const result = await runTenant(db, boss, tenantId, options);
    logger.info({ tenantId, ...result }, 'Reposición');
    results.push(result);
  }
  return results;
}

export async function getSettings(db: Db, tenantId: string): Promise<ReplenishmentSettings> {
  const t = await db
    .selectFrom('tenants')
    .select([
      'replenishment_enabled as enabled',
      'replenishment_frequency as frequency',
      'replenishment_weekday as weekday',
      'replenishment_monthday as monthday',
      'replenishment_hour as hour',
      'replenishment_last_run_at as lastRunAt',
    ])
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  const schedule: ReplenishmentSchedule = t;
  const now = new Date();
  const nextRunAt = !t.enabled
    ? null
    : isDue(schedule, now, t.lastRunAt, BUSINESS_TZ)
      ? now
      : nextSlot(schedule, now, BUSINESS_TZ);
  return { ...t, nextRunAt };
}

/**
 * Guarda la frecuencia. La corrida se marca como hecha ahora: un cambio no dispara un envío por
 * un momento que ya pasó; el primero sale en el próximo día y hora elegidos.
 */
export async function saveSettings(db: Db, tenantId: string, data: ReplenishmentSettingsData) {
  await db
    .updateTable('tenants')
    .set({
      replenishment_enabled: data.enabled,
      replenishment_frequency: data.frequency,
      replenishment_weekday: data.weekday,
      replenishment_monthday: data.monthday,
      replenishment_hour: data.hour,
      replenishment_last_run_at: new Date(),
    })
    .where('id', '=', tenantId)
    .execute();
  return getSettings(db, tenantId);
}

/** Lo acumulado para el próximo pedido, con la cantidad que saldría hoy. */
export async function listItems(db: Db, actor: Actor): Promise<ReplenishmentItem[]> {
  await collectItems(db, actor.tenantId);
  const rows = await loadItems(db, actor.tenantId, actor.branchId);
  return rows.map((r) => ({
    id: r.id,
    productId: r.productId,
    sku: r.sku,
    productName: r.productName,
    unit: r.unit,
    branchName: r.branchName,
    supplierName: r.supplierName,
    supplierEmail: r.supplierActive ? r.supplierEmail : null,
    available: String(r.available),
    onOrder: String(r.onOrder),
    suggested: String(quantityOf(r)),
    firstSeenAt: r.firstSeenAt,
    excluded: r.excluded,
  }));
}

export async function setExcluded(db: Db, actor: Actor, id: string, excluded: boolean) {
  const result = await db
    .updateTable('replenishment_items')
    .set({ excluded_at: excluded ? new Date() : null, excluded_by: excluded ? actor.userId : null })
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', id)
    .$if(actor.branchId !== null, (q) => q.where('branch_id', '=', actor.branchId ?? ''))
    .executeTakeFirst();
  if (Number(result.numUpdatedRows) === 0) {
    throw new AppError(404, 'not_found', 'No existe ese producto en el pedido');
  }
}

/** Pedidos automáticos enviados: qué, cuándo, a quién y cómo salió el mail. */
export async function listHistory(db: Db, actor: Actor): Promise<ReplenishmentOrder[]> {
  const { rows } = await sql<ReplenishmentOrder>`
    select o.id, o.number::int as number, s.name as "supplierName", b.name as "branchName",
           o.sent_at as "sentAt", o.status, coalesce(m.sent_to, m.to_address) as "to",
           m.status as "mailStatus",
           coalesce((
             select json_agg(json_build_object('productName', p.name,
                      'quantity', l.quantity::float8::text, 'unit', p.unit) order by p.name)
             from purchase_order_lines l join products p on p.id = l.product_id
             where l.order_id = o.id
           ), '[]') as lines
    from purchase_orders o
    join suppliers s on s.id = o.supplier_id
    join branches b on b.id = o.branch_id
    left join mail_deliveries m on m.id = o.mail_delivery_id
    where o.tenant_id = ${actor.tenantId} and o.source = 'auto'
      ${actor.branchId ? sql`and o.branch_id = ${actor.branchId}` : sql``}
    order by o.sent_at desc, o.number desc
    limit 50`.execute(db);
  return rows;
}
