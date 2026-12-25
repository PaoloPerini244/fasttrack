import {
  RECEIPT_ISSUES,
  toMilli,
  type ConfirmDraftData,
  type DeliveryInput,
  type ReceiptIssue,
  type SupplierReceipt,
} from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import type { SupplierReceiptLine, SupplierReceiptStatus } from '../../db/types.js';
import { AppError } from '../../http/errors.js';
import { audit } from '../audit.js';
import type { Actor } from '../inventory/service.js';
import { receiveOrder } from '../purchases/service.js';

// Recepción automática desde el mensaje del proveedor (Hito 8.5). El cliente MCP pasa el mensaje a
// líneas; acá se cruzan con las órdenes abiertas de ESE proveedor. Si todo coincide
// dentro de la tolerancia, se recibe solo; si no, queda un borrador que alguien confirma o
// descarta en el panel. Cada mensaje se procesa una vez (canal + referencia únicos).

export type SupplierChannel = 'mcp';

export interface DeliveryMessage extends DeliveryInput {
  tenantId: string;
  supplierId: string;
  channel: SupplierChannel;
  /** Id del pedido MCP: la misma referencia no se carga dos veces. */
  sourceRef: string;
  text: string;
  /** Quien lo cargó (MCP); null si llegó del número del proveedor. */
  userId: string | null;
  /** Sucursal a la que está atado quien la carga (null = todas): solo alcanza sus órdenes. */
  branchId: string | null;
}

export interface DeliveryResult {
  id: string;
  status: SupplierReceiptStatus;
  orderNumber: number | null;
  lines: SupplierReceiptLine[];
  issues: string[];
  replayed: boolean;
}

const label = (n: number) => `OC-${String(n).padStart(5, '0')}`;
export const norm = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

interface OpenLine {
  id: string;
  productId: string;
  name: string;
  unit: string;
  pending: number;
  unitCost: number;
  keys: string[];
}
interface OpenOrder {
  id: string;
  number: number;
  lines: OpenLine[];
}

/** Órdenes abiertas o recibidas en parte del proveedor, con las claves de cada producto. */
async function openOrders(
  db: Db,
  tenantId: string,
  supplierId: string,
  branchId: string | null,
  orderNumber?: number,
) {
  const rows = await db
    .selectFrom('purchase_orders as o')
    .innerJoin('purchase_order_lines as pl', 'pl.order_id', 'o.id')
    .innerJoin('products as p', 'p.id', 'pl.product_id')
    .select([
      'o.id as orderId',
      sql<number>`o.number::int`.as('number'),
      'pl.id',
      'p.id as productId',
      'p.name',
      'p.sku',
      'p.unit',
      sql<string>`(pl.quantity - pl.received_quantity)::text`.as('pending'),
      sql<string>`pl.unit_cost::text`.as('unitCost'),
      sql<string[]>`array(
        select b.code from product_barcodes b where b.product_id = p.id
        union all select s.term from product_synonyms s where s.product_id = p.id
        union all select sp.supplier_code from supplier_products sp
          where sp.product_id = p.id and sp.supplier_id = o.supplier_id and sp.supplier_code is not null
      )`.as('codes'),
    ])
    .where('o.tenant_id', '=', tenantId)
    .where('o.supplier_id', '=', supplierId)
    .where('o.status', 'in', ['open', 'partial'])
    .$if(branchId !== null, (q) => q.where('o.branch_id', '=', branchId ?? ''))
    .$if(orderNumber !== undefined, (q) => q.where(sql<boolean>`o.number = ${orderNumber ?? 0}`))
    .orderBy('o.created_at')
    .execute();
  const orders = new Map<string, OpenOrder>();
  for (const r of rows) {
    const order = orders.get(r.orderId) ?? { id: r.orderId, number: r.number, lines: [] };
    order.lines.push({
      id: r.id,
      productId: r.productId,
      name: r.name,
      unit: r.unit,
      pending: Number(r.pending),
      unitCost: Number(r.unitCost),
      keys: [r.sku, r.name, ...r.codes].map(norm),
    });
    orders.set(r.orderId, order);
  }
  return [...orders.values()];
}

/** Producto del texto entre las líneas de la orden: clave exacta, o un nombre que lo contiene sin ambigüedad. */
export function findLine(lines: OpenLine[], text: string): OpenLine | undefined {
  const t = norm(text);
  const exact = lines.filter((l) => l.keys.includes(t));
  if (exact.length === 1) return exact[0];
  const partial = lines.filter((l) => l.keys.some((k) => k.includes(t) || t.includes(k)));
  return partial.length === 1 ? partial[0] : undefined;
}

