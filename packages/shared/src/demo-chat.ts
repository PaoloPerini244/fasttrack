import { z } from 'zod';

// Chat público «Probá el bot»: el bot desde la web y sin login.

export const DEMO_CHAT_PATH = '/v1/demo/chat';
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
