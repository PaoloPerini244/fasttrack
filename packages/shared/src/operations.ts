import { z } from 'zod';
import { idempotencyKeySchema } from './stock.ts';

// Operaciones de depósito (📦 Reglas de negocio de stock › 10. Compras y recepciones y 11.
// Inventario físico). Los movimientos que generan pasan por el servicio de inventario.

const quantity = z.coerce
  .number()
  .min(0)
  .max(1e10)
  .refine((n) => Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6, 'Hasta 3 decimales');
const positive = quantity.refine((n) => n > 0, 'Tiene que ser mayor que 0');
const cost = z.coerce.number().min(0).max(1e10);
const notes = z.string().trim().max(500).optional();

// ── Compras ──────────────────────────────────────────────────────────────────

export const PURCHASE_STATUSES = ['open', 'partial', 'received', 'closed', 'cancelled'] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];
export const PURCHASE_STATUS_LABELS: Record<PurchaseStatus, string> = {
  open: 'Abierta',
  partial: 'Recibida en parte',
  received: 'Recibida',
  closed: 'Cerrada con faltantes',
  cancelled: 'Anulada',
};

export const purchaseOrderInputSchema = z
  .object({
    supplierId: z.uuid(),
    locationId: z.uuid(),
    notes,
    lines: z
      .array(z.object({ productId: z.uuid(), quantity: positive, unitCost: cost }))
      .min(1)
      .max(200),
  })
  .refine((v) => new Set(v.lines.map((l) => l.productId)).size === v.lines.length, {
    error: 'Hay un producto repetido',
    path: ['lines'],
  });
export type PurchaseOrderInput = z.input<typeof purchaseOrderInputSchema>;
export type PurchaseOrderData = z.output<typeof purchaseOrderInputSchema>;

export const receiptLineInputSchema = z
  .object({
    /** Sin línea de la orden: un producto que llegó sin pedirse (sobrante). */
    orderLineId: z.uuid().optional(),
    productId: z.uuid(),
    /** Lo que entra al stock. */
    quantity,
    /** Llegó dañado: se anota como diferencia y no entra al stock. */
    damaged: quantity.default(0),
    /** Si falta, el de la orden. */
    unitCost: cost.optional(),
    lotCode: z.string().trim().min(1).max(60).optional(),
    expiresOn: z.iso.date().optional(),
  })
  .refine((l) => l.quantity + l.damaged > 0, {
    error: 'Cargá lo recibido o lo dañado',
    path: ['quantity'],
  });

export const receiptInputSchema = z
  .object({
    idempotencyKey: idempotencyKeySchema,
    notes,
    lines: z.array(receiptLineInputSchema).min(1).max(400),
  })
  .refine((v) => v.lines.some((l) => l.quantity > 0), {
    error: 'No hay nada que entre al stock',
    path: ['lines'],
  });
export type ReceiptInput = z.input<typeof receiptInputSchema>;
export type ReceiptData = z.output<typeof receiptInputSchema>;

export const purchaseQuerySchema = z.object({
  status: z.enum(PURCHASE_STATUSES).optional(),
});

export const purchaseOrderSummarySchema = z.object({
  id: z.uuid(),
  number: z.number(),
  status: z.enum(PURCHASE_STATUSES),
  supplierName: z.string(),
  locationName: z.string(),
  createdAt: z.coerce.date(),
  lineCount: z.number(),
  total: z.string(),
});
export type PurchaseOrderSummary = z.infer<typeof purchaseOrderSummarySchema>;

export const purchaseOrderSchema = purchaseOrderSummarySchema.extend({
  supplierId: z.uuid(),
  locationId: z.uuid(),
  notes: z.string().nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      productId: z.uuid(),
      productName: z.string(),
      sku: z.string(),
      unit: z.enum(['unit', 'kg', 'l']),
      tracksLots: z.boolean(),
      tracksExpiry: z.boolean(),
      quantity: z.string(),
      unitCost: z.string(),
      receivedQuantity: z.string(),
      damagedQuantity: z.string(),
    }),
  ),
  receipts: z.array(
    z.object({
      id: z.uuid(),
      createdAt: z.coerce.date(),
      userName: z.string().nullable(),
      operationId: z.uuid(),
      notes: z.string().nullable(),
      /** Por dónde se cargó: panel, mensaje del proveedor por WhatsApp o Claude por MCP. */
      channel: z.enum(['panel', 'whatsapp', 'mcp']),
      lines: z.array(
        z.object({
          productName: z.string(),
          orderLineId: z.uuid().nullable(),
          quantity: z.string(),
          damaged: z.string(),
          unitCost: z.string(),
          lotCode: z.string().nullable(),
          expiresOn: z.string().nullable(),
        }),
      ),
    }),
  ),
});
export type PurchaseOrder = z.infer<typeof purchaseOrderSchema>;

