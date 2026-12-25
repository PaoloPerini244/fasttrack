import { z } from 'zod';
import type { Permission } from './auth.ts';

// ── Tipos de movimiento (📦 Reglas de negocio de stock › 2. El libro de movimientos) ─────────

export const MOVEMENT_TYPES = [
  'RECEIPT',
  'CUSTOMER_RETURN',
  'TRANSFER_IN',
  'TRANSFER_OUT',
  'SALE',
  'SUPPLIER_RETURN',
  'WASTE',
  'EXPIRY',
  'ADJUSTMENT',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const MOVEMENT_TYPE_LABELS: Record<MovementType, string> = {
  RECEIPT: 'Ingreso por compra',
  CUSTOMER_RETURN: 'Devolución de cliente',
  TRANSFER_IN: 'Transferencia (entrada)',
  TRANSFER_OUT: 'Transferencia (salida)',
  SALE: 'Venta',
  SUPPLIER_RETURN: 'Devolución a proveedor',
  WASTE: 'Merma',
  EXPIRY: 'Vencimiento',
  ADJUSTMENT: 'Ajuste',
};

/** Los que se cargan a mano desde el panel (las transferencias tienen su propio flujo). */
export const MANUAL_MOVEMENT_TYPES = [
  'RECEIPT',
  'CUSTOMER_RETURN',
  'SALE',
  'SUPPLIER_RETURN',
  'WASTE',
  'EXPIRY',
  'ADJUSTMENT',
] as const satisfies readonly MovementType[];
export type ManualMovementType = (typeof MANUAL_MOVEMENT_TYPES)[number];

export const INBOUND_TYPES: readonly MovementType[] = ['RECEIPT', 'CUSTOMER_RETURN', 'TRANSFER_IN'];

/** Permiso que exige cada tipo (📦 › 13. Permisos y auditoría). */
export const MOVEMENT_PERMISSION: Record<ManualMovementType, Permission> = {
  RECEIPT: 'stock.receive',
  CUSTOMER_RETURN: 'stock.receive',
  SUPPLIER_RETURN: 'stock.receive',
  SALE: 'stock.scan',
  WASTE: 'stock.scan',
  EXPIRY: 'stock.scan',
  ADJUSTMENT: 'stock.adjust',
};

/** Tipos que exigen motivo. */
export const REASON_REQUIRED: readonly MovementType[] = ['WASTE', 'EXPIRY', 'ADJUSTMENT'];

// ── Cantidades exactas ───────────────────────────────────────────────────────
// Las cantidades llegan de la base como string con 3 decimales; para sumar y comparar sin errores
// de coma flotante se pasan a milésimas enteras.

export function toMilli(value: string | number): number {
  return Math.round(Number(value) * 1000);
}

export function fromMilli(milli: number): string {
  return (milli / 1000).toFixed(3);
}

// ── FEFO ─────────────────────────────────────────────────────────────────────

export interface LotStock {
  lotId: string;
  /** YYYY-MM-DD o null (sin vencimiento: sale último). */
  expiresOn: string | null;
  /** Disponible en milésimas. */
  availableMilli: number;
}

export interface LotAllocation {
  lotId: string;
  quantityMilli: number;
}

/**
 * Reparte una salida entre lotes, vence primero, sale primero (📦 › 5. Lotes y vencimientos).
 * Los lotes sin vencimiento van al final; a igual vencimiento, en el orden recibido. Con
 * `excludeExpiredBefore` (la fecha de hoy) se saltean los vencidos: no se vende un lote vencido.
 * Devuelve lo asignado y lo que faltó (0 si alcanzó).
 */
export function allocateFefo(
  lots: readonly LotStock[],
  quantityMilli: number,
  excludeExpiredBefore?: string,
): { allocations: LotAllocation[]; missingMilli: number } {
  const usable = lots
    .map((lot, index) => ({ lot, index }))
    .filter(
      ({ lot }) =>
        lot.availableMilli > 0 &&
        !(excludeExpiredBefore && lot.expiresOn !== null && lot.expiresOn < excludeExpiredBefore),
    )
    .sort((a, b) => {
      if (a.lot.expiresOn !== b.lot.expiresOn) {
        if (a.lot.expiresOn === null) return 1;
        if (b.lot.expiresOn === null) return -1;
        return a.lot.expiresOn < b.lot.expiresOn ? -1 : 1;
      }
      return a.index - b.index;
    });
  const allocations: LotAllocation[] = [];
  let missing = quantityMilli;
  for (const { lot } of usable) {
    if (missing <= 0) break;
    const take = Math.min(lot.availableMilli, missing);
    allocations.push({ lotId: lot.lotId, quantityMilli: take });
    missing -= take;
  }
  return { allocations, missingMilli: missing };
}

/** Costo promedio ponderado móvil después de un ingreso (📦 › 6. Costos y precios). */
export function weightedAverageCost(
  onHand: number,
  avgCost: number,
  quantity: number,
  unitCost: number,
): number {
  if (onHand <= 0) return unitCost;
  return (onHand * avgCost + quantity * unitCost) / (onHand + quantity);
}

// ── Entradas ─────────────────────────────────────────────────────────────────

const quantitySchema = z.coerce
  .number()
  .refine((n) => Number.isFinite(n) && Math.abs(n) < 1e11, 'Cantidad inválida')
  .refine((n) => Math.abs(Math.round(n * 1000) - n * 1000) < 1e-6, 'Hasta 3 decimales');
const positiveQuantity = quantitySchema.refine((n) => n > 0, 'Tiene que ser mayor que 0');
const costSchema = z.coerce.number().min(0).max(1e10);
const dateSchema = z.iso.date();
export const idempotencyKeySchema = z.string().trim().min(8).max(100);
const reasonSchema = z.string().trim().min(3).max(300);

export const movementLineSchema = z.object({
  productId: z.uuid(),
  /** Positiva; en un ajuste, con signo (+ entra, − sale). */
  quantity: quantitySchema.refine((n) => n !== 0, 'No puede ser 0'),
  /** Costo unitario sin IVA: obligatorio en ingresos por compra. */
  unitCost: costSchema.optional(),
  /** Elegir un lote existente (si no, en las salidas se usa FEFO). */
  lotId: z.uuid().optional(),
  /** En los ingresos de productos con lote o vencimiento. */
  lotCode: z.string().trim().min(1).max(60).optional(),
  expiresOn: dateSchema.optional(),
  /**
   * Saldo físico del producto en la ubicación (todos los lotes) que vio quien ajusta. Si al
   * registrarlo ya es otro, no se aplica nada: 409 `stock_changed`.
   */
  expectedOnHand: quantitySchema.optional(),
});
export type MovementLineInput = z.input<typeof movementLineSchema>;

export const movementInputSchema = z
  .object({
    idempotencyKey: idempotencyKeySchema,
    type: z.enum(MANUAL_MOVEMENT_TYPES),
    locationId: z.uuid(),
    reason: reasonSchema.optional(),
    documentRef: z.string().trim().max(100).optional(),
    lines: z.array(movementLineSchema).min(1).max(200),
  })
  .refine((v) => !REASON_REQUIRED.includes(v.type) || v.reason, {
    error: 'El motivo es obligatorio en mermas, vencimientos y ajustes',
    path: ['reason'],
  })
  .refine((v) => v.type === 'ADJUSTMENT' || v.lines.every((l) => l.quantity > 0), {
    error: 'La cantidad va en positivo; el tipo dice si entra o sale',
    path: ['lines'],
  })
  .refine((v) => v.type !== 'RECEIPT' || v.lines.every((l) => l.unitCost !== undefined), {
    error: 'El costo unitario es obligatorio en un ingreso por compra',
    path: ['lines'],
  });
export type MovementInput = z.input<typeof movementInputSchema>;

export const transferInputSchema = z
  .object({
    idempotencyKey: idempotencyKeySchema,
    fromLocationId: z.uuid(),
    toLocationId: z.uuid(),
    lines: z
      .array(
        z.object({ productId: z.uuid(), quantity: positiveQuantity, lotId: z.uuid().optional() }),
      )
      .min(1)
      .max(200),
  })
  .refine((v) => v.fromLocationId !== v.toLocationId, {
    error: 'El origen y el destino tienen que ser distintos',
    path: ['toLocationId'],
  });
export type TransferInput = z.input<typeof transferInputSchema>;

export const transferReceiveSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  /** Lo recibido por línea; si falta una línea, se recibió completa. */
  lines: z
    .array(z.object({ lineId: z.uuid(), receivedQuantity: z.coerce.number().min(0) }))
    .max(200)
    .default([]),
});
export type TransferReceiveInput = z.input<typeof transferReceiveSchema>;

