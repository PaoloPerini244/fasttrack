import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { BUSINESS_TZ, businessToday, refreshAlerts, takeSnapshot, tenantIds } from './jobs.js';

/** Datos de un trabajo de foto: sin fecha, la de hoy en la zona del negocio. */
export interface SnapshotJob {
  date?: string;
}

/**
 * Horarios (zona del negocio): la foto del día a las 23:55 y las alertas a cada hora. Un trabajo
 * que falla lo reintenta pg-boss; los dos son idempotentes (la foto reemplaza el día entero).
 */
export const SCHEDULES = [
  { queue: 'stock-snapshot', cron: '55 23 * * *' },
  { queue: 'stock-alerts', cron: '5 * * * *' },
] as const;

export async function runSnapshot(db: Db, logger: Logger, data: SnapshotJob = {}): Promise<void> {
  const date = data.date ?? (await businessToday(db));
  for (const tenantId of await tenantIds(db)) {
    const rows = await takeSnapshot(db, tenantId, date);
    logger.info({ tenantId, date, rows }, 'Foto diaria del stock');
  }
}

export async function runAlerts(db: Db, logger: Logger): Promise<void> {
  for (const tenantId of await tenantIds(db)) {
    const result = await refreshAlerts(db, tenantId);
    logger.info({ tenantId, ...result }, 'Alertas de stock');
  }
}

export async function startJobs(boss: PgBoss, db: Db, logger: Logger): Promise<void> {
  for (const { queue, cron } of SCHEDULES) {
    await boss.schedule(queue, cron, null, { tz: BUSINESS_TZ, retryLimit: 3, retryBackoff: true });
  }
  await boss.work<SnapshotJob>('stock-snapshot', async ([job]) => {
    await runSnapshot(db, logger, job?.data ?? {});
  });
  await boss.work('stock-alerts', async () => {
    await runAlerts(db, logger);
  });
  // Al arrancar, alertas al día sin esperar a la próxima hora.
  await boss.send('stock-alerts', null, { singletonKey: 'startup', singletonSeconds: 60 });
}
