import { z } from 'zod';
import { PRODUCT_UNITS } from './catalog.ts';

// Reposición automática (Hito R4): cada cuánto se pide, lo que se acumula para el próximo pedido
// y el historial de pedidos enviados a proveedores por mail.

export const REPLENISHMENT_FREQUENCIES = ['daily', 'weekly', 'monthly'] as const;
export type ReplenishmentFrequency = (typeof REPLENISHMENT_FREQUENCIES)[number];
export const REPLENISHMENT_FREQUENCY_LABELS: Record<ReplenishmentFrequency, string> = {
  daily: 'Diario',
  weekly: 'Semanal',
  monthly: 'Mensual',
};
/** Horas en que puede salir el pedido (zona del negocio). */
export const REPLENISHMENT_HOURS = { min: 8, max: 21 } as const;
/** Días de la semana ISO: 1 = lunes … 7 = domingo. */
export const WEEKDAY_LABELS = [
  'Lunes',
  'Martes',
  'Miércoles',
  'Jueves',
  'Viernes',
  'Sábado',
  'Domingo',
];

export const replenishmentSettingsInputSchema = z.object({
  enabled: z.boolean(),
  frequency: z.enum(REPLENISHMENT_FREQUENCIES),
  weekday: z.number().int().min(1).max(7),
  monthday: z.number().int().min(1).max(31),
  hour: z.number().int().min(REPLENISHMENT_HOURS.min).max(REPLENISHMENT_HOURS.max),
});
export type ReplenishmentSettingsData = z.infer<typeof replenishmentSettingsInputSchema>;

export const replenishmentSettingsSchema = replenishmentSettingsInputSchema.extend({
  lastRunAt: z.coerce.date().nullable(),
  /** Próximo envío; si ya pasó (Render dormido), sale en la próxima corrida. */
  nextRunAt: z.coerce.date().nullable(),
  /** Negocio de la demo: muestra la tarjeta «Probalo con tu mail». */
  demoMail: z.boolean().default(false),
});
export type ReplenishmentSettings = z.infer<typeof replenishmentSettingsSchema>;

export const replenishmentItemSchema = z.object({
  id: z.uuid(),
  productId: z.uuid(),
  sku: z.string(),
  productName: z.string(),
  unit: z.enum(PRODUCT_UNITS),
  branchName: z.string(),
  supplierName: z.string().nullable(),
  supplierEmail: z.string().nullable(),
  available: z.string(),
  onOrder: z.string(),
  suggested: z.string(),
  firstSeenAt: z.coerce.date(),
  excluded: z.boolean(),
});
export type ReplenishmentItem = z.infer<typeof replenishmentItemSchema>;

export const replenishmentExcludeSchema = z.object({ excluded: z.boolean() });

export const replenishmentOrderSchema = z.object({
  id: z.uuid(),
  number: z.number(),
  supplierName: z.string(),
  branchName: z.string(),
  sentAt: z.coerce.date(),
  status: z.string(),
  to: z.string().nullable(),
  mailStatus: z.string().nullable(),
  lines: z.array(
    z.object({ productName: z.string(), quantity: z.string(), unit: z.enum(PRODUCT_UNITS) }),
  ),
});
export type ReplenishmentOrder = z.infer<typeof replenishmentOrderSchema>;

export const MAIL_STATUS_LABELS: Record<string, string> = {
  queued: 'En cola',
  sent: 'Enviado',
  blocked: 'Frenado',
  failed: 'Falló',
};

// «Probalo con tu mail» (demo, Hito R4b): el visitante anota su mail y recibe el pedido acumulado.
export const demoMailRequestSchema = z.object({ email: z.email().max(200) });
export const demoMailResultSchema = z.object({
  email: z.string(),
  /** Para darse de baja desde la tarjeta (se guarda en el navegador). */
  token: z.string(),
  /** Mails que salieron (uno por proveedor); 0 si no hay nada para pedir. */
  mails: z.number(),
});
export type DemoMailResult = z.infer<typeof demoMailResultSchema>;
export const demoMailUnsubscribeSchema = z.object({ token: z.string().min(10).max(100) });
