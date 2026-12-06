import { PgBoss } from 'pg-boss';
import { loadDotenv, parseConfig, senderConfig } from './config/env.js';
import { createDb } from './db/index.js';
import { createLogger } from './logger.js';
import { createBotResponder } from './modules/bot/responder.js';
import { startOrderJobs } from './modules/orders/worker.js';
import { startJobs } from './modules/reports/worker.js';
import { createWhatsAppClient } from './modules/whatsapp/client.js';
import { startWhatsAppJobs } from './modules/whatsapp/worker.js';

// Segundo proceso del monolito: trabajos programados con pg-boss (cola en Postgres, sin Redis).
// Usa el rol de la API; el esquema `pgboss` lo crea la migración 0006.
loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL, 4);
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
const sender = senderConfig(config);
if (sender) {
  await startWhatsAppJobs(boss, {
    db,
    logger,
    client: createWhatsAppClient(sender),
    caps: { perCustomer: config.WA_CAP_PER_CUSTOMER, total: config.WA_CAP_TOTAL },
    ...(config.ANTHROPIC_API_KEY
      ? { responder: createBotResponder(db, config.ANTHROPIC_API_KEY, config.BOT_MODEL) }
      : {}),
  });
  if (!config.ANTHROPIC_API_KEY) logger.warn('Sin ANTHROPIC_API_KEY: el bot contesta con eco');
} else {
  logger.warn('WhatsApp sin configurar: los mensajes quedan en la cola hasta cargar WA_*');
}
logger.info('Worker listo');

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Cerrando el worker');
  await boss.stop({ timeout: 20_000 });
  await db.destroy();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
