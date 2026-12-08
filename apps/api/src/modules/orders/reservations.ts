import { fromMilli, toMilli, type ReservationView } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import type { Actor, Trx } from '../inventory/service.js';
import { cancelByBusiness, deliverOrder, lockOrder, recordOrderEvent } from './lifecycle.js';
import {
  OPEN_RESERVATION_STATUSES,
  OrderError,
  assertReservationDay,
  defaultBranchId,
  paymentHoldUntil,
  reservationDeadline,
  reservationSettings,
  reserveLines,
} from './service.js';

// Página Reservados (🛠️ Reservas › Procesos de negocio): lo guardado para retirar o enviar y lo
// que venció. Retirado (total o parcial) convierte la reserva en venta `SALE`; Extender cambia el
// día; Reactivar vuelve a reservar una vencida; Liberar es la cancelación del negocio.

const maskPhone = (waId: string | null) => (waId ? `••• ${waId.slice(-4)}` : null);

/** De un `OrderError` del servicio a la respuesta HTTP del panel. */
async function panel<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof OrderError) {
      throw new AppError(err.code === 'not_found' ? 404 : 409, 'conflict', err.message);
    }
    throw err;
  }
}

function reservationsQuery(db: Db, actor: Actor) {
  return db
    .selectFrom('orders as o')
    .innerJoin('customers as c', 'c.id', 'o.customer_id')
    .leftJoin('delivery_zones as z', 'z.id', 'o.zone_id')
    .select([
      'o.id',
      'o.number',
      'o.status',
      'o.fulfillment',
      'o.scheduled_for as scheduledFor',
      'o.reserved_until as reservedUntil',
      sql<number>`o.total::float8`.as('total'),
      'c.name as customerName',
      'c.wa_id',
      'z.name as zone',
      'o.confirmed_at as confirmedAt',
      'o.closed_at as closedAt',
      sql<
        {
          productId: string;
          product: string;
          quantity: number;
          deliveredQuantity: number | null;
          unitPrice: number | null;
        }[]
      >`(select coalesce(json_agg(json_build_object(
          'productId', l.product_id, 'product', p.name, 'quantity', l.quantity::float8,
          'deliveredQuantity', l.delivered_quantity::float8, 'unitPrice', l.unit_price::float8
        ) order by p.name), '[]'::json)
        from order_lines l join products p on p.id = l.product_id where l.order_id = o.id)`.as(
        'lines',
      ),
    ])
    .where('o.tenant_id', '=', actor.tenantId)
    .where('o.status', '<>', 'cart')
    .$if(actor.branchId !== null, (q) => q.where('o.branch_id', '=', actor.branchId as string));
}

export async function listReservations(
  db: Db,
  actor: Actor,
  filter: { view: ReservationView; date?: string | undefined },
) {
  let q = reservationsQuery(db, actor);
  if (filter.view === 'pickup') {
    q = q.where('o.fulfillment', '=', 'pickup').where('o.status', '=', 'confirmed');
  } else if (filter.view === 'delivery') {
    q = q
      .where('o.fulfillment', '=', 'delivery')
      .where('o.status', 'in', OPEN_RESERVATION_STATUSES);
  } else {
    q = q.where('o.status', '=', 'expired');
  }
  if (filter.date) q = q.where('o.scheduled_for', '=', filter.date);
  q =
    filter.view === 'expired'
      ? q.orderBy('o.closed_at', 'desc')
      : q.orderBy('o.scheduled_for', 'asc').orderBy('o.reserved_until', 'asc');
  const rows = await q.limit(200).execute();
  return rows.map(({ wa_id, ...r }) => ({ ...r, customerPhone: maskPhone(wa_id) }));
}

export async function reservationById(db: Db, actor: Actor, orderId: string) {
  const row = await reservationsQuery(db, actor).where('o.id', '=', orderId).executeTakeFirst();
  if (!row) throw new AppError(404, 'not_found', 'No existe la reserva');
  const { wa_id, ...r } = row;
  return { ...r, customerPhone: maskPhone(wa_id) };
}

