import { z } from 'zod';

// Chat público «Probá el bot»: el mismo bot de WhatsApp, desde la web y sin login.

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
});
export type DemoChatResponse = z.infer<typeof demoChatResponseSchema>;
export type DemoChatReply = DemoChatResponse['reply'];
