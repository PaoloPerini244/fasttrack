import {
  fromMilli,
  toMilli,
  type PurchaseOrder,
  type PurchaseOrderData,
  type PurchaseStatus,
  type ReceiptData,
  type ReceiptResult,
} from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { recordMovement, type Actor } from '../inventory/service.js';

// Compras (📦 Reglas de negocio de stock › 10. Compras y recepciones): una orden de compra se
// recibe en una o varias veces; cada recepción mueve el stock con el servicio de inventario y,
// en la misma transacción, anota lo recibido, lo dañado y el estado de la orden.

const notFound = () => new AppError(404, 'not_found', 'No existe la orden de compra');
const label = (n: number | string) => `OC-${String(n).padStart(5, '0')}`;

/** Ubicación de destino: existe, está activa y es de la sucursal del usuario (si está atado). */
export async function destination(db: Db, actor: Actor, locationId: string) {
  const row = await db
    .selectFrom('locations as l')
    .innerJoin('branches as b', 'b.id', 'l.branch_id')
    .select(['l.id', 'l.branch_id as branchId'])
    .where('l.tenant_id', '=', actor.tenantId)
    .where('l.id', '=', locationId)
    .where('l.is_active', '=', true)
    .where('b.is_active', '=', true)
    .executeTakeFirst();
  if (!row || (actor.branchId !== null && row.branchId !== actor.branchId)) {
    throw new AppError(404, 'not_found', 'No existe la ubicación');
  }
  return row;
}

export async function createOrder(db: Db, actor: Actor, data: PurchaseOrderData): Promise<string> {
  const location = await destination(db, actor, data.locationId);
  const supplier = await db
    .selectFrom('suppliers')
    .select('is_active')
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', data.supplierId)
    .executeTakeFirst();
  if (!supplier?.is_active)
    throw new AppError(422, 'validation_error', 'Elegí un proveedor activo');
  const products = await db
    .selectFrom('products')
    .select(['id', 'name', 'unit', 'is_active'])
    .where('tenant_id', '=', actor.tenantId)
    .where(
      'id',
      'in',
      data.lines.map((l) => l.productId),
    )
    .execute();
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const line of data.lines) {
    const product = byId.get(line.productId);
    if (!product?.is_active) {
      throw new AppError(422, 'validation_error', 'Hay un producto que no existe o está inactivo');
    }
    if (product.unit === 'unit' && toMilli(line.quantity) % 1000 !== 0) {
      throw new AppError(422, 'validation_error', `${product.name} se pide por unidades enteras`);
    }
  }
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .insertInto('purchase_orders')
      .values({
        tenant_id: actor.tenantId,
        supplier_id: data.supplierId,
        branch_id: location.branchId,
        location_id: location.id,
        notes: data.notes ?? null,
        created_by: actor.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('purchase_order_lines')
      .values(
        data.lines.map((l) => ({
          tenant_id: actor.tenantId,
          order_id: order.id,
          product_id: l.productId,
          quantity: l.quantity,
          unit_cost: l.unitCost,
        })),
      )
      .execute();
    return order.id;
  });
}

function summaries(db: Db, actor: Actor) {
  return db
    .selectFrom('purchase_orders as o')
    .innerJoin('suppliers as s', 's.id', 'o.supplier_id')
    .innerJoin('locations as l', 'l.id', 'o.location_id')
    .innerJoin('branches as b', 'b.id', 'o.branch_id')
    .select([
      'o.id',
      sql<number>`o.number::int`.as('number'),
      'o.status',
      's.name as supplierName',
      sql<string>`b.name || ' · ' || l.name`.as('locationName'),
      'o.created_at as createdAt',
      sql<number>`(select count(*)::int from purchase_order_lines pl where pl.order_id = o.id)`.as(
        'lineCount',
      ),
      sql<string>`(select coalesce(sum(pl.quantity * pl.unit_cost), 0)::numeric(16,2)::text
        from purchase_order_lines pl where pl.order_id = o.id)`.as('total'),
    ])
    .where('o.tenant_id', '=', actor.tenantId)
    .$if(actor.branchId !== null, (q) => q.where('o.branch_id', '=', actor.branchId ?? ''));
}

export function listOrders(db: Db, actor: Actor, status?: PurchaseStatus) {
  return summaries(db, actor)
    .$if(status !== undefined, (q) => q.where('o.status', '=', status ?? 'open'))
    .orderBy('o.created_at', 'desc')
    .limit(200)
    .execute();
}

