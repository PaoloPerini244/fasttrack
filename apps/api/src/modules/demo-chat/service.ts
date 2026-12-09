import { randomUUID } from 'node:crypto';
import type { DemoChatRequest, DemoChatResponse } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { respond, type LlmClient } from '../bot/bot.js';
import { BUDGET_REPLY, spentToday } from '../bot/budget.js';

// Chat público «Probá el bot»: el bot desde la web y sin login. Cada pestaña es un cliente del
// negocio demo (`external_id` = `web:<sesión>`) con su conversación, así el historial, el carrito y
// los pedidos funcionan entre mensajes. Es la única escritura pública de la demo.

export interface DemoChatDeps {
  db: Db;
  llm: LlmClient;
  model: string;
  tenantSlug: string;
  /** Tope diario de gasto en la IA del negocio (USD). */
  budgetUsd: number;
  /** Mensajes por sesión. */
  maxPerSession: number;
  logger?: Logger;
}

export const SESSION_CAP_REPLY =
  'Llegaste al máximo de mensajes de esta demo. Recargá la página para empezar otra conversación.';
export const LLM_DOWN_REPLY =
  'El bot no está disponible en este momento. Probá de nuevo en un rato.';
export const WEB_CUSTOMER_PREFIX = 'web:';

export async function demoChat(
  deps: DemoChatDeps,
  req: DemoChatRequest,
): Promise<DemoChatResponse> {
  const { db } = deps;
  const tenant = await db
    .selectFrom('tenants')
    .select('id')
    .where('slug', '=', deps.tenantSlug)
    .executeTakeFirst();
  if (!tenant) throw new AppError(503, 'not_configured', 'La demo no está disponible');
  const tenantId = tenant.id;

  const customer = await db
    .insertInto('customers')
    .values({
      tenant_id: tenantId,
      external_id: `${WEB_CUSTOMER_PREFIX}${req.sessionId}`,
      name: 'Visitante web',
    })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'external_id']).doUpdateSet({ updated_at: sql<Date>`now()` }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  const now = new Date();
  const conversation = await db
    .insertInto('conversations')
    .values({ tenant_id: tenantId, customer_id: customer.id, last_inbound_at: now })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'customer_id']).doUpdateSet({
        last_inbound_at: now,
        updated_at: sql<Date>`now()`,
      }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();

  const { count } = await db
    .selectFrom('messages')
    .select(sql<number>`count(*)::int`.as('count'))
    .where('tenant_id', '=', tenantId)
    .where('conversation_id', '=', conversation.id)
    .where('direction', '=', 'in')
    .executeTakeFirstOrThrow();
  if (count >= deps.maxPerSession) {
    return { reply: { kind: 'text', body: SESSION_CAP_REPLY }, remaining: 0 };
  }
  const remaining = deps.maxPerSession - count - 1;

  const spent = await spentToday(db, tenantId);
  if (spent >= deps.budgetUsd) {
    deps.logger?.warn({ tenantId, spent, limitUsd: deps.budgetUsd }, 'Tope diario de la IA');
    return { reply: { kind: 'text', body: BUDGET_REPLY }, remaining };
  }

  const kind = req.choice ? 'button_reply' : 'text';
  // Lo que «dijo» el visitante al tocar el botón (queda en el historial).
  const BUTTON_TEXT: Record<string, string> = {
    confirmar: 'Confirmar',
    cancelar: 'Cancelar',
    dia: 'Sí, cambiar',
    mantener: 'No, dejala',
  };
  const body = req.choice ? (BUTTON_TEXT[req.choice.split(':')[0] ?? ''] ?? 'Cancelar') : req.text;
  const inbound = await db
    .insertInto('messages')
    .values({
      tenant_id: tenantId,
      conversation_id: conversation.id,
      direction: 'in',
      // La base exige un id externo en los entrantes (dedupe): los del chat web llevan uno propio.
      external_id: `${WEB_CUSTOMER_PREFIX}${randomUUID()}`,
      kind,
      body: body ?? null,
      payload: JSON.stringify({ channel: 'web', choice: req.choice ?? null }),
      status: 'received',
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  const result = await respond(
    { db, llm: deps.llm, model: deps.model },
    {
      tenantId,
      customerId: customer.id,
      conversationId: conversation.id,
      messageId: inbound.id,
      kind,
      body: body ?? null,
      choice: req.choice ?? null,
    },
  ).catch((error: unknown) => {
    // La IA caída o sin cuota: se contesta igual (y queda en el log), sin un 500 en la demo.
    deps.logger?.error({ err: error }, 'El bot del chat web falló');
    return { reply: { kind: 'text', body: LLM_DOWN_REPLY } as const, trace: [] };
  });
  const sentAt = new Date();
  await db
    .insertInto('messages')
    .values({
      tenant_id: tenantId,
      conversation_id: conversation.id,
      direction: 'out',
      kind: result.reply.kind,
      body: result.reply.body,
      payload: JSON.stringify(result.reply),
      status: 'delivered',
      purpose: 'reply',
      reply_to: inbound.id,
      trace: JSON.stringify(result.trace),
      sent_at: sentAt,
    })
    .execute();
  await db
    .updateTable('messages')
    .set({ status: 'handled', status_at: sentAt })
    .where('id', '=', inbound.id)
    .execute();
  await db
    .updateTable('conversations')
    .set({ last_outbound_at: sentAt })
    .where('id', '=', conversation.id)
    .execute();

  const { reply } = result;
  return {
    reply:
      reply.kind === 'buttons'
        ? { kind: 'buttons', body: reply.body, buttons: reply.buttons }
        : { kind: 'text', body: reply.body },
    remaining,
    ...(req.trace
      ? {
          trace: result.trace,
          ...('usage' in result ? { usage: result.usage } : {}),
        }
      : {}),
  };
}
