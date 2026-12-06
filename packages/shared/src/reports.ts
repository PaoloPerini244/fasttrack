import { z } from 'zod';
import { PRODUCT_UNITS } from './catalog.ts';
import { MOVEMENT_TYPES } from './stock.ts';

// ── Reportes y alertas (📦 Reglas de negocio de stock › 14. Reportes) ────────────────────────

/** Períodos del tablero, en días hacia atrás desde hoy. */
export const REPORT_PERIODS = [7, 30, 90] as const;
/** Días hacia adelante en que un lote cuenta como «próximo a vencer». */
export const EXPIRY_WARNING_DAYS = 30;

export const dashboardQuerySchema = z.object({
  branchId: z.uuid().optional(),
  days: z.coerce
    .number()
    .refine((d) => (REPORT_PERIODS as readonly number[]).includes(d), 'Período no válido')
    .default(30),
});
export type DashboardQuery = Partial<z.output<typeof dashboardQuerySchema>>;

export const ALERT_KINDS = ['below_min', 'expiring', 'expired'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  below_min: 'Bajo mínimo',
  expiring: 'Por vencer',
  expired: 'Vencido',
};

const decimal = z.string();

export const dashboardSchema = z.object({
  days: z.number(),
  valuation: z.object({
    total: decimal,
    byBranch: z.array(z.object({ branchId: z.uuid(), branchName: z.string(), value: decimal })),
    byCategory: z.array(z.object({ category: z.string(), value: decimal })),
    /** Valor de cierre de cada día con foto (trabajo `stock-snapshot`). */
    series: z.array(z.object({ date: z.string(), value: decimal })),
  }),
  belowMin: z.array(
    z.object({
      productId: z.uuid(),
      sku: z.string(),
      productName: z.string(),
      unit: z.enum(PRODUCT_UNITS),
      branchId: z.uuid(),
      branchName: z.string(),
      available: decimal,
      minStock: decimal.nullable(),
      reorderPoint: decimal.nullable(),
      maxStock: decimal.nullable(),
      onOrder: decimal,
      suggested: decimal,
    }),
  ),
  expiring: z.array(
    z.object({
      lotId: z.uuid(),
      code: z.string(),
      expiresOn: z.string(),
      daysLeft: z.number(),
      sku: z.string(),
      productName: z.string(),
      branchName: z.string(),
      onHand: decimal,
      value: decimal,
    }),
  ),
  waste: z.object({
    total: decimal,
    byReason: z.array(
      z.object({
        type: z.enum(MOVEMENT_TYPES),
        reason: z.string(),
        quantity: decimal,
        value: decimal,
      }),
    ),
  }),
  rotation: z.array(
    z.object({
      productId: z.uuid(),
      sku: z.string(),
      productName: z.string(),
      unit: z.enum(PRODUCT_UNITS),
      sold: decimal,
      avgDaily: decimal,
      available: decimal,
      /** Días que alcanza el stock al ritmo de venta del período; null si no se vendió. */
      coverageDays: decimal.nullable(),
    }),
  ),
  alerts: z.object({
    open: z.record(z.enum(ALERT_KINDS), z.number()),
    /** Última vez que corrió el trabajo de alertas (null si nunca). */
    lastRunAt: z.string().nullable(),
  }),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