/** Contadores livianos para el polling del panel (insignia del menú y aviso de nuevas). */
export async function reservationsSummary(db: Db, actor: Actor, now = new Date()) {
  const { timeZone } = await reservationSettings(db, actor.tenantId);
  const row = await db
    .selectFrom('orders')
    .select([
      sql<number>`count(*) filter (where fulfillment = 'pickup' and status = 'confirmed')::int`.as(
        'pickup',
      ),
      sql<number>`count(*) filter (where fulfillment = 'delivery'
        and status in ('confirmed', 'payment_reported', 'paid', 'preparing', 'on_the_way'))::int`.as(
        'delivery',
      ),
      sql<number>`count(*) filter (where status = 'expired'
        and (closed_at at time zone ${timeZone})::date = (${now}::timestamptz at time zone ${timeZone})::date)::int`.as(
        'expiredToday',
      ),
      sql<Date | null>`max(confirmed_at)`.as('lastConfirmedAt'),
    ])
    .where('tenant_id', '=', actor.tenantId)
    .where('status', '<>', 'cart')
    .$if(actor.branchId !== null, (q) => q.where('branch_id', '=', actor.branchId as string))
    .executeTakeFirstOrThrow();
  return row;
}

/** Bloquea una reserva de retiro en `from` (por la sucursal del usuario). */
async function lockPickup(trx: Trx, actor: Actor, orderId: string, from: 'confirmed' | 'expired') {
  const order = await lockOrder(trx, actor, orderId, 'confirmed', [from]);
  if (order.fulfillment !== 'pickup') {
    throw new AppError(409, 'conflict', 'Esa reserva es con envío: se gestiona en Pedidos');
  }
  return order;
}

/**
 * Retirado. Sin `lines`, todo lo reservado; con `lines`, lo que se llevó de cada producto (lo que
 * no figura, 0): primero se libera lo que sobra (motivo `partial_pickup`) y se ajusta el total,
 * después lo que queda reservado se vende (`SALE`) ubicación por ubicación. Repetirlo con las
 * mismas cantidades completa lo que falte si se cortó a mitad.
 */
export async function pickupReservation(
  db: Db,
  actor: Actor,
  orderId: string,
  taken?: readonly { productId: string; quantity: number }[],
) {
  await db.transaction().execute(async (trx) => {
    const order = await lockPickup(trx, actor, orderId, 'confirmed');
    if (!taken) return;
    const lines = await trx
      .selectFrom('order_lines as l')
      .innerJoin('products as p', 'p.id', 'l.product_id')
      .select(['l.id', 'l.product_id', 'p.name', 'p.unit', 'l.quantity', 'l.unit_price'])
      .where('l.order_id', '=', order.id)
      .execute();
    const wanted = new Map(taken.map((t) => [t.productId, t.quantity]));
    for (const productId of wanted.keys()) {
      if (!lines.some((l) => l.product_id === productId)) {
        throw new AppError(409, 'conflict', 'Un producto no es de esta reserva');
      }
    }
    if (![...wanted.values()].some((q) => q > 0)) {
      throw new AppError(409, 'conflict', 'No se retiró nada: para devolver todo, usá Liberar');
    }

    const now = new Date();
    const deltas = new Map<string, number>(); // saldo → milésimas a sumar a `reserved`
    let subtotal = 0;
    for (const line of lines) {
      const qty = wanted.get(line.product_id) ?? 0;
      if (qty > Number(line.quantity)) {
        throw new AppError(
          409,
          'conflict',
          `De ${line.name} se reservaron ${Number(line.quantity)}`,
        );
      }
      if (line.unit === 'unit' && !Number.isInteger(qty)) {
        throw new AppError(409, 'conflict', `${line.name} se vende por unidad entera`);
      }
      subtotal += qty * Number(line.unit_price ?? 0);
      await trx
        .updateTable('order_lines')
        .set({ delivered_quantity: qty })
        .where('id', '=', line.id)
        .execute();
      // Se conserva lo que vence antes (FEFO) y se libera el resto.
      const active = await trx
        .selectFrom('stock_reservations as r')
        .innerJoin('stock_balances as b', 'b.id', 'r.balance_id')
        .leftJoin('lots', 'lots.id', 'b.lot_id')
        .select(['r.id', 'r.balance_id', 'r.quantity', 'lots.expires_on'])
        .where('r.order_id', '=', order.id)
        .where('r.product_id', '=', line.product_id)
        .where('r.released_at', 'is', null)
        .orderBy(sql`lots.expires_on nulls last`)
        .orderBy('r.id')
        .execute();
      let keep = toMilli(qty);
      for (const r of active) {
        const reserved = toMilli(r.quantity);
        if (keep >= reserved) {
          keep -= reserved;
          continue;
        }
        await trx
          .updateTable('stock_reservations')
          .set({ released_at: now, release_reason: 'partial_pickup' })
          .where('id', '=', r.id)
          .execute();
        deltas.set(r.balance_id, (deltas.get(r.balance_id) ?? 0) - reserved + keep);
        if (keep > 0) {
          await trx
            .insertInto('stock_reservations')
            .values({
              tenant_id: actor.tenantId,
              order_id: order.id,
              balance_id: r.balance_id,
              product_id: line.product_id,
              quantity: fromMilli(keep),
            })
            .execute();
        }
        keep = 0;
      }
    }
    // Los saldos se tocan en orden de id, como en el resto del inventario.
    for (const [balanceId, delta] of [...deltas].sort(([a], [b]) => a.localeCompare(b))) {
      if (delta === 0) continue;
      await trx
        .updateTable('stock_balances')
        .set({ reserved: sql`reserved + ${fromMilli(delta)}::numeric`, updated_at: now })
        .where('id', '=', balanceId)
        .execute();
    }
    const total = Math.round(subtotal * 100) / 100;
    await trx
      .updateTable('orders')
      .set({ subtotal: total, total, updated_at: now })
      .where('id', '=', order.id)
      .execute();
  });
  await deliverOrder(db, actor, orderId, ['confirmed']);
}