/** Cruza lo entregado con una orden; cada línea sale con sus diferencias. */
export function matchOrder(
  order: OpenOrder,
  delivered: DeliveryInput['lines'],
  tolerance: number,
): SupplierReceiptLine[] {
  const used = new Set<string>();
  return delivered.map((d) => {
    const issues: ReceiptIssue[] = [];
    const line = findLine(order.lines, d.product);
    if (!line) issues.push('not_in_order');
    else {
      if (used.has(line.id)) issues.push('duplicated_product');
      used.add(line.id);
      if (line.unit === 'unit' && toMilli(d.quantity) % 1000 !== 0) issues.push('fractional_units');
      if (toMilli(d.quantity) > toMilli(line.pending)) issues.push('over_pending');
      if (
        d.unitCost !== undefined &&
        Math.abs(d.unitCost - line.unitCost) > line.unitCost * tolerance
      ) {
        issues.push('price_mismatch');
      }
    }
    return {
      text: d.product,
      productId: line?.productId ?? null,
      productName: line?.name ?? null,
      orderLineId: line?.id ?? null,
      quantity: d.quantity,
      unitCost: d.unitCost ?? line?.unitCost ?? null,
      lotCode: d.lotCode ?? null,
      expiresOn: d.expiresOn ?? null,
      issues,
    };
  });
}

/** La orden que mejor explica lo entregado: la primera sin diferencias o la de más líneas que coinciden. */
export function bestOrder(
  orders: OpenOrder[],
  delivered: DeliveryInput['lines'],
  tolerance: number,
) {
  let best: { order: OpenOrder; lines: SupplierReceiptLine[]; score: number } | undefined;
  for (const order of orders) {
    const lines = matchOrder(order, delivered, tolerance);
    const matched = lines.filter((l) => l.issues.length === 0).length;
    if (matched === lines.length) return { order, lines };
    // Desempate: más productos reconocidos en la orden, aunque con diferencias.
    const score = matched * 1000 + lines.filter((l) => l.orderLineId).length;
    if (!best || score > best.score) best = { order, lines, score };
  }
  return best;
}

/** Un producto que no está en la orden: ¿existe en el catálogo? */
async function catalogMatch(db: Db, tenantId: string, text: string) {
  const t = norm(text);
  const rows = await db
    .selectFrom('products as p')
    .select(['p.id', 'p.name'])
    .where('p.tenant_id', '=', tenantId)
    .where('p.is_active', '=', true)
    .where((eb) =>
      eb.or([
        eb(sql`lower(p.sku)`, '=', t),
        eb.exists(
          eb
            .selectFrom('product_barcodes as b')
            .select('b.id')
            .whereRef('b.product_id', '=', 'p.id')
            .where('b.code', '=', text.trim()),
        ),
        eb.exists(
          eb
            .selectFrom('product_synonyms as s')
            .select('s.id')
            .whereRef('s.product_id', '=', 'p.id')
            .where('s.term_norm', '=', t),
        ),
      ]),
    )
    .limit(2)
    .execute();
  return rows.length === 1 ? rows[0] : undefined;
}

async function existing(db: Db, tenantId: string, channel: SupplierChannel, sourceRef: string) {
  return db
    .selectFrom('supplier_receipts as r')
    .leftJoin('purchase_orders as o', 'o.id', 'r.order_id')
    .select([
      'r.id',
      'r.status',
      'r.lines',
      'r.issues',
      sql<number | null>`o.number::int`.as('orderNumber'),
    ])
    .where('r.tenant_id', '=', tenantId)
    .where('r.channel', '=', channel)
    .where('r.source_ref', '=', sourceRef)
    .executeTakeFirst();
}

/**
 * Registra lo que el proveedor dice que entregó. Si coincide con una orden abierta suya, la
 * recepción entra sola (con el texto original y el canal); si no, queda en borrador.
 */
