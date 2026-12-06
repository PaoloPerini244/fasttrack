import { withinServiceWindow, type InboundMedia } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { WHATSAPP_QUEUE } from '../../db/migrations/0007_whatsapp.js';
import type { TraceStep } from '../../db/types.js';
import { BUSINESS_TZ } from '../reports/jobs.js';
import { WhatsAppApiError, type OutboundContent, type WhatsAppClient } from './client.js';
import { bossDb, type EnqueueInbound } from './ingest.js';

export { WHATSAPP_QUEUE };

/** Topes de la demo (💬 Bot de WhatsApp › Topes de gasto): respuestas por número y en total, por día. */
export interface Caps {
  perCustomer: number;
  total: number;
}

export interface InboundJob {
  messageId: string;
  wamid: string;
}

/** Mensaje entrante ya identificado, tal como lo recibe quien contesta (el bot). */
export interface InboundForReply {
  tenantId: string;
  customerId: string;
  conversationId: string;
  messageId: string;
  kind: string;
  body: string | null;
  choice: string | null;
  /** Imagen o documento (comprobante): id del medio en Meta. */
  media: InboundMedia | null;
}

/** Quien contesta: el canal no sabe si es el bot con Claude o el eco. */
export type Responder = (
  inbound: InboundForReply,
) => Promise<{ reply: OutboundContent; trace: TraceStep[] }>;

export interface ChannelDeps {
  db: Db;
  client: WhatsAppClient;
  logger: Logger;
  caps: Caps;
  /** Sin responder (sin clave de Anthropic), contesta el eco del Hito 7. */
  responder?: Responder;
  now?: () => Date;
}

export const CAP_NOTICE =
  'Por hoy llegamos al límite de respuestas automáticas. Mañana seguimos; si es urgente, llamanos.';
export const WINDOW_CLOSED = 'window_closed';

/** Encola en la misma transacción que guarda el mensaje (clave única = wamid). */
export function bossEnqueue(boss: PgBoss): EnqueueInbound {
  return async (trx, job) => {
    await boss.send(WHATSAPP_QUEUE, job, {
      db: bossDb(trx),
      singletonKey: job.wamid,
      retryLimit: 3,
      retryBackoff: true,
    });
  };
}

/** Respuesta del Hito 7: eco. Queda cuando no hay bot configurado. */
export function echoReply(kind: string, body: string | null): OutboundContent {
  if (kind === 'button_reply') return { kind: 'text', body: `Elegiste: ${body ?? ''}` };
  if (kind !== 'text' || !body)
    return { kind: 'text', body: 'Por ahora solo entiendo mensajes de texto.' };
  if (body.trim().toLowerCase() === 'menu') {
    return {
      kind: 'buttons',
      body: '¿Querés probar los botones?',
      buttons: [
        { id: 'si', title: 'Sí' },
        { id: 'no', title: 'No' },
      ],
    };
  }
  return { kind: 'text', body: `Eco: ${body}` };
}

async function appendTrace(db: Db, messageId: string, steps: TraceStep[]): Promise<void> {
  await db
    .updateTable('messages')
    .set({ trace: sql`trace || ${JSON.stringify(steps)}::jsonb` })
    .where('id', '=', messageId)
    .execute();
}

/** Respuestas del bot de hoy (zona del negocio): por cliente y en total. */
async function repliesToday(db: Db, tenantId: string, conversationId: string) {
  const row = await db
    .selectFrom('messages')
    .select([
      sql<number>`count(*) filter (where conversation_id = ${conversationId})::int`.as('customer'),
      sql<number>`count(*)::int`.as('total'),
      sql<number>`count(*) filter (where conversation_id = ${conversationId} and purpose = 'cap_notice')::int`.as(
        'notices',
      ),
    ])
    .where('tenant_id', '=', tenantId)
    .where('direction', '=', 'out')
    .where(
      'created_at',
      '>=',
      sql<Date>`date_trunc('day', now() at time zone ${BUSINESS_TZ}) at time zone ${BUSINESS_TZ}`,
    )
    .executeTakeFirstOrThrow();
  return row;
}

/**
 * Manda un saliente una sola vez por (mensaje entrante, propósito): primero lo guarda como
 * `pending`; si el trabajo se reintenta y ya fue aceptado, no lo repite. Fuera de la ventana de
 * 24 h no llama a Meta (haría falta una plantilla). Errores transitorios: se relanzan para que
 * pg-boss reintente; los demás quedan como `failed`.
 */
