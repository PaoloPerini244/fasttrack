// Cliente mínimo de la Graph API de WhatsApp (envío, leído y «escribiendo…»). `fetch` se inyecta
// para los tests; el token nunca se loguea.

export interface WhatsAppConfig {
  phoneNumberId: string;
  accessToken: string;
  graphVersion: string;
}

/** Destinatario: teléfono (`to`) o, si el cliente solo tiene BSUID, `recipient`. */
export interface Recipient {
  waId: string | null;
  bsuid: string | null;
}

export interface ReplyButton {
  id: string;
  /** Hasta 20 caracteres (límite de Meta). */
  title: string;
}

export type OutboundContent =
  { kind: 'text'; body: string } | { kind: 'buttons'; body: string; buttons: ReplyButton[] };

export interface WhatsAppClient {
  /** Devuelve el wamid del mensaje aceptado. */
  send(to: Recipient, content: OutboundContent, contextWamid?: string): Promise<string>;
  /** Marca el entrante como leído y muestra «escribiendo…» (se apaga al responder o a los 25 s). */
  markReadAndTyping(wamid: string): Promise<void>;
}

export class WhatsAppApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: number | null,
    message: string,
  ) {
    super(message);
    this.name = 'WhatsAppApiError';
  }

  /** 429, 5xx o error de red: conviene reintentar. Lo demás (4xx) no se arregla reintentando. */
  get transient(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

function recipientFields(to: Recipient): Record<string, string> {
  if (to.waId) return { to: `+${to.waId.replace(/^\+/, '')}` };
  if (to.bsuid) return { recipient: to.bsuid };
  throw new Error('El cliente no tiene teléfono ni BSUID');
}

function contentFields(content: OutboundContent): Record<string, unknown> {
  if (content.kind === 'text') return { type: 'text', text: { body: content.body } };
  if (content.buttons.length < 1 || content.buttons.length > 3) {
    throw new Error('Los botones de respuesta van de 1 a 3');
  }
  return {
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: content.body },
      action: {
        buttons: content.buttons.map((b) => ({
          type: 'reply',
          reply: { id: b.id, title: b.title.slice(0, 20) },
        })),
      },
    },
  };
}

export function createWhatsAppClient(
  config: WhatsAppConfig,
  fetchImpl: typeof fetch = fetch,
): WhatsAppClient {
  const url = `https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`;

  async function post(body: Record<string, unknown>): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new WhatsAppApiError(0, null, `Sin respuesta de Meta: ${(error as Error).message}`);
    }
    const json = (await response.json().catch(() => null)) as {
      error?: { code?: number; message?: string };
    } | null;
    if (!response.ok) {
      throw new WhatsAppApiError(
        response.status,
        json?.error?.code ?? null,
        json?.error?.message ?? `Meta respondió ${response.status}`,
      );
    }
    return json;
  }

  return {
    async send(to, content, contextWamid) {
      const json = (await post({
        recipient_type: 'individual',
        ...recipientFields(to),
        ...contentFields(content),
        ...(contextWamid ? { context: { message_id: contextWamid } } : {}),
      })) as { messages?: { id?: string }[] } | null;
      const wamid = json?.messages?.[0]?.id;
      if (!wamid) throw new WhatsAppApiError(502, null, 'Meta no devolvió el id del mensaje');
      return wamid;
    },
    async markReadAndTyping(wamid) {
      await post({ status: 'read', message_id: wamid, typing_indicator: { type: 'text' } });
    },
  };
}