export const receiptResultSchema = z.object({
  receiptId: z.uuid(),
  operationId: z.uuid(),
  replayed: z.boolean(),
  status: z.enum(PURCHASE_STATUSES),
});
export type ReceiptResult = z.infer<typeof receiptResultSchema>;

// ── Inventario físico ────────────────────────────────────────────────────────

export const COUNT_SCOPES = ['cycle', 'full'] as const;
export const COUNT_SCOPE_LABELS: Record<(typeof COUNT_SCOPES)[number], string> = {
  cycle: 'Cíclico (una categoría)',
  full: 'Total de la ubicación',
};
export const COUNT_STATUSES = ['counting', 'recount', 'review', 'approved', 'cancelled'] as const;
export type CountStatus = (typeof COUNT_STATUSES)[number];
export const COUNT_STATUS_LABELS: Record<CountStatus, string> = {
  counting: 'Contando',
  recount: 'Recuento',
  review: 'Para aprobar',
  approved: 'Aprobado',
  cancelled: 'Anulado',
};

export const countInputSchema = z
  .object({
    locationId: z.uuid(),
    scope: z.enum(COUNT_SCOPES),
    categoryId: z.uuid().optional(),
    notes,
  })
  .refine((v) => v.scope !== 'cycle' || v.categoryId, {
    error: 'Elegí la categoría a contar',
    path: ['categoryId'],
  });
export type CountInput = z.input<typeof countInputSchema>;

export const countEntryInputSchema = z.object({
  productId: z.uuid(),
  quantity,
  /** `add` suma (escaneo repetido); `set` corrige el total contado. */
  mode: z.enum(['add', 'set']).default('add'),
});
export type CountEntryInput = z.input<typeof countEntryInputSchema>;
export type CountEntryData = z.output<typeof countEntryInputSchema>;
export type CountData = z.output<typeof countInputSchema>;

export const approveCountSchema = z.object({ idempotencyKey: idempotencyKeySchema });

export const countSummarySchema = z.object({
  id: z.uuid(),
  number: z.number(),
  status: z.enum(COUNT_STATUSES),
  scope: z.enum(COUNT_SCOPES),
  locationId: z.uuid(),
  locationName: z.string(),
  categoryName: z.string().nullable(),
  createdAt: z.coerce.date(),
  createdBy: z.string().nullable(),
});
export type CountSummary = z.infer<typeof countSummarySchema>;

export const countSchema = countSummarySchema.extend({
  approvedAt: z.coerce.date().nullable(),
  approvedBy: z.string().nullable(),
  operationId: z.uuid().nullable(),
  /** Solo para quien aprueba, después de cerrar el conteo (el conteo es ciego). */
  totalDifferenceValue: z.string().nullable(),
  lines: z.array(
    z.object({
      productId: z.uuid(),
      productName: z.string(),
      sku: z.string(),
      unit: z.enum(['unit', 'kg', 'l']),
      counted: z.string().nullable(),
      recount: z.string().nullable(),
      needsRecount: z.boolean(),
      expected: z.string().nullable(),
      difference: z.string().nullable(),
      differenceValue: z.string().nullable(),
    }),
  ),
});
export type Count = z.infer<typeof countSchema>;

// ── Umbrales ─────────────────────────────────────────────────────────────────

export const stockSettingsSchema = z.object({
  /** Diferencia (en unidades base) desde la que un conteo pide recuento. */
  recountQuantity: z.coerce.number().min(0).max(1e9),
  /** Diferencia valorizada desde la que un conteo pide recuento. */
  recountValue: z.coerce.number().min(0).max(1e12),
  /** Hasta cuánto (valorizado) ajusta o aprueba el encargado; más arriba, solo el dueño. */
  managerAdjustLimit: z.coerce.number().min(0).max(1e12),
});
export type StockSettings = z.infer<typeof stockSettingsSchema>;

/** Una diferencia de conteo pide recuento si pasa el umbral de cantidad o el de valor. */
export function needsRecount(
  differenceMilli: number,
  unitCost: number,
  settings: Pick<StockSettings, 'recountQuantity' | 'recountValue'>,
): boolean {
  const qty = Math.abs(differenceMilli) / 1000;
  return qty > settings.recountQuantity || qty * unitCost > settings.recountValue;
}