async function sendOnce(
  deps: ChannelDeps,
  inbound: { id: string; tenant_id: string; conversation_id: string; wamid: string | null },
  to: { waId: string | null; bsuid: string | null; lastInboundAt: Date | null },
  purpose: 'reply' | 'cap_notice',
  content: OutboundContent,
): Promise<'sent' | 'skipped' | 'failed'> {
  const { db, client } = deps;
  await db
    .insertInto('messages')
    .values({
      tenant_id: inbound.tenant_id,
      conversation_id: inbound.conversation_id,
      direction: 'out',
      kind: content.kind,
      body: content.body,
      payload: JSON.stringify(content),
      status: 'pending',
      reply_to: inbound.id,
      purpose,
    })
    .onConflict((oc) =>
      oc.columns(['reply_to', 'purpose']).where('direction', '=', 'out').doNothing(),
    )
    .execute();
  const out = await db
    .selectFrom('messages')
    .select(['id', 'status'])
    .where('reply_to', '=', inbound.id)
    .where('purpose', '=', purpose)
    .where('direction', '=', 'out')
    .executeTakeFirstOrThrow();
  if (out.status !== 'pending') return 'skipped';

  const now = deps.now?.() ?? new Date();
  if (!withinServiceWindow(to.lastInboundAt, now)) {
    await db
      .updateTable('messages')
      .set({ status: 'failed', status_at: now, error: JSON.stringify({ reason: WINDOW_CLOSED }) })
      .where('id', '=', out.id)
      .execute();
    return 'failed';
  }
  try {
    const wamid = await client.send(
      { waId: to.waId, bsuid: to.bsuid },
      content,
      inbound.wamid ?? undefined,
    );
    await db
      .updateTable('messages')
      .set({ status: 'accepted', status_at: new Date(), wamid, sent_at: new Date() })
      .where('id', '=', out.id)
      .execute();
    await db
      .updateTable('conversations')
      .set({ last_outbound_at: new Date(), updated_at: new Date() })
      .where('id', '=', inbound.conversation_id)
      .execute();
    return 'sent';
  } catch (error) {
    if (error instanceof WhatsAppApiError && !error.transient) {
      await db
        .updateTable('messages')
        .set({
          status: 'failed',
          status_at: new Date(),
          error: JSON.stringify({ status: error.status, code: error.code, message: error.message }),
        })
        .where('id', '=', out.id)
        .execute();
      return 'failed';
    }
    throw error;
  }
}

/**
 * Un mensaje entrante: leído + «escribiendo…», topes, respuesta y traza. Idempotente: un mensaje
 * ya atendido no se vuelve a procesar, y cada saliente sale una sola vez.
 */
export async function handleInbound(deps: ChannelDeps, job: InboundJob): Promise<void> {
  const { db, client, logger, caps } = deps;
  const started = Date.now();
  const msg = await db
    .selectFrom('messages as m')
    .innerJoin('conversations as c', 'c.id', 'm.conversation_id')
    .innerJoin('customers as k', 'k.id', 'c.customer_id')
    .select([
      'm.id',
      'm.tenant_id',
      'm.conversation_id',
      'm.wamid',
      'm.kind',
      'm.body',
      'm.status',
      'm.created_at',
      'm.payload',
      'k.id as customer_id',
      'k.wa_id',
      'k.bsuid',
      'c.last_inbound_at',
    ])
    .where('m.id', '=', job.messageId)
    .where('m.direction', '=', 'in')
    .executeTakeFirst();
  if (!msg || msg.status !== 'received') return;
  const since = (t = Date.now()) => t - msg.created_at.getTime();
  const trace: TraceStep[] = [{ step: 'job', ms: since(started) }];

  if (msg.wamid) {
    try {
      await client.markReadAndTyping(msg.wamid);
      trace.push({ step: 'read_typing', ms: since() });
    } catch (error) {
      // No impide responder: se anota y se sigue.
      trace.push({ step: 'read_typing_failed', ms: since(), detail: (error as Error).message });
    }
  }

  const to = { waId: msg.wa_id, bsuid: msg.bsuid, lastInboundAt: msg.last_inbound_at };
  const count = await repliesToday(db, msg.tenant_id, msg.conversation_id);
  const replies = { customer: count.customer - count.notices, total: count.total };
  let outcome: string;
  if (replies.customer >= caps.perCustomer || replies.total >= caps.total) {
    // Pasado el tope: un aviso fijo por cliente y por día, después silencio.
    outcome =
      count.notices === 0
        ? await sendOnce(deps, msg, to, 'cap_notice', { kind: 'text', body: CAP_NOTICE })
        : 'capped';
    trace.push({
      step: 'cap',
      ms: since(),
      detail: `${outcome} (${replies.customer}/${replies.total})`,
    });
  } else {
    let reply: OutboundContent;
    if (deps.responder) {
      const payload = msg.payload as { choice?: string; media?: InboundMedia } | null;
      const choice = payload?.choice ?? null;
      const answered = await deps.responder({
        tenantId: msg.tenant_id,
        customerId: msg.customer_id,
        conversationId: msg.conversation_id,
        messageId: msg.id,
        kind: msg.kind,
        body: msg.body,
        choice,
        media: payload?.media ?? null,
      });
      // La traza del bot cuenta desde que arrancó; acá se lleva a «desde que llegó el mensaje».
      const offset = since();
      trace.push(
        ...answered.trace.map((t) => ({
          ...t,
          ms: t.ms + offset - (answered.trace.at(-1)?.ms ?? 0),
        })),
      );
      reply = answered.reply;
    } else {
      reply = echoReply(msg.kind, msg.body);
    }
    outcome = await sendOnce(deps, msg, to, 'reply', reply);
    trace.push({ step: 'reply', ms: since(), detail: outcome });
  }

  await appendTrace(db, msg.id, trace);
  await db
    .updateTable('messages')
    .set({ status: 'handled', status_at: new Date() })
    .where('id', '=', msg.id)
    .where('status', '=', 'received')
    .execute();
  logger.info({ messageId: msg.id, outcome, ms: since() }, 'Mensaje de WhatsApp atendido');
}

export async function startWhatsAppJobs(boss: PgBoss, deps: ChannelDeps): Promise<void> {
  // Medio segundo entre consultas (el mínimo de pg-boss): parte del objetivo de 5 s por respuesta.
  await boss.work<InboundJob>(WHATSAPP_QUEUE, { pollingIntervalSeconds: 0.5 }, async ([job]) => {
    if (job) await handleInbound(deps, job.data);
  });
}
