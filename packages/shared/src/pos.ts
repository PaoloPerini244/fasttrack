import { z } from 'zod';

// Integración de caja (🔗 Integración con Fasttrack del proyecto Berry): contrato de
// /v1/integrations/pos y de la pantalla Configuración › Integraciones. Dinero en centavos y
// cantidades en milésimas (enteros), como en Berry.

export const POS_SCOPES = ['catalog.read', 'catalog.write', 'stock.read', 'stock.sales'] as const;
export type PosScope = (typeof POS_SCOPES)[number];

export const POS_SCOPE_LABELS: Record<PosScope, string> = {
  'catalog.read': 'Leer el catálogo y los precios',
  'catalog.write': 'Crear productos desde la caja',
  'stock.read': 'Ver el disponible',
  'stock.sales': 'Informar ventas, devoluciones y anulaciones',
};

/** Ventana de la firma: más vieja o más adelantada que esto, se rechaza (anti-replay). */
export const POS_SIGNATURE_WINDOW_SECONDS = 300;
export const POS_KEY_PREFIX = 'ft_live_';

// ── Pantalla de integraciones (sesión del dueño) ─────────────────────────────

export const posIntegrationInputSchema = z.object({
  name: z.string().trim().min(2).max(80),
  branchId: z.uuid(),
  locationId: z.uuid(),
  priceListId: z.uuid(),
  scopes: z.array(z.enum(POS_SCOPES)).min(1),
});
export type PosIntegrationInput = z.input<typeof posIntegrationInputSchema>;

export const posIntegrationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  branchId: z.uuid(),
  branchName: z.string(),
  locationId: z.uuid(),
  locationName: z.string(),
  priceListId: z.uuid(),
  priceListName: z.string(),
  keyPrefix: z.string(),
  scopes: z.array(z.enum(POS_SCOPES)),
  status: z.enum(['active', 'revoked']),
  lastUsedAt: z.string().nullable(),
  createdAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type PosIntegration = z.infer<typeof posIntegrationSchema>;

/** Lo que se muestra una sola vez (al crear o al rotar). */
export const posCredentialsSchema = z.object({
  integration: posIntegrationSchema,
  apiKey: z.string().optional(),
  signingSecret: z.string().optional(),
});
export type PosCredentials = z.infer<typeof posCredentialsSchema>;

// ── API de la caja ───────────────────────────────────────────────────────────

const milli = z.number().int().positive().max(1e11);
const externalId = z.string().trim().min(1).max(100);

export const posCatalogQuerySchema = z.object({
  since: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(500),
});

export const posStockQuerySchema = z.object({
  productIds: z
    .string()
    .transform((v) => v.split(',').filter(Boolean))
    .pipe(z.array(z.uuid()).min(1).max(100)),
});

export const posProductInputSchema = z.object({
  name: z.string().trim().min(2).max(200),
  barcode: z.string().trim().min(3).max(64),
  unit: z.enum(['unit', 'kg', 'l']).default('unit'),
  isWeighable: z.boolean().default(false),
  priceCents: z.number().int().min(0).max(1e12),
  vatRate: z.number().min(0).max(100).default(21),
});
export type PosProductInput = z.input<typeof posProductInputSchema>;

const saleLine = z.object({ productId: z.uuid(), quantityMilli: milli });

export const posSaleInputSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('sale'),
    saleId: externalId,
    number: z.string().trim().max(50).optional(),
    occurredAt: z.iso.datetime({ offset: true }),
    lines: z.array(saleLine).min(1).max(200),
  }),
  z.object({
    type: z.literal('return'),
    saleId: externalId,
    returnId: externalId,
    occurredAt: z.iso.datetime({ offset: true }),
    lines: z
      .array(
        saleLine.extend({
          /** `restock` vuelve al stock; `waste` vuelve y se da de baja como merma. */
          disposition: z.enum(['restock', 'waste']).default('restock'),
        }),
      )
      .min(1)
      .max(200),
    reason: z.string().trim().min(3).max(300).optional(),
  }),
  z.object({
    type: z.literal('void'),
    saleId: externalId,
    occurredAt: z.iso.datetime({ offset: true }),
    reason: z.string().trim().min(3).max(300).optional(),
  }),
]);
export type PosSaleInput = z.input<typeof posSaleInputSchema>;

export const posProductSchema = z.object({
  id: z.uuid(),
  sku: z.string(),
  name: z.string(),
  unit: z.enum(['unit', 'kg', 'l']),
  isWeighable: z.boolean(),
  plu: z.string().nullable(),
  vatRate: z.number(),
  categoryName: z.string().nullable(),
  active: z.boolean(),
  /** Precio vigente en la lista de la integración (null = sin precio). */
  priceCents: z.number().int().nullable(),
  barcodes: z.array(z.object({ code: z.string(), factor: z.number() })),
  changedAt: z.string(),
});
export type PosProduct = z.infer<typeof posProductSchema>;

export const posCatalogPageSchema = z.object({
  products: z.array(posProductSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

export const posSaleResultSchema = z.object({
  type: z.enum(['sale', 'return', 'void']),
  status: z.enum(['created', 'replayed']),
  operationIds: z.array(z.uuid()),
  needsReview: z.boolean(),
});
export type PosSaleResult = z.infer<typeof posSaleResultSchema>;