export async function orderDetail(db: Db, actor: Actor, id: string): Promise<PurchaseOrder> {
  const order = await summaries(db, actor)
    .select(['o.supplier_id as supplierId', 'o.location_id as locationId', 'o.notes'])
    .where('o.id', '=', id)
    .executeTakeFirst();
  if (!order) throw notFound();
  const lines = await db
    .selectFrom('purchase_order_lines as pl')
    .innerJoin('products as p', 'p.id', 'pl.product_id')
    .select([
      'pl.id',
      'pl.product_id as productId',
      'p.name as productName',
      'p.sku',
      'p.unit',
      'p.tracks_lots as tracksLots',
      'p.tracks_expiry as tracksExpiry',
      sql<string>`pl.quantity::text`.as('quantity'),
      sql<string>`pl.unit_cost::text`.as('unitCost'),
      sql<string>`pl.received_quantity::text`.as('receivedQuantity'),
      sql<string>`pl.damaged_quantity::text`.as('damagedQuantity'),
    ])
    .where('pl.tenant_id', '=', actor.tenantId)
    .where('pl.order_id', '=', id)
    .orderBy('p.name')
    .execute();
  const receipts = await db
    .selectFrom('receipts as r')
    .leftJoin('users as u', 'u.id', 'r.user_id')
    .select([
      'r.id',
      'r.created_at as createdAt',
      'u.name as userName',
      'r.operation_id as operationId',
      'r.notes',
      'r.channel',
    ])
    .where('r.tenant_id', '=', actor.tenantId)
    .where('r.order_id', '=', id)
    .orderBy('r.created_at')
    .execute();
  const receiptLines = receipts.length
    ? await db
        .selectFrom('receipt_lines as rl')
        .innerJoin('products as p', 'p.id', 'rl.product_id')
        .select([
          'rl.receipt_id as receiptId',
          'p.name as productName',
          'rl.order_line_id as orderLineId',
          sql<string>`rl.quantity::text`.as('quantity'),
          sql<string>`rl.damaged::text`.as('damaged'),
          sql<string>`rl.unit_cost::text`.as('unitCost'),
          'rl.lot_code as lotCode',
          'rl.expires_on as expiresOn',
        ])
        .where('rl.tenant_id', '=', actor.tenantId)
        .where(
          'rl.receipt_id',
          'in',
          receipts.map((r) => r.id),
        )
        .orderBy('p.name')
        .execute()
    : [];
  return {
    ...order,
    lines,
    receipts: receipts.map((r) => ({
      ...r,
      lines: receiptLines.filter((l) => l.receiptId === r.id).map(({ receiptId: _, ...l }) => l),
    })),
  };
}

/**
 * Recibe parte o toda una orden. Lo que llegó bien entra al stock como ingreso por compra (con lote,
 * vencimiento y costo); lo dañado queda anotado como diferencia. Un producto escaneado que está en
 * la orden se asigna a su línea; uno que no se pidió queda como sobrante y necesita su costo.
 */
