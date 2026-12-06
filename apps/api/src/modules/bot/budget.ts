import { sql } from 'kysely';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { BUSINESS_TZ } from '../reports/jobs.js';
import type { Responder } from '../whatsapp/worker.js';

export const BUDGET_REPLY =
  'El bot de la demo llegó a su tope de uso de hoy. Probá de nuevo mañana o escribile al dueño.';

/** Lo gastado hoy en Claude (día del negocio), en USD. */
export async function spentToday(db: Db, tenantId: string): Promise<number> {
  const row = await db
    .selectFrom('llm_usage')
    .select(sql<string>`coalesce(sum(cost_usd), 0)`.as('total'))
    .where('tenant_id', '=', tenantId)
    .where(
      sql<boolean>`(created_at at time zone ${BUSINESS_TZ})::date = (now() at time zone ${BUSINESS_TZ})::date`,
    )
    .executeTakeFirstOrThrow();
  return Number(row.total);
}

/**
 * Tope diario de gasto en Claude: pasado el tope, contesta un mensaje fijo sin llamar a la API de
 * Anthropic. Es la segunda barrera; la primera es el límite de gasto de la consola de Anthropic.
 */
export function withDailyBudget(
  db: Db,
  limitUsd: number,
  bot: Responder,
  logger: Logger,
): Responder {
  return async (inbound) => {
    const spent = await spentToday(db, inbound.tenantId);
    if (spent >= limitUsd) {
      logger.warn({ tenantId: inbound.tenantId, spent, limitUsd }, 'Tope diario de Claude');
      return { reply: { kind: 'text', body: BUDGET_REPLY }, trace: [{ step: 'budget', ms: 0 }] };
    }
    return bot(inbound);
  };
}