export async function registerDelivery(db: Db, msg: DeliveryMessage): Promise<DeliveryResult> {
  const previous = await existing(db, msg.tenantId, msg.channel, msg.sourceRef);
  if (previous) return { ...previous, replayed: true };

  const tenant = await db
    .selectFrom('tenants')
    .select(sql<string>`receipt_price_tolerance::text`.as('tolerance'))
    .where('id', '=', msg.tenantId)
    .executeTakeFirstOrThrow();
  const orders = await openOrders(db, msg.tenantId, msg.supplierId, msg.branchId, msg.orderNumber);
  const match = bestOrder(orders, msg.lines, Number(tenant.tolerance));
  const lines =
    match?.lines ??
    msg.lines.map((d) => ({
      text: d.product,
      productId: null,
      productName: null,
      orderLineId: null,
      quantity: d.quantity,
      unitCost: d.unitCost ?? null,
      lotCode: d.lotCode ?? null,
      expiresOn: d.expiresOn ?? null,
      issues: [] as string[],
    }));
  // Lo que no está en la orden: si está en el catálogo, se deja elegido para el borrador.
  for (const l of lines.filter((x) => !x.productId)) {
    const product = await catalogMatch(db, msg.tenantId, l.text);
    if (product) {
      l.productId = product.id;
      l.productName = product.name;
    } else if (match) {
      l.issues = ['unknown_product'];
    }
  }
  const issues = [
    ...new Set([...(match ? [] : ['no_open_order']), ...lines.flatMap((l) => l.issues)]),
  ];

  const inserted = await db
    .insertInto('supplier_receipts')
    .values({
      tenant_id: msg.tenantId,
      supplier_id: msg.supplierId,
      channel: msg.channel,
      source_ref: msg.sourceRef,
      source_text: msg.text,
      order_id: match?.order.id ?? null,
      lines: JSON.stringify(lines),
      issues,
      created_by: msg.userId,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'channel', 'source_ref']).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!inserted) {
    // Otro trabajo con el mismo mensaje ganó la carrera.
    const other = await existing(db, msg.tenantId, msg.channel, msg.sourceRef);
    if (!other) throw new Error('supplier_receipts sin fila tras el conflicto');
    return { ...other, replayed: true };
  }

  let status: SupplierReceiptStatus = 'draft';
  let finalIssues = issues;
  if (match && issues.length === 0) {
    const actor: Actor = { tenantId: msg.tenantId, userId: msg.userId, branchId: msg.branchId };
    try {
      const result = await receiveOrder(
        db,
        actor,
        match.order.id,
        {
          // La misma clave que al confirmar el borrador: si esto se corta después de cargar el
          // stock y queda en borrador, confirmarlo no lo suma otra vez.
          idempotencyKey: `draft:${inserted.id}`,
          notes: `Cargada desde el mensaje del proveedor (${msg.channel})`,
          lines: lines.map((l) => ({
            orderLineId: l.orderLineId ?? undefined,
            productId: l.productId ?? '',
            quantity: l.quantity,
            damaged: 0,
            ...(l.unitCost !== null && { unitCost: l.unitCost }),
            ...(l.lotCode !== null && { lotCode: l.lotCode }),
            ...(l.expiresOn !== null && { expiresOn: l.expiresOn }),
          })),
        },
        { channel: msg.channel, text: msg.text },
      );
      await db
        .updateTable('supplier_receipts')
        .set({ status: 'registered', receipt_id: result.receiptId })
        .where('id', '=', inserted.id)
        .execute();
      status = 'registered';
    } catch (error) {
      // Faltan lote o vencimiento, o la orden cambió de estado: queda para revisar.
      if (!(error instanceof AppError)) throw error;
      finalIssues = [error.status === 409 ? 'order_closed' : error.message];
      await db
        .updateTable('supplier_receipts')
        .set({ issues: finalIssues })
        .where('id', '=', inserted.id)
        .execute();
    }
  }
  await audit(db, {
    tenantId: msg.tenantId,
    actorUserId: msg.userId,
    action: status === 'registered' ? 'receipt.auto' : 'receipt.draft',
    entity: 'supplier_receipt',
    entityId: inserted.id,
    data: {
      channel: msg.channel,
      supplierId: msg.supplierId,
      sourceRef: msg.sourceRef,
      issues: finalIssues,
    },
  });
  return {
    id: inserted.id,
    status,
    orderNumber: match?.order.number ?? null,
    lines,
    issues: finalIssues,
    replayed: false,
  };
}

/** Resumen para contestarle al proveedor (o al cliente MCP). */
export function describeResult(r: DeliveryResult): string {
  const order = r.orderNumber ? label(r.orderNumber) : 'sin orden';
  const items = r.lines.map((l) => `- ${l.quantity} × ${l.productName ?? l.text}`).join('\n');
  if (r.status === 'registered' || r.status === 'confirmed') {
    return `Recepción registrada en ${order}:\n${items}`;
  }
  const why = r.issues
    .map((i) => (RECEIPT_ISSUES as Record<string, string | undefined>)[i] ?? i)
    .join('; ');
  return `Quedó como borrador (${order}) para que lo revisen en el local: ${why}.\n${items}`;
}

