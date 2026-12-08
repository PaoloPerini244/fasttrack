import { z } from 'zod';

// Chat público «Probá el bot»: el mismo bot de WhatsApp, desde la web y sin login.

export const DEMO_CHAT_PATH = '/v1/demo/chat';
export const DEMO_CHAT_MAX_CHARS = 500;

export const demoChatRequestSchema = z
  .object({
    /** Id de la pestaña del visitante (lo genera la web con crypto.randomUUID). */
    sessionId: z.uuid(),
    text: z.string().trim().min(1).max(DEMO_CHAT_MAX_CHARS).optional(),
    /** Botón tocado: `confirmar:<pedido>` o `cancelar:<pedido>`. */
    choice: z
      .string()
      .regex(/^(confirmar|cancelar):[0-9a-f-]{36}$/)
      .optional(),
  })
  .refine((b) => (b.text === undefined) !== (b.choice === undefined), {
    error: 'Mandá un texto o un botón',
  });
export type DemoChatRequest = z.infer<typeof demoChatRequestSchema>;

export interface DemoChatReply {
  kind: 'text' | 'buttons';
  body: string;
  buttons?: { id: string; title: string }[];
}

export interface DemoChatResponse {
  reply: DemoChatReply;
  /** Mensajes que le quedan a esta sesión. */
  remaining: number;
}
