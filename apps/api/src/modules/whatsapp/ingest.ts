import {
  extractWebhook,
  nextOutboundStatus,
  type InboundMessage,
  type StatusUpdate,
  type WebhookPayload,
} from '@fasttrack/shared';
import { CompiledQuery, sql, type Kysely, type Transaction } from 'kysely';
import type { Db } from '../../db/index.js';
import type { Database, MessageStatus } from '../../db/types.js';

/** Encola el trabajo de un mensaje nuevo **dentro** de la transacción que lo guarda. */
export type EnqueueInbound = (
  trx: Transaction<Database>,
  job: { messageId: string; wamid: string },
) => Promise<void>;

export interface IngestResult {
  eventId: string;
  /** Mensajes nuevos (los repetidos por reintentos de Meta no cuentan). */
  queued: number;
  duplicates: number;
  statuses: number;
  /** Mensajes de un número que no es de ningún negocio. */
  unknownNumber: number;
}

/** Adaptador para que pg-boss escriba el trabajo con la conexión de la transacción de Kysely. */
export function bossDb(trx: Kysely<Database>) {
  return {
    async executeSql(text: string, values?: unknown[]) {
      const result = await trx.executeQuery(CompiledQuery.raw(text, values ?? []));
      return { rows: result.rows };
    },
  };
}

async function tenantsByNumber(
  trx: Transaction<Database>,
  numbers: string[],
): Promise<Map<string, string>> {
  if (numbers.length === 0) return new Map();
  const rows = await trx
    .selectFrom('tenants')
    .select(['id', 'whatsapp_phone_number_id'])
    .where('whatsapp_phone_number_id', 'in', numbers)
    .execute();
  return new Map(rows.map((r) => [r.whatsapp_phone_number_id ?? '', r.id]));
}

async function upsertCustomer(
  trx: Transaction<Database>,
  tenantId: string,
  m: InboundMessage,
): Promise<string> {
  const values = { tenant_id: tenantId, wa_id: m.waId, bsuid: m.bsuid, name: m.name };
  const target = m.waId ? (['tenant_id', 'wa_id'] as const) : (['tenant_id', 'bsuid'] as const);
  const row = await trx
    .insertInto('customers')
    .values(values)
    .onConflict((oc) =>
      oc.columns([...target]).doUpdateSet({
        name: (eb) => eb.fn.coalesce(eb.ref('excluded.name'), eb.ref('customers.name')),
        bsuid: (eb) => eb.fn.coalesce(eb.ref('customers.bsuid'), eb.ref('excluded.bsuid')),
        wa_id: (eb) => eb.fn.coalesce(eb.ref('customers.wa_id'), eb.ref('excluded.wa_id')),
        updated_at: sql<Date>`now()`,
      }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function upsertConversation(
  trx: Transaction<Database>,
  tenantId: string,
  customerId: string,
  at: Date,
): Promise<string> {
  const row = await trx
    .insertInto('conversations')
    .values({ tenant_id: tenantId, customer_id: customerId, last_inbound_at: at })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'customer_id']).doUpdateSet({
        last_inbound_at: sql<Date>`greatest(conversations.last_inbound_at, excluded.last_inbound_at)`,
        updated_at: sql<Date>`now()`,
      }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** Aplica un estado a un saliente propio; los de mensajes desconocidos se ignoran. */
async function applyStatus(
  trx: Transaction<Database>,
  tenantId: string,
  s: StatusUpdate,
): Promise<boolean> {
  const current = await trx
    .selectFrom('messages')
    .select(['id', 'status'])
    .where('tenant_id', '=', tenantId)
    .where('wamid', '=', s.wamid)
    .where('direction', '=', 'out')
    .forUpdate()
    .executeTakeFirst();
  if (!current || current.status === 'received' || current.status === 'handled') return false;
  const next = nextOutboundStatus(current.status, s.status);
  if (next === current.status) return false;
  await trx
    .updateTable('messages')
    .set({
      status: next,
      status_at: s.at,
      ...(next === 'failed' ? { error: JSON.stringify({ code: s.errorCode }) } : {}),
    })
    .where('id', '=', current.id)
    .execute();
  return true;
}

/**
 * Guarda el evento crudo, los clientes, la conversación y cada mensaje nuevo, y encola un trabajo
 * por mensaje, todo en una transacción: si algo falla, el webhook responde 500 y Meta reintenta.
 * El dedupe es el índice único `(tenant_id, wamid)`: un mensaje repetido no se inserta ni se encola.
 */
export async function ingestWebhook(
  db: Db,
  payload: WebhookPayload,
  enqueue: EnqueueInbound,
): Promise<IngestResult> {
  return db.transaction().execute((trx) => ingestInTransaction(trx, payload, enqueue));
}

/**
 * Lo mismo dentro de una transacción ya abierta. Con `eventId`, el evento ya lo guardó el Worker
 * de Cloudflare: se completa y se marca procesado en vez de insertarlo.
 */
export async function ingestInTransaction(
  trx: Transaction<Database>,
  payload: WebhookPayload,
  enqueue: EnqueueInbound,
  eventId?: string,
): Promise<IngestResult> {
  const { messages, statuses } = extractWebhook(payload);
  const tenants = await tenantsByNumber(trx, [
    ...new Set([...messages, ...statuses].map((x) => x.phoneNumberId)),
  ]);
  const tenantIds = [...new Set(tenants.values())];
  const summary = {
    tenant_id: tenantIds.length === 1 ? (tenantIds[0] ?? null) : null,
    messages: messages.length,
    statuses: statuses.length,
    processed_at: new Date(),
  };
  const event = eventId
    ? await trx
        .updateTable('webhook_events')
        .set(summary)
        .where('id', '=', eventId)
        .returning('id')
        .executeTakeFirstOrThrow()
    : await trx
        .insertInto('webhook_events')
        .values({ ...summary, source: 'whatsapp', payload: JSON.stringify(payload) })
        .returning('id')
        .executeTakeFirstOrThrow();

  const result: IngestResult = {
    eventId: event.id,
    queued: 0,
    duplicates: 0,
    statuses: 0,
    unknownNumber: 0,
  };
  for (const m of messages) {
    const tenantId = tenants.get(m.phoneNumberId);
    if (!tenantId) {
      result.unknownNumber++;
      continue;
    }
    const customerId = await upsertCustomer(trx, tenantId, m);
    const conversationId = await upsertConversation(trx, tenantId, customerId, m.sentAt);
    const status: MessageStatus = 'received';
    const inserted = await trx
      .insertInto('messages')
      .values({
        tenant_id: tenantId,
        conversation_id: conversationId,
        direction: 'in',
        wamid: m.wamid,
        kind: m.kind,
        body: m.body,
        payload: JSON.stringify({ type: m.type, choice: m.choice, media: m.media }),
        status,
        trace: JSON.stringify([{ step: 'webhook', ms: Date.now() - m.sentAt.getTime() }]),
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'wamid']).doNothing())
      .returning('id')
      .executeTakeFirst();
    if (!inserted) {
      result.duplicates++;
      continue;
    }
    await enqueue(trx, { messageId: inserted.id, wamid: m.wamid });
    result.queued++;
  }
  for (const s of statuses) {
    const tenantId = tenants.get(s.phoneNumberId);
    if (tenantId && (await applyStatus(trx, tenantId, s))) result.statuses++;
  }
  return result;
}