// ── Panel: borradores pendientes, confirmar y descartar ──

export async function listSupplierReceipts(
  db: Db,
  actor: Actor,
  status?: SupplierReceiptStatus,
): Promise<SupplierReceipt[]> {
  const rows = await db
    .selectFrom('supplier_receipts as r')
    .innerJoin('suppliers as s', 's.id', 'r.supplier_id')
    .leftJoin('purchase_orders as o', 'o.id', 'r.order_id')
    .select([
      'r.id',
      's.name as supplierName',
      'r.channel',
      'r.status',
      'r.order_id as orderId',
      sql<number | null>`o.number::int`.as('orderNumber'),
      'r.source_text as sourceText',
      'r.issues',
      'r.lines',
      'r.receipt_id as receiptId',
      'r.created_at as createdAt',
    ])
    .where('r.tenant_id', '=', actor.tenantId)
    .$if(status !== undefined, (q) => q.where('r.status', '=', status ?? 'draft'))
    .$if(actor.branchId !== null, (q) =>
      q.where((eb) =>
        eb.or([eb('o.branch_id', '=', actor.branchId ?? ''), eb('o.id', 'is', null)]),
      ),
    )
    .orderBy('r.created_at', 'desc')
    .limit(100)
    .execute();
  return rows;
}

async function lockDraft(db: Db, actor: Actor, id: string) {
  const draft = await db
    .selectFrom('supplier_receipts as r')
    .leftJoin('purchase_orders as o', 'o.id', 'r.order_id')
    .select(['r.status', 'r.source_text', 'r.channel'])
    .where('r.tenant_id', '=', actor.tenantId)
    .where('r.id', '=', id)
    // Igual que la lista: quien está atado a una sucursal no ve los de las otras.
    .$if(actor.branchId !== null, (q) =>
      q.where((eb) =>
        eb.or([eb('o.branch_id', '=', actor.branchId ?? ''), eb('o.id', 'is', null)]),
      ),
    )
    .executeTakeFirst();
  if (!draft) throw new AppError(404, 'not_found', 'No existe el borrador');
  return draft;
}

/** Confirma un borrador, tal cual o corregido: la recepción entra con el texto original. */
export async function confirmDraft(
  db: Db,
  actor: Actor,
  id: string,
  data: ConfirmDraftData,
): Promise<{ receiptId: string }> {
  const draft = await lockDraft(db, actor, id);
  if (draft.status !== 'draft') {
    throw new AppError(409, 'conflict', 'El borrador ya se resolvió');
  }
  const result = await receiveOrder(
    db,
    actor,
    data.orderId,
    {
      idempotencyKey: `draft:${id}`,
      notes: 'Borrador del proveedor confirmado',
      lines: data.lines,
    },
    { channel: draft.channel, text: draft.source_text },
  );
  // Solo el primero que confirma cambia el estado; uno que llega tarde ve la misma recepción.
  await db
    .updateTable('supplier_receipts')
    .set({
      status: 'confirmed',
      order_id: data.orderId,
      receipt_id: result.receiptId,
      resolved_by: actor.userId,
      resolved_at: new Date(),
    })
    .where('id', '=', id)
    .where('status', '=', 'draft')
    .execute();
  await audit(db, {
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    action: 'receipt.draft_confirmed',
    entity: 'supplier_receipt',
    entityId: id,
    data: { receiptId: result.receiptId },
  });
  return { receiptId: result.receiptId };
}

export async function discardDraft(db: Db, actor: Actor, id: string): Promise<void> {
  await lockDraft(db, actor, id);
  const updated = await db
    .updateTable('supplier_receipts')
    .set({ status: 'discarded', resolved_by: actor.userId, resolved_at: new Date() })
    .where('tenant_id', '=', actor.tenantId)
    .where('id', '=', id)
    .where('status', '=', 'draft')
    .executeTakeFirst();
  if (updated.numUpdatedRows === 0n) {
    throw new AppError(409, 'conflict', 'El borrador ya se resolvió');
  }
  await audit(db, {
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    action: 'receipt.draft_discarded',
    entity: 'supplier_receipt',
    entityId: id,
  });
}
