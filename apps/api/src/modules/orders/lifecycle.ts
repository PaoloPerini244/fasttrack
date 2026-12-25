import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import type { OrderStatus } from '../../db/types.js';
import { AppError } from '../../http/errors.js';
import { recordMovement, type Actor, type Trx } from '../inventory/service.js';
import { releaseReservations } from './service.js';

// Ciclo del pedido desde el panel (💬 › Estados del pedido): marcar pagado (la transferencia la
// confirma una persona), preparar, despachar, entregar (la reserva se convierte en venta:
// movimientos `SALE`) y cancelar. Cada cambio deja un evento en `order_events`.

/** Estados desde los que se puede pasar a cada uno (el panel solo ofrece estos). */
const FROM: Partial<Record<OrderStatus, readonly OrderStatus[]>> = {
  paid: ['payment_reported', 'confirmed'],
  preparing: ['paid'],
  on_the_way: ['paid', 'preparing'],
  delivered: ['paid', 'preparing', 'on_the_way'],
  cancelled: ['confirmed', 'payment_reported', 'paid', 'preparing', 'on_the_way'],
};

const OPEN: OrderStatus[] = ['confirmed', 'payment_reported', 'paid', 'preparing', 'on_the_way'];

export async function recordOrderEvent(
  trx: Trx,
  event: {
    tenantId: string;
    orderId: string;
    status: OrderStatus;
    note?: string | null;
    userId?: string | null;
  },
): Promise<void> {
  await trx
    .insertInto('order_events')
    .values({
      tenant_id: event.tenantId,
      order_id: event.orderId,
      status: event.status,
      note: event.note ?? null,
      user_id: event.userId ?? null,
    })
    .execute();
}

/** Bloquea el pedido y comprueba que la transición sea válida (y la sucursal del usuario). */
export async function lockOrder(
  trx: Trx,
  actor: Actor,
  orderId: string,
  to: OrderStatus,
  from: readonly OrderStatus[] = FROM[to] ?? [],
) {
  const order = await trx
    .selectFrom('orders')
    .select(['id', 'number', 'status', 'branch_id', 'fulfillment', 'scheduled_for'])
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', orderId)
    .where('status', '<>', 'cart')
    .forUpdate()
    .executeTakeFirst();
  if (!order || (actor.branchId !== null && order.branch_id !== actor.branchId)) {
    throw new AppError(404, 'not_found', 'No existe el pedido');
  }
  if (!from.includes(order.status)) {
    throw new AppError(409, 'conflict', `El pedido está ${STATUS_LABEL[order.status]}`);
  }
  return order;
}

export const STATUS_LABEL: Record<OrderStatus, string> = {
  cart: 'en el carrito',
  confirmed: 'confirmado, esperando el pago',
  payment_reported: 'con el pago informado',
  paid: 'pagado',
  preparing: 'en preparación',
  on_the_way: 'en camino',
  delivered: 'entregado',
  cancelled: 'cancelado',
  expired: 'vencido',
};

// ── Lectura ──────────────────────────────────────────────────────────────────

export async function listOrders(db: Db, actor: Actor, filter: { open: boolean }) {
  const rows = await db
    .selectFrom('orders as o')
    .innerJoin('customers as c', 'c.id', 'o.customer_id')
    .leftJoin('delivery_zones as z', 'z.id', 'o.zone_id')
    .select([
      'o.id',
      'o.number',
      'o.status',
      sql<number>`o.total::float8`.as('total'),
      'c.name as customerName',
      'z.name as zone',
      'o.confirmed_at as confirmedAt',
      'o.updated_at as updatedAt',
    ])
    .where('o.tenant_id', '=', actor.tenantId)
    .where('o.status', '<>', 'cart')
    .$if(actor.branchId !== null, (q) => q.where('o.branch_id', '=', actor.branchId as string))
    .$if(filter.open, (q) => q.where('o.status', 'in', OPEN))
    .$if(!filter.open, (q) => q.where('o.status', 'not in', OPEN))
    .orderBy('o.updated_at', 'desc')
    .limit(100)
    .execute();
  return rows;
}

export async function orderDetail(db: Db, actor: Actor, orderId: string, canManage: boolean) {
  const order = await db
    .selectFrom('orders as o')
    .innerJoin('customers as c', 'c.id', 'o.customer_id')
    .leftJoin('delivery_zones as z', 'z.id', 'o.zone_id')
    .select([
      'o.id',
      'o.number',
      'o.status',
      'o.branch_id',
      'o.address',
      sql<number>`o.subtotal::float8`.as('subtotal'),
      sql<number>`o.delivery_fee::float8`.as('deliveryFee'),
      sql<number>`o.total::float8`.as('total'),
      'o.reserved_until as reservedUntil',
      'o.confirmed_at as confirmedAt',
      'o.paid_at as paidAt',
      'o.delivered_at as deliveredAt',
      'o.cancel_reason as cancelReason',
      'c.name as customerName',
      'z.name as zone',
    ])
    .where('o.tenant_id', '=', actor.tenantId)
    .where('o.id', '=', orderId)
    .where('o.status', '<>', 'cart')
    .executeTakeFirst();
  if (!order || (actor.branchId !== null && order.branch_id !== actor.branchId)) {
    throw new AppError(404, 'not_found', 'No existe el pedido');
  }
  const [lines, events] = await Promise.all([
    db
      .selectFrom('order_lines as l')
      .innerJoin('products as p', 'p.id', 'l.product_id')
      .select([
        'l.id',
        'p.name as product',
        'p.sku',
        sql<number>`l.quantity::float8`.as('quantity'),
        sql<number | null>`l.unit_price::float8`.as('unitPrice'),
      ])
      .where('l.order_id', '=', orderId)
      .orderBy('p.name')
      .execute(),
    db
      .selectFrom('order_events as e')
      .leftJoin('users as u', 'u.id', 'e.user_id')
      .select(['e.id', 'e.status', 'e.note', 'u.name as userName', 'e.created_at as createdAt'])
      .where('e.order_id', '=', orderId)
      .orderBy('e.created_at')
      .execute(),
  ]);
  const { address, ...rest } = order;
  return {
    ...rest,
    branch_id: undefined,
    // La dirección solo la ve quien gestiona pedidos (datos personales).
    address: canManage ? address : null,
    lines,
    events,
  };
}

