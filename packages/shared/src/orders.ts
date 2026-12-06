import { z } from 'zod';

// Pedidos del bot en el panel (Hito 9): estados, comprobantes y eventos.

export const ORDER_STATUSES = [
  'confirmed',
  'payment_reported',
  'paid',
  'preparing',
  'on_the_way',
  'delivered',
  'cancelled',
  'expired',
] as const;
export type PanelOrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABELS: Record<PanelOrderStatus, string> = {
  confirmed: 'Esperando pago',
  payment_reported: 'Pago informado',
  paid: 'Pagado',
  preparing: 'Preparando',
  on_the_way: 'En camino',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
  expired: 'Vencido',
};

const status = z.enum(ORDER_STATUSES);
const money = z.number();

export const orderSummarySchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status,
  total: money,
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  zone: z.string().nullable(),
  confirmedAt: z.coerce.date().nullable(),
  updatedAt: z.coerce.date(),
  pendingReceipts: z.number().int(),
});
export type OrderSummary = z.infer<typeof orderSummarySchema>;

export const paymentReceiptSchema = z.object({
  id: z.uuid(),
  status: z.enum(['pending', 'approved', 'rejected']),
  contentType: z.string(),
  amount: money.nullable(),
  paidOn: z.string().nullable(),
  destination: z.string().nullable(),
  operationNumber: z.string().nullable(),
  payerName: z.string().nullable(),
  issues: z.array(z.string()),
  rejectReason: z.string().nullable(),
  reviewedAt: z.coerce.date().nullable(),
  createdAt: z.coerce.date(),
  /** URL firmada de 5 minutos (solo para quien gestiona pedidos). */
  url: z.string().nullable(),
});
export type PaymentReceipt = z.infer<typeof paymentReceiptSchema>;

export const orderDetailSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status,
  address: z.string().nullable(),
  subtotal: money.nullable(),
  deliveryFee: money.nullable(),
  total: money,
  reservedUntil: z.coerce.date().nullable(),
  confirmedAt: z.coerce.date().nullable(),
  paidAt: z.coerce.date().nullable(),
  deliveredAt: z.coerce.date().nullable(),
  cancelReason: z.string().nullable(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  zone: z.string().nullable(),
  lines: z.array(
    z.object({
      id: z.uuid(),
      product: z.string(),
      sku: z.string().nullable(),
      quantity: z.number(),
      unitPrice: money.nullable(),
    }),
  ),
  receipts: z.array(paymentReceiptSchema),
  events: z.array(
    z.object({
      id: z.uuid(),
      status: z.string(),
      note: z.string().nullable(),
      userName: z.string().nullable(),
      notifiedAt: z.coerce.date().nullable(),
      createdAt: z.coerce.date(),
    }),
  ),
});
export type OrderDetail = z.infer<typeof orderDetailSchema>;

export const orderReasonSchema = z.object({ reason: z.string().trim().min(3).max(200) });
