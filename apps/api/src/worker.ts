import { PgBoss } from 'pg-boss';
import { loadDotenv, parseConfig, s3Config, senderConfig } from './config/env.js';
import { createDb } from './db/index.js';
import { createLogger } from './logger.js';
import { createBotResponder, createLlmClient } from './modules/bot/responder.js';
import { createMemoryStorage, createS3Storage } from './modules/files/storage.js';
import { startOrderNotifier } from './modules/orders/notify.js';
import { startOrderJobs } from './modules/orders/worker.js';
import { routeReceipts } from './modules/payments/receipt.js';
import { startJobs } from './modules/reports/worker.js';
import { createWhatsAppClient } from './modules/whatsapp/client.js';
import { echoReply, startWhatsAppJobs, type Responder } from './modules/whatsapp/worker.js';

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
let stopNotifier = () => {};
if (sender) {
  const client = createWhatsAppClient(sender);
  const s3 = s3Config(config);
  if (!s3) logger.warn('Sin S3_*: los comprobantes quedan en memoria (se pierden al reiniciar)');
  const llm = config.ANTHROPIC_API_KEY ? createLlmClient(config.ANTHROPIC_API_KEY) : undefined;
  const bot: Responder = llm
    ? createBotResponder(db, config.ANTHROPIC_API_KEY as string, config.BOT_MODEL, llm)
    : (inbound) => Promise.resolve({ reply: echoReply(inbound.kind, inbound.body), trace: [] });
  await startWhatsAppJobs(boss, {
    db,
    logger,
    client,
    caps: { perCustomer: config.WA_CAP_PER_CUSTOMER, total: config.WA_CAP_TOTAL },
    // Imágenes y PDF de clientes → comprobante de pago; lo demás, el bot (o el eco sin clave).
    responder: routeReceipts(
      {
        db,
        client,
        storage: s3 ? createS3Storage(s3) : createMemoryStorage(),
        model: config.BOT_MODEL,
        ...(llm ? { llm } : {}),
      },
      bot,
    ),
  });
  stopNotifier = startOrderNotifier({
    db,
    client,
    logger,
    template: { name: config.WA_ORDER_TEMPLATE, language: config.WA_TEMPLATE_LANG },
  });
  if (!llm) logger.warn('Sin ANTHROPIC_API_KEY: el bot contesta con eco y no lee comprobantes');
} else {
  logger.warn('WhatsApp sin configurar: los mensajes quedan en la cola hasta cargar WA_*');
}
logger.info('Worker listo');

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Cerrando el worker');
  stopNotifier();
  await boss.stop({ timeout: 20_000 });
  await db.destroy();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
