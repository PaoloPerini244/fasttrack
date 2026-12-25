import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { REPLENISHMENT_QUEUE } from '../../db/migrations/0019_replenishment.js';
import { BUSINESS_TZ } from '../reports/jobs.js';
import { runReplenishment } from './service.js';

/**
 * A cada hora en punto (zona del negocio): anota lo que falta y manda lo que toca. Si Render se
 * durmió, la corrida al arrancar procesa lo vencido (ver `isDue`).
 */
export async function startReplenishmentJobs(
  boss: PgBoss,
  db: Db,
  logger: Logger,
  demo: { demoTenantSlug: string; webUrl: string },
): Promise<void> {
  await boss.schedule(REPLENISHMENT_QUEUE, '0 * * * *', null, {
    tz: BUSINESS_TZ,
    // Con la API dormida no corre: al despertar, una sola corrida por lo atrasado.
    missed: 'once',
    retryLimit: 3,
    retryBackoff: true,
  });
  await boss.work(REPLENISHMENT_QUEUE, async () => {
    await runReplenishment(db, boss, logger, demo);
  });
  await boss.send(REPLENISHMENT_QUEUE, null, { singletonKey: 'startup', singletonSeconds: 60 });
}
