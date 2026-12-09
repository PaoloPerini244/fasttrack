import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { BUSINESS_TZ } from '../reports/jobs.js';

export const BUDGET_REPLY =
  'El bot de la demo llegó a su tope de uso de hoy. Probá de nuevo mañana o escribile al dueño.';

/** Lo gastado hoy en la IA (día del negocio), en USD. */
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
