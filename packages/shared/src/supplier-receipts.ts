import { z } from 'zod';
import { receiptLineInputSchema } from './operations.ts';

// Recepción automática desde el mensaje del proveedor (Hito 8.5): lo que el proveedor dice que
// entregó, ya pasado a líneas (por Claude, en WhatsApp o por MCP), y el borrador que queda cuando
// algo no coincide con la orden.

/** Una línea tal como la entendió Claude: el producto va por nombre, SKU o código de barras. */
export const deliveredLineSchema = z.object({
  product: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(1_000_000),
  unitCost: z.number().nonnegative().max(1e10).optional(),
  lotCode: z.string().trim().min(1).max(60).optional(),
  expiresOn: z.iso.date().optional(),
});
export type DeliveredLine = z.infer<typeof deliveredLineSchema>;

export const deliveryInputSchema = z.object({
  /** Número de la orden si el proveedor lo nombra (`OC-00012` o `12`). */
  orderNumber: z.number().int().positive().optional(),
  lines: z.array(deliveredLineSchema).min(1).max(200),
});
export type DeliveryInput = z.infer<typeof deliveryInputSchema>;

/** Motivos por los que una línea no se registra sola. */
export const RECEIPT_ISSUES = {
  no_open_order: 'El proveedor no tiene una orden abierta',
  unknown_product: 'No se reconoce el producto',
  not_in_order: 'El producto no está en la orden',
  over_pending: 'La cantidad supera lo pendiente',
  price_mismatch: 'El precio no coincide con la orden',
  fractional_units: 'Se recibe por unidades enteras',
  duplicated_product: 'El producto aparece dos veces',
  order_closed: 'La orden ya no se puede recibir',
} as const;
export type ReceiptIssue = keyof typeof RECEIPT_ISSUES;

export const supplierReceiptSchema = z.object({
  id: z.uuid(),
  supplierName: z.string(),
  channel: z.enum(['whatsapp', 'mcp']),
  status: z.enum(['registered', 'draft', 'confirmed', 'discarded']),
  orderId: z.uuid().nullable(),
  orderNumber: z.number().nullable(),
  sourceText: z.string(),
  issues: z.array(z.string()),
  lines: z.array(
    z.object({
      text: z.string(),
      productId: z.uuid().nullable(),
      productName: z.string().nullable(),
      orderLineId: z.uuid().nullable(),
      quantity: z.number(),
      unitCost: z.number().nullable(),
      lotCode: z.string().nullable(),
      expiresOn: z.string().nullable(),
      issues: z.array(z.string()),
    }),
  ),
  receiptId: z.uuid().nullable(),
  createdAt: z.coerce.date(),
});
export type SupplierReceipt = z.infer<typeof supplierReceiptSchema>;

/** Confirmar un borrador: la orden y las líneas tal como quedan (corregidas o no). */
export const confirmDraftSchema = z.object({
  orderId: z.uuid(),
  lines: z.array(receiptLineInputSchema).min(1).max(200),
});
export type ConfirmDraftData = z.output<typeof confirmDraftSchema>;