// ── Acciones ─────────────────────────────────────────────────────────────────

/** Marca el pedido como pagado (transferencia confirmada por una persona); la reserva queda hasta la entrega. */
export async function markPaid(db: Db, actor: Actor, orderId: string) {
  await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, actor, orderId, 'paid');
    const now = new Date();
    await trx
      .updateTable('orders')
      .set({ status: 'paid', paid_at: now, reserved_until: null, updated_at: now })
      .where('id', '=', order.id)
      .execute();
    await recordOrderEvent(trx, {
      tenantId: actor.tenantId,
      orderId: order.id,
      status: 'paid',
      userId: actor.userId,
    });
  });
}

/** Preparando o en camino. */
export async function advanceOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  to: 'preparing' | 'on_the_way',
) {
  await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, actor, orderId, to);
    const now = new Date();
    await trx
      .updateTable('orders')
      .set({ status: to, updated_at: now })
      .where('id', '=', order.id)
      .execute();
    await recordOrderEvent(trx, {
      tenantId: actor.tenantId,
      orderId: order.id,
      status: to,
      userId: actor.userId,
    });
  });
}

/**
 * Entregado: por cada ubicación con reserva, un movimiento `SALE` (idempotente por pedido y
 * ubicación) que primero libera esa reserva y después descuenta el stock del mismo lote. Con la
 * última ubicación, el pedido pasa a entregado. Si se corta a mitad, repetir completa lo que falta.
 */
export async function deliverOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  from: readonly OrderStatus[] = FROM.delivered ?? [],
) {
  const order = await db
    .transaction()
    .execute((trx) => lockOrder(trx, actor, orderId, 'delivered', from));
  const reserved = await db
    .selectFrom('stock_reservations as r')
    .innerJoin('stock_balances as b', 'b.id', 'r.balance_id')
    .select([
      'b.location_id',
      'b.lot_id',
      'r.product_id',
      sql<number>`r.quantity::float8`.as('quantity'),
    ])
    .where('r.order_id', '=', order.id)
    .where('r.released_at', 'is', null)
    .orderBy('b.location_id')
    .execute();
  if (reserved.length === 0) {
    throw new AppError(409, 'conflict', 'El pedido no tiene stock reservado para entregar');
  }
  const byLocation = new Map<string, typeof reserved>();
  for (const r of reserved)
    byLocation.set(r.location_id, [...(byLocation.get(r.location_id) ?? []), r]);

  for (const [locationId, lines] of byLocation) {
    await recordMovement(
      db,
      actor,
      {
        idempotencyKey: `pedido-${order.id}-${locationId}`,
        type: 'SALE',
        locationId,
        documentRef: `Pedido #${order.number}`,
        lines: lines.map((l) => ({
          productId: l.product_id,
          quantity: l.quantity,
          ...(l.lot_id ? { lotId: l.lot_id } : {}),
        })),
      },
      {
        allowInactive: true,
        before: async (trx) => {
          await lockOrder(trx, actor, order.id, 'delivered', from);
          await releaseReservations(trx, order.id, 'delivered', new Date(), locationId);
        },
        within: async (trx) => {
          const left = await trx
            .selectFrom('stock_reservations')
            .select('id')
            .where('order_id', '=', order.id)
            .where('released_at', 'is', null)
            .executeTakeFirst();
          if (left) return;
          const now = new Date();
          await trx
            .updateTable('orders')
            .set({ status: 'delivered', delivered_at: now, closed_at: now, updated_at: now })
            .where('id', '=', order.id)
            .execute();
          await recordOrderEvent(trx, {
            tenantId: actor.tenantId,
            orderId: order.id,
            status: 'delivered',
            userId: actor.userId,
          });
        },
      },
    );
  }
}

/** El negocio cancela: libera la reserva; si ya estaba pagado, el reintegro se hace a mano. */
export async function cancelByBusiness(db: Db, actor: Actor, orderId: string, reason: string) {
  await db.transaction().execute(async (trx) => {
    const order = await lockOrder(trx, actor, orderId, 'cancelled');
    const now = new Date();
    await releaseReservations(trx, order.id, 'cancelled', now);
    await trx
      .updateTable('orders')
      .set({ status: 'cancelled', cancel_reason: reason, closed_at: now, updated_at: now })
      .where('id', '=', order.id)
      .execute();
    await recordOrderEvent(trx, {
      tenantId: actor.tenantId,
      orderId: order.id,
      status: 'cancelled',
      note: reason,
      userId: actor.userId,
    });
  });
}