/** Extender: otro día válido; el vencimiento se recalcula (retiro) o se renueva (envío sin pagar). */
export async function extendReservation(
  db: Db,
  actor: Actor,
  orderId: string,
  scheduledFor: string,
  now = new Date(),
) {
  await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, actor, orderId, 'confirmed', ['confirmed']);
    const settings = await reservationSettings(trx, actor.tenantId);
    await panel(() => {
      assertReservationDay(scheduledFor, settings, now);
    });
    const expiring = await trx
      .selectFrom('stock_reservations as r')
      .innerJoin('stock_balances as b', 'b.id', 'r.balance_id')
      .innerJoin('lots', 'lots.id', 'b.lot_id')
      .select('r.id')
      .where('r.order_id', '=', order.id)
      .where('r.released_at', 'is', null)
      .where('lots.expires_on', '<', scheduledFor)
      .executeTakeFirst();
    if (expiring) {
      throw new AppError(
        409,
        'conflict',
        'Un lote reservado vence antes de ese día: liberá la reserva y armá una nueva',
      );
    }
    const reservedUntil =
      order.fulfillment === 'pickup'
        ? reservationDeadline({ fulfillment: 'pickup', scheduledFor }, settings, now)
        : paymentHoldUntil(now, settings);
    await trx
      .updateTable('orders')
      .set({ scheduled_for: scheduledFor, reserved_until: reservedUntil, updated_at: now })
      .where('id', '=', order.id)
      .execute();
    // El aviso al cliente de un cambio de día lo arma el bot (Hito 12): acá queda registrado.
    await recordOrderEvent(trx, {
      tenantId: actor.tenantId,
      orderId: order.id,
      status: 'confirmed',
      note: `Nuevo día: ${scheduledFor}`,
      userId: actor.userId,
      notified: true,
    });
  });
}

/** Reactivar una reserva de retiro vencida: vuelve a reservar (si hay) con los mismos precios. */
export async function reactivateReservation(
  db: Db,
  actor: Actor,
  orderId: string,
  scheduledFor: string,
  now = new Date(),
) {
  await db.transaction().execute(async (trx) => {
    const order = await lockPickup(trx, actor, orderId, 'expired');
    const settings = await reservationSettings(trx, actor.tenantId);
    const branchId = order.branch_id ?? (await defaultBranchId(trx, actor.tenantId));
    const lines = await trx
      .selectFrom('order_lines as l')
      .innerJoin('products as p', 'p.id', 'l.product_id')
      .select([
        'l.product_id as productId',
        'p.name',
        sql<number>`l.quantity::float8`.as('quantity'),
      ])
      .where('l.order_id', '=', order.id)
      .execute();
    await panel(async () => {
      assertReservationDay(scheduledFor, settings, now);
      await reserveLines(trx, actor.tenantId, order.id, branchId, lines, scheduledFor, now);
    });
    await trx
      .updateTable('orders')
      .set({
        status: 'confirmed',
        scheduled_for: scheduledFor,
        reserved_until: reservationDeadline({ fulfillment: 'pickup', scheduledFor }, settings, now),
        closed_at: null,
        updated_at: now,
      })
      .where('id', '=', order.id)
      .execute();
    await recordOrderEvent(trx, {
      tenantId: actor.tenantId,
      orderId: order.id,
      status: 'confirmed',
      note: `Reactivada para ${scheduledFor}`,
      userId: actor.userId,
      notified: true,
    });
  });
}

/** Liberar: el negocio no puede cumplir; el stock vuelve (si era envío pagado, reintegro a mano). */
export const releaseReservation = cancelByBusiness;