export const reverseInputSchema = z.object({
  idempotencyKey: idempotencyKeySchema,
  reason: reasonSchema,
});
export type ReverseInput = z.input<typeof reverseInputSchema>;

export const productBranchSettingsInputSchema = z
  .object({
    minStock: positiveQuantity.or(z.literal(0)).nullable().default(null),
    reorderPoint: positiveQuantity.or(z.literal(0)).nullable().default(null),
    maxStock: positiveQuantity.nullable().default(null),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.maxStock === null || v.maxStock >= (v.reorderPoint ?? v.minStock ?? 0), {
    error: 'El máximo no puede ser menor que el punto de pedido',
    path: ['maxStock'],
  });
export type ProductBranchSettingsInput = z.input<typeof productBranchSettingsInputSchema>;

export const balanceQuerySchema = z.object({
  branchId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  q: z.string().trim().max(100).optional(),
  onlyWithStock: z.stringbool().default(false),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type BalanceQuery = Partial<z.output<typeof balanceQuerySchema>>;

export const kardexQuerySchema = z.object({
  branchId: z.uuid().optional(),
  locationId: z.uuid().optional(),
  from: dateSchema.optional(),
  to: dateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
export type KardexQuery = Partial<z.output<typeof kardexQuerySchema>>;

// ── Salidas ──────────────────────────────────────────────────────────────────

export const stockBalanceSchema = z.object({
  productId: z.uuid(),
  sku: z.string(),
  productName: z.string(),
  unit: z.enum(['unit', 'kg', 'l']),
  branchId: z.uuid(),
  branchName: z.string(),
  locationId: z.uuid(),
  locationName: z.string(),
  onHand: z.string(),
  reserved: z.string(),
  available: z.string(),
  /** Disponible para vender en toda la sucursal (ubicaciones vendibles, sin lotes vencidos). */
  branchAvailable: z.string(),
  tracksLots: z.boolean(),
  tracksExpiry: z.boolean(),
  avgCost: z.string(),
  value: z.string(),
  lots: z.array(
    z.object({
      lotId: z.uuid(),
      code: z.string(),
      expiresOn: z.string().nullable(),
      onHand: z.string(),
    }),
  ),
  minStock: z.string().nullable(),
  needsReview: z.boolean(),
});
export type StockBalance = z.infer<typeof stockBalanceSchema>;
export const balancePageSchema = z.object({
  items: z.array(stockBalanceSchema),
  total: z.number(),
});
export type BalancePage = z.infer<typeof balancePageSchema>;

export const kardexEntrySchema = z.object({
  id: z.uuid(),
  operationId: z.uuid(),
  createdAt: z.coerce.date(),
  type: z.enum(MOVEMENT_TYPES),
  locationId: z.uuid(),
  locationName: z.string(),
  lotCode: z.string().nullable(),
  quantity: z.string(),
  unitCost: z.string(),
  /** Saldo acumulado del producto en el alcance pedido (sucursal o ubicación). */
  balance: z.string(),
  reason: z.string().nullable(),
  documentRef: z.string().nullable(),
  userName: z.string().nullable(),
  needsReview: z.boolean(),
  reversesMovementId: z.uuid().nullable(),
  reversedBy: z.uuid().nullable(),
});
export type KardexEntry = z.infer<typeof kardexEntrySchema>;

export const operationResultSchema = z.object({
  operationId: z.uuid(),
  /** true si la clave ya se había usado y se devolvió lo hecho entonces. */
  replayed: z.boolean(),
  transferId: z.uuid().nullable(),
  movements: z.array(
    z.object({
      id: z.uuid(),
      productId: z.uuid(),
      locationId: z.uuid(),
      lotId: z.uuid().nullable(),
      type: z.enum(MOVEMENT_TYPES),
      quantity: z.string(),
      unitCost: z.string(),
      balanceAfter: z.string(),
      avgCostAfter: z.string(),
      needsReview: z.boolean(),
    }),
  ),
});
export type OperationResult = z.infer<typeof operationResultSchema>;

export const transferSchema = z.object({
  id: z.uuid(),
  status: z.enum(['in_transit', 'received', 'cancelled']),
  fromLocationId: z.uuid(),
  fromName: z.string(),
  toLocationId: z.uuid(),
  toName: z.string(),
  createdAt: z.coerce.date(),
  receivedAt: z.coerce.date().nullable(),
  sendOperationId: z.uuid(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      productId: z.uuid(),
      productName: z.string(),
      lotCode: z.string().nullable(),
      quantity: z.string(),
      receivedQuantity: z.string().nullable(),
    }),
  ),
});
export type Transfer = z.infer<typeof transferSchema>;

export const productBranchSettingsSchema = z.object({
  productId: z.uuid(),
  branchId: z.uuid(),
  minStock: z.string().nullable(),
  reorderPoint: z.string().nullable(),
  maxStock: z.string().nullable(),
  isActive: z.boolean(),
});
export type ProductBranchSettings = z.infer<typeof productBranchSettingsSchema>;

/** Ya validados (salida de los esquemas): lo que recibe el servicio de inventario. */
export type MovementData = z.output<typeof movementInputSchema>;
export type TransferData = z.output<typeof transferInputSchema>;
export type TransferReceiveData = z.output<typeof transferReceiveSchema>;
export type ReverseData = z.output<typeof reverseInputSchema>;
