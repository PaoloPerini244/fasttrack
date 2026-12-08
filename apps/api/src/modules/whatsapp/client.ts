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
  | { kind: 'text'; body: string }
  | { kind: 'buttons'; body: string; buttons: ReplyButton[] }
  /** Plantilla aprobada (fuera de la ventana de 24 h). `body` es el texto que se guarda. */
  | { kind: 'template'; body: string; name: string; language: string; params: string[] };

export interface DownloadedMedia {
  bytes: Buffer;
  contentType: string;
}

export interface WhatsAppClient {
  /** Devuelve el wamid del mensaje aceptado. */
  send(to: Recipient, content: OutboundContent, contextWamid?: string): Promise<string>;
  /** Marca el entrante como leído y muestra «escribiendo…» (se apaga al responder o a los 25 s). */
  markReadAndTyping(wamid: string): Promise<void>;
  /** Descarga un medio del cliente (la URL de Meta dura 5 minutos; el id, 7 días). */
  downloadMedia(mediaId: string, maxBytes: number): Promise<DownloadedMedia>;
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

/**
 * Argentina: el wa_id entrante trae el 9 de celular (549…), pero los destinatarios autorizados se
 * guardan sin él y mandar a 549… da 131030. Se manda a 54 + el resto; Meta lo mapea al wa_id.
 */
export function normalizeWaId(waId: string): string {
  const digits = waId.replace(/^\+/, '');
  return digits.startsWith('549') ? `54${digits.slice(3)}` : digits;
}

function recipientFields(to: Recipient): Record<string, string> {
  if (to.waId) return { to: `+${normalizeWaId(to.waId)}` };
  if (to.bsuid) return { recipient: to.bsuid };
  throw new Error('El cliente no tiene teléfono ni BSUID');
}

function contentFields(content: OutboundContent): Record<string, unknown> {
  if (content.kind === 'text') return { type: 'text', text: { body: content.body } };
  if (content.kind === 'template') {
    return {
      type: 'template',
      template: {
        name: content.name,
        language: { code: content.language },
        components: [
          { type: 'body', parameters: content.params.map((text) => ({ type: 'text', text })) },
        ],
      },
    };
  }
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
  const graph = `https://graph.facebook.com/${config.graphVersion}`;
  const url = `${graph}/${config.phoneNumberId}/messages`;
  const auth = { Authorization: `Bearer ${config.accessToken}` };

  async function call(
    target: string,
    init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
  ): Promise<Response> {
    try {
      return await fetchImpl(target, {
        ...init,
        headers: { ...auth, ...init.headers },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      throw new WhatsAppApiError(0, null, `Sin respuesta de Meta: ${(error as Error).message}`);
    }
  }

  async function post(body: Record<string, unknown>): Promise<unknown> {
    const response = await call(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...body }),
    });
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
    async downloadMedia(mediaId, maxBytes) {
      const meta = await call(`${graph}/${encodeURIComponent(mediaId)}`);
      const info = (await meta.json().catch(() => null)) as {
        url?: string;
        mime_type?: string;
        file_size?: number;
        error?: { code?: number; message?: string };
      } | null;
      if (!meta.ok || !info?.url) {
        throw new WhatsAppApiError(
          meta.status,
          info?.error?.code ?? null,
          info?.error?.message ?? `Meta respondió ${meta.status} al pedir el medio`,
        );
      }
      if (info.file_size && info.file_size > maxBytes) {
        throw new WhatsAppApiError(413, null, `El archivo pesa ${info.file_size} bytes`);
      }
      // La URL es de Meta (lookaside): solo se le manda el token a ese dominio.
      if (!/^https:\/\/([a-z0-9-]+\.)*(facebook|fbsbx|whatsapp)\.(com|net)\//.test(info.url)) {
        throw new WhatsAppApiError(502, null, 'La URL del medio no es de Meta');
      }
      const file = await call(info.url);
      if (!file.ok) throw new WhatsAppApiError(file.status, null, 'No se pudo descargar el medio');
      const bytes = Buffer.from(await file.arrayBuffer());
      if (bytes.length > maxBytes)
        throw new WhatsAppApiError(413, null, 'El archivo es muy grande');
      return { bytes, contentType: info.mime_type ?? file.headers.get('content-type') ?? '' };
    },
  };
}
