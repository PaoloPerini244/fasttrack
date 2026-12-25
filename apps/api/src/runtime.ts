import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Config } from './config/env.js';
import type { Db } from './db/index.js';
import { createMailer } from './modules/mail/mailer.js';
import { startMailJobs } from './modules/mail/queue.js';
import { startOrderJobs } from './modules/orders/worker.js';
import { startReplenishmentJobs } from './modules/replenishment/worker.js';
import { startJobs } from './modules/reports/worker.js';

/**
 * Trabajos con pg-boss (cola en Postgres, sin Redis). Corren en el proceso `worker` o, en Render
 * gratis, dentro de la API (`RUN_WORKER=true`). Usa el rol de la API; el esquema `pgboss` lo crea
 * la migración 0006. Devuelve cómo pararlos.
 */
export async function startWorker(
  config: Config,
  db: Db,
  logger: Logger,
): Promise<{ boss: PgBoss; stop: () => Promise<void> }> {
  const boss = new PgBoss({
    connectionString: config.DATABASE_URL,
    schema: 'pgboss',
    migrate: false,
    max: 4,
  });
  boss.on('error', (error) => {
    logger.error({ err: error }, 'pg-boss');
  });

  await boss.start();
  await startJobs(boss, db, logger);
  await startOrderJobs(boss, db, logger);
  await startMailJobs(boss, db, createMailer(config, logger), {
    config,
    demoTenantSlug: config.DEMO_TENANT_SLUG,
    logger,
  });
  await startReplenishmentJobs(boss, db, logger, {
    demoTenantSlug: config.DEMO_TENANT_SLUG,
    webUrl: new URL(config.PUBLIC_API_URL).origin,
  });
  logger.info('Worker listo');
  return {
    boss,
    stop: async () => {
      await boss.stop({ timeout: 20_000 });
    },
  };
}
