import { z } from 'zod';

// Chat público «Probá el bot»: el bot desde la web y sin login.

export const DEMO_CHAT_PATH = '/v1/demo/chat';

// Demo con permiso: el chat, el catálogo y la vista del negocio exigen un código de invitación en
// esta cabecera. `POST /v1/demo/access` lo valida sin gastar mensajes.
export const DEMO_ACCESS_PATH = '/v1/demo/access';
export const DEMO_CODE_HEADER = 'X-Demo-Code';

/** Pasa el código a la forma guardada: mayúsculas, sin espacios ni guiones (`FT-AB12-…` = `ftab12…`). */
export function normalizeDemoCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export const demoAccessRequestSchema = z.object({ code: z.string().trim().min(1).max(64) });
export type DemoAccessRequest = z.infer<typeof demoAccessRequestSchema>;

export const demoAccessResponseSchema = z.object({
  /** A quién se le dio el código (para saludar). */
  label: z.string(),
  expiresAt: z.iso.datetime(),
  /** Mensajes al bot que le quedan a la invitación. */
  remaining: z.number().int(),
});
export type DemoAccessResponse = z.infer<typeof demoAccessResponseSchema>;
export const DEMO_CHAT_MAX_CHARS = 500;

export const demoChatRequestSchema = z
  .object({
    /** Id de la pestaña del visitante (lo genera la web con crypto.randomUUID). */
    sessionId: z.uuid(),
    text: z.string().trim().min(1).max(DEMO_CHAT_MAX_CHARS).optional(),
    /** Botón tocado: `confirmar:<pedido>`, `cancelar:<pedido>`, `mantener:<pedido>` o `dia:<pedido>:<fecha>`. */
    choice: z
      .string()
      .regex(
        /^(?:(?:confirmar|cancelar|mantener):[0-9a-f-]{36}|dia:[0-9a-f-]{36}:\d{4}-\d{2}-\d{2})$/,
      )
      .optional(),
    /** Devolver la traza por paso y el uso de la IA (la caja negra `bot:eval --target remote`). */
    trace: z.boolean().optional(),
  })
  .refine((b) => (b.text === undefined) !== (b.choice === undefined), {
    error: 'Mandá un texto o un botón',
  });
export type DemoChatRequest = z.infer<typeof demoChatRequestSchema>;

export const demoChatResponseSchema = z.object({
  reply: z.object({
    kind: z.enum(['text', 'buttons']),
    body: z.string(),
    buttons: z.array(z.object({ id: z.string(), title: z.string() })).optional(),
  }),
  /** Mensajes que le quedan a esta sesión. */
  remaining: z.number().int().min(0),
  /** Solo con `trace: true`: los pasos (ms acumulados desde que empezó la respuesta) y el uso. */
  trace: z
    .array(z.object({ step: z.string(), ms: z.number(), detail: z.string().optional() }))
    .optional(),
  usage: z
    .object({
      model: z.string(),
      rounds: z.number(),
      costUsd: z.number(),
      ms: z.number(),
      inputTokens: z.number(),
      outputTokens: z.number(),
    })
    .optional(),
});
export type DemoChatResponse = z.infer<typeof demoChatResponseSchema>;
export type DemoChatReply = DemoChatResponse['reply'];

// Catálogo público del chat: productos y precios, sin stock (el stock se consulta en el chat).

export const DEMO_CATALOG_PATH = '/v1/demo/catalog';

export const demoCatalogQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  categoryId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(24),
});
export type DemoCatalogQuery = z.input<typeof demoCatalogQuerySchema>;

export const demoCatalogItemSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  brand: z.string().nullable(),
  category: z.string().nullable(),
  unit: z.string(),
  price: z.number(),
});
export type DemoCatalogItem = z.infer<typeof demoCatalogItemSchema>;

export const demoCatalogResponseSchema = z.object({
  items: z.array(demoCatalogItemSchema),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
  categories: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type DemoCatalogResponse = z.infer<typeof demoCatalogResponseSchema>;

// Vista doble de la demo: lo que ve el negocio de la sesión del chat (solo lectura).

export const DEMO_BUSINESS_VIEW_PATH = '/v1/demo/business-view';

export const demoBusinessViewQuerySchema = z.object({ sessionId: z.uuid() });

export const demoBusinessOrderSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  /** `cart` mientras el bot arma el pedido; después, los estados del panel. */
  status: z.string(),
  fulfillment: z.enum(['delivery', 'pickup']),
  scheduledFor: z.string().nullable(),
  reservedUntil: z.coerce.date().nullable(),
  total: z.number().nullable(),
  zone: z.string().nullable(),
  updatedAt: z.coerce.date(),
  lines: z.array(z.object({ productId: z.uuid(), product: z.string(), quantity: z.number() })),
});
export type DemoBusinessOrder = z.infer<typeof demoBusinessOrderSchema>;

export const demoBusinessStockSchema = z.object({
  productId: z.uuid(),
  product: z.string(),
  unit: z.string(),
  onHand: z.number(),
  reserved: z.number(),
  available: z.number(),
});
export type DemoBusinessStock = z.infer<typeof demoBusinessStockSchema>;

export const demoBusinessViewSchema = z.object({
  orders: z.array(demoBusinessOrderSchema),
  stock: z.array(demoBusinessStockSchema),
});
export type DemoBusinessView = z.infer<typeof demoBusinessViewSchema>;