export async function receiveOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  input: ReceiptData,
  /** Recepción cargada desde el mensaje de un proveedor: canal y texto original. */
  source?: { channel: 'mcp'; text: string },
): Promise<ReceiptResult> {
  const order = await db
    .selectFrom('purchase_orders')
    .select([
      'id',
      sql<number>`number::int`.as('number'),
      'location_id',
      'branch_id',
      'supplier_id',
      'status',
    ])
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', orderId)
    .executeTakeFirst();
  if (!order || (actor.branchId !== null && order.branch_id !== actor.branchId)) throw notFound();
  const orderLines = await db
    .selectFrom('purchase_order_lines')
    .select(['id', 'product_id', 'unit_cost'])
    .where('tenant_id', '=', actor.tenantId)
    .where('order_id', '=', orderId)
    .execute();
  const lineById = new Map(orderLines.map((l) => [l.id, l]));
  const lineByProduct = new Map(orderLines.map((l) => [l.product_id, l]));

  const lines = input.lines.map((line) => {
    const orderLine = line.orderLineId
      ? lineById.get(line.orderLineId)
      : lineByProduct.get(line.productId);
    if (line.orderLineId && orderLine?.product_id !== line.productId) {
      throw new AppError(422, 'validation_error', 'Una línea no es de esta orden');
    }
    const unitCost = line.unitCost ?? (orderLine ? Number(orderLine.unit_cost) : undefined);
    if (unitCost === undefined) {
      throw new AppError(
        422,
        'validation_error',
        'Un producto que no estaba en la orden necesita su costo',
      );
    }
    return { ...line, orderLineId: orderLine?.id ?? null, unitCost };
  });

  const result = await recordMovement(
    db,
    actor,
    {
      idempotencyKey: input.idempotencyKey,
      type: 'RECEIPT',
      locationId: order.location_id,
      documentRef: label(order.number),
      lines: lines
        .filter((l) => l.quantity > 0)
        .map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          unitCost: l.unitCost,
          ...(l.lotCode !== undefined && { lotCode: l.lotCode }),
          ...(l.expiresOn !== undefined && { expiresOn: l.expiresOn }),
        })),
    },
    {
      within: async (trx, operationId) => {
        // La orden bloqueada: dos recepciones a la vez se esperan y suman bien.
        const locked = await trx
          .selectFrom('purchase_orders')
          .select('status')
          .where('id', '=', orderId)
          .forUpdate()
          .executeTakeFirstOrThrow();
        if (locked.status !== 'open' && locked.status !== 'partial') {
          throw new AppError(409, 'conflict', 'La orden ya no se puede recibir');
        }
        const receipt = await trx
          .insertInto('receipts')
          .values({
            tenant_id: actor.tenantId,
            order_id: orderId,
            operation_id: operationId,
            notes: input.notes ?? null,
            user_id: actor.userId,
            ...(source && { channel: source.channel, source_text: source.text }),
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await trx
          .insertInto('receipt_lines')
          .values(
            lines.map((l) => ({
              tenant_id: actor.tenantId,
              receipt_id: receipt.id,
              order_line_id: l.orderLineId,
              product_id: l.productId,
              quantity: l.quantity,
              damaged: l.damaged,
              unit_cost: l.unitCost,
              lot_code: l.lotCode ?? null,
              expires_on: l.expiresOn ?? null,
            })),
          )
          .execute();
        const totals = new Map<string, { received: number; damaged: number }>();
        for (const l of lines) {
          if (!l.orderLineId) continue;
          const t = totals.get(l.orderLineId) ?? { received: 0, damaged: 0 };
          t.received += toMilli(l.quantity);
          t.damaged += toMilli(l.damaged);
          totals.set(l.orderLineId, t);
        }
        for (const [lineId, t] of totals) {
          await trx
            .updateTable('purchase_order_lines')
            .set((eb) => ({
              received_quantity: eb('received_quantity', '+', fromMilli(t.received)),
              damaged_quantity: eb('damaged_quantity', '+', fromMilli(t.damaged)),
            }))
            .where('id', '=', lineId)
            .execute();
        }
        // Lo que se pagó es el último costo del proveedor (la próxima orden sale con ese).
        for (const l of lines) {
          if (l.quantity <= 0 || l.unitCost <= 0) continue;
          await trx
            .updateTable('supplier_products')
            .set({ last_cost: l.unitCost, updated_at: new Date() })
            .where('tenant_id', '=', actor.tenantId)
            .where('supplier_id', '=', order.supplier_id)
            .where('product_id', '=', l.productId)
            .execute();
        }
        const { pending } = await trx
          .selectFrom('purchase_order_lines')
          .select(
            sql<number>`count(*) filter (where received_quantity < quantity)::int`.as('pending'),
          )
          .where('order_id', '=', orderId)
          .executeTakeFirstOrThrow();
        await trx
          .updateTable('purchase_orders')
          .set({ status: pending === 0 ? 'received' : 'partial', updated_at: new Date() })
          .where('id', '=', orderId)
          .execute();
      },
    },
  );
  const saved = await db
    .selectFrom('receipts as r')
    .innerJoin('purchase_orders as o', 'o.id', 'r.order_id')
    .select(['r.id', 'r.order_id', 'o.status'])
    .where('r.tenant_id', '=', actor.tenantId)
    .where('r.operation_id', '=', result.operationId)
    .executeTakeFirst();
  if (saved?.order_id !== orderId) {
    throw new AppError(409, 'conflict', 'Esa clave de idempotencia ya se usó para otra operación');
  }
  return {
    receiptId: saved.id,
    operationId: result.operationId,
    replayed: result.replayed,
    status: saved.status,
  };
}

/** Cerrar con faltantes (lo pendiente no va a llegar) o anular una orden sin recepciones. */
export async function finishOrder(
  db: Db,
  actor: Actor,
  orderId: string,
  action: 'close' | 'cancel',
): Promise<void> {
  await db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom('purchase_orders')
      .select(['status', 'branch_id'])
      .where('tenant_id', '=', actor.tenantId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst();
    if (!order || (actor.branchId !== null && order.branch_id !== actor.branchId)) {
      throw notFound();
    }
    const allowed: PurchaseStatus[] = action === 'close' ? ['partial'] : ['open'];
    if (!allowed.includes(order.status)) {
      throw new AppError(
        409,
        'conflict',
        action === 'close'
          ? 'Solo se cierra una orden recibida en parte'
          : 'Solo se anula una orden sin recepciones',
      );
    }
    await trx
      .updateTable('purchase_orders')
      .set({ status: action === 'close' ? 'closed' : 'cancelled', updated_at: new Date() })
      .where('id', '=', orderId)
      .execute();
  });
}
