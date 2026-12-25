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
 * Las alertas atrasadas mientras la API dormía salen una vez al despertar (`once`); la foto no
 * (sin fecha toma la de hoy y taparía la del día siguiente): para ella el Worker despierta a la API
 * a las 23:50.
 */
export const SCHEDULES = [
  { queue: 'stock-snapshot', cron: '55 23 * * *', missed: 'skip' },
  { queue: 'stock-alerts', cron: '5 * * * *', missed: 'once' },
] as const;

/**
 * Corre el trabajo en cada negocio. Si uno falla, los demás igual se hacen; el error sale al final,
 * para que pg-boss reintente (los trabajos son idempotentes).
 */
export async function forEachTenant(
  db: Db,
  logger: Logger,
  what: string,
  run: (tenantId: string) => Promise<void>,
): Promise<void> {
  const errors: unknown[] = [];
  for (const tenantId of await tenantIds(db)) {
    try {
      await run(tenantId);
    } catch (err) {
      logger.error({ err, tenantId }, `${what}: falló un negocio`);
      errors.push(err);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, `${what}: fallaron ${errors.length}`);
}

export async function runSnapshot(db: Db, logger: Logger, data: SnapshotJob = {}): Promise<void> {
  const date = data.date ?? (await businessToday(db));
  await forEachTenant(db, logger, 'Foto diaria del stock', async (tenantId) => {
    const rows = await takeSnapshot(db, tenantId, date);
    logger.info({ tenantId, date, rows }, 'Foto diaria del stock');
  });
}

export async function runAlerts(db: Db, logger: Logger): Promise<void> {
  await forEachTenant(db, logger, 'Alertas de stock', async (tenantId) => {
    const result = await refreshAlerts(db, tenantId);
    logger.info({ tenantId, ...result }, 'Alertas de stock');
  });
}

export async function startJobs(boss: PgBoss, db: Db, logger: Logger): Promise<void> {
  for (const { queue, cron, missed } of SCHEDULES) {
    await boss.schedule(queue, cron, null, {
      tz: BUSINESS_TZ,
      missed,
      retryLimit: 3,
      retryBackoff: true,
    });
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
