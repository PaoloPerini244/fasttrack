import { z } from 'zod';

// WhatsApp Cloud API (Meta): firma del webhook, forma del payload y reglas del canal. Sin
// dependencias de Node: la firma usa Web Crypto para que el Worker de Cloudflare reuse lo mismo.

export const WHATSAPP_WEBHOOK_PATH = '/webhooks/whatsapp';
export const WHATSAPP_SIGNATURE_HEADER = 'x-hub-signature-256';
/** Ventana de atención: 24 h desde el último mensaje del cliente para mandar mensajes libres. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compara sin cortar en la primera diferencia (no filtra cuántos caracteres coinciden). */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * `X-Hub-Signature-256: sha256=<hex>` es el HMAC-SHA256 del **cuerpo crudo** con el secreto de la
 * app. Se verifica sobre los bytes tal como llegaron: re-serializar el JSON cambia la firma.
 */
export async function verifyWebhookSignature(
  rawBody: Uint8Array<ArrayBuffer> | string,
  header: string | null | undefined,
  appSecret: string,
): Promise<boolean> {
  if (!header?.startsWith('sha256=') || appSecret === '') return false;
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(appSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const body = typeof rawBody === 'string' ? encoder.encode(rawBody) : rawBody;
  const expected = toHex(await crypto.subtle.sign('HMAC', key, body));
  return constantTimeEqual(header.slice('sha256='.length).toLowerCase(), expected);
}

/** Firma para los tests y para simular a Meta en local. */
export async function signWebhookBody(rawBody: string, appSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(appSecret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return `sha256=${toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(rawBody)))}`;
}

/** Verificación GET: Meta manda `hub.mode`, `hub.verify_token` y `hub.challenge`. */
export function verifySubscription(
  query: Record<string, unknown>,
  verifyToken: string,
): string | null {
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string') {
    return null;
  }
  return verifyToken !== '' && constantTimeEqual(token, verifyToken) ? challenge : null;
}

// ── Payload: solo lo que se usa; el resto queda en el evento crudo ──

const inboundMessageSchema = z.looseObject({
  id: z.string().min(1),
  from: z.string().optional(),
  from_user_id: z.string().optional(),
  timestamp: z.string(),
  type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  interactive: z
    .looseObject({
      type: z.string(),
      button_reply: z.object({ id: z.string(), title: z.string() }).optional(),
      list_reply: z.object({ id: z.string(), title: z.string() }).optional(),
    })
    .optional(),
  button: z.object({ text: z.string(), payload: z.string().optional() }).optional(),
  image: z
    .looseObject({ id: z.string().min(1), mime_type: z.string(), caption: z.string().optional() })
    .optional()
    .catch(undefined),
  document: z
    .looseObject({
      id: z.string().min(1),
      mime_type: z.string(),
      caption: z.string().optional(),
      filename: z.string().optional(),
    })
    .optional()
    .catch(undefined),
});

const statusSchema = z.looseObject({
  id: z.string().min(1),
  status: z.string(),
  timestamp: z.string(),
  recipient_id: z.string().optional(),
  recipient_user_id: z.string().optional(),
  errors: z.array(z.looseObject({ code: z.number().optional() })).optional(),
});

const contactSchema = z.looseObject({
  wa_id: z.string().optional(),
  user_id: z.string().optional(),
  profile: z.object({ name: z.string().optional() }).optional(),
});

export const webhookPayloadSchema = z.looseObject({
  object: z.string(),
  entry: z.array(
    z.looseObject({
      changes: z.array(
        z.looseObject({
          field: z.string(),
          value: z.looseObject({
            metadata: z.object({ phone_number_id: z.string() }).optional(),
            contacts: z.array(contactSchema).optional(),
            messages: z.array(inboundMessageSchema).optional(),
            statuses: z.array(statusSchema).optional(),
          }),
        }),
      ),
    }),
  ),
});

export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;

export type InboundKind = 'text' | 'button_reply' | 'image' | 'document' | 'other';

export interface InboundMessage {
  phoneNumberId: string;
  wamid: string;
  /** Teléfono (`wa_id`); puede faltar si el cliente usa nombre de usuario. */
  waId: string | null;
  /** BSUID (`user_id`): identificador del cliente para este negocio. */
  bsuid: string | null;
  name: string | null;
  sentAt: Date;
  kind: InboundKind;
  /** Texto, o el título del botón elegido. */
  body: string | null;
  /** id del botón o de la fila elegida. */
  choice: string | null;
  type: string;
  /** Imagen o documento (un comprobante): id del medio en Meta y su tipo. */
  media: InboundMedia | null;
}

export interface InboundMedia {
  id: string;
  mimeType: string;
}

export type OutboundStatus = 'pending' | 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';

export interface StatusUpdate {
  phoneNumberId: string;
  wamid: string;
  status: OutboundStatus;
  at: Date;
  errorCode: number | null;
}

const unixToDate = (ts: string) => new Date(Number(ts) * 1000);

function inboundContent(
  message: z.infer<typeof inboundMessageSchema>,
): Pick<InboundMessage, 'kind' | 'body' | 'choice' | 'media'> {
  if (message.type === 'text' && message.text) {
    return { kind: 'text', body: message.text.body, choice: null, media: null };
  }
  const file =
    message.type === 'image'
      ? message.image
      : message.type === 'document'
        ? message.document
        : null;
  if (file) {
    return {
      kind: message.type as 'image' | 'document',
      body: file.caption ?? null,
      choice: null,
      media: { id: file.id, mimeType: file.mime_type },
    };
  }
  const reply = message.interactive?.button_reply ?? message.interactive?.list_reply;
  if (reply) return { kind: 'button_reply', body: reply.title, choice: reply.id, media: null };
  if (message.button) {
    return {
      kind: 'button_reply',
      body: message.button.text,
      choice: message.button.payload ?? null,
      media: null,
    };
  }
  return { kind: 'other', body: null, choice: null, media: null };
}

/** Separa los mensajes entrantes y los estados de los salientes de un webhook. */
export function extractWebhook(payload: WebhookPayload): {
  messages: InboundMessage[];
  statuses: StatusUpdate[];
} {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  for (const entry of payload.entry) {
    for (const change of entry.changes) {
      const { value } = change;
      const phoneNumberId = value.metadata?.phone_number_id;
      if (change.field !== 'messages' || !phoneNumberId) continue;
      for (const message of value.messages ?? []) {
        const contact =
          value.contacts?.find(
            (c) =>
              (message.from && c.wa_id === message.from) ||
              (message.from_user_id && c.user_id === message.from_user_id),
          ) ?? (value.contacts?.length === 1 ? value.contacts[0] : undefined);
        const waId = message.from ?? contact?.wa_id ?? null;
        const bsuid = message.from_user_id ?? contact?.user_id ?? null;
        if (!waId && !bsuid) continue;
        messages.push({
          phoneNumberId,
          wamid: message.id,
          waId,
          bsuid,
          name: contact?.profile?.name ?? null,
          sentAt: unixToDate(message.timestamp),
          type: message.type,
          ...inboundContent(message),
        });
      }
      for (const status of value.statuses ?? []) {
        const mapped = status.status === 'played' ? 'read' : status.status;
        if (!isOutboundStatus(mapped)) continue;
        statuses.push({
          phoneNumberId,
          wamid: status.id,
          status: mapped,
          at: unixToDate(status.timestamp),
          errorCode: status.errors?.[0]?.code ?? null,
        });
      }
    }
  }
  return { messages, statuses };
}

const STATUS_RANK: Record<OutboundStatus, number> = {
  pending: 0,
  accepted: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 2,
};

function isOutboundStatus(value: string): value is OutboundStatus {
  return value in STATUS_RANK;
}

/**
 * Los estados llegan desordenados y repetidos: solo se avanza (un `sent` tardío no pisa un `read`).
 * `failed` vale mientras el mensaje no llegó; después de `delivered` se ignora.
 */
export function nextOutboundStatus(
  current: OutboundStatus,
  incoming: OutboundStatus,
): OutboundStatus {
  if (incoming === 'failed')
    return STATUS_RANK[current] < STATUS_RANK.delivered ? 'failed' : current;
  if (current === 'failed')
    return incoming === 'delivered' || incoming === 'read' ? incoming : current;
  return STATUS_RANK[incoming] > STATUS_RANK[current] ? incoming : current;
}

/** true si se puede mandar un mensaje libre (sin plantilla). */
export function withinServiceWindow(lastInboundAt: Date | null, now: Date = new Date()): boolean {
  return lastInboundAt !== null && now.getTime() - lastInboundAt.getTime() < SERVICE_WINDOW_MS;
}
