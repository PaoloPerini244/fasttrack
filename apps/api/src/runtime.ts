import { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import { s3Config, senderConfig, type Config } from './config/env.js';
import type { Db } from './db/index.js';
import { withDailyBudget } from './modules/bot/budget.js';
import { createBotResponder, createLlmClient } from './modules/bot/responder.js';
import { createMemoryStorage, createS3Storage } from './modules/files/storage.js';
import { startOrderNotifier } from './modules/orders/notify.js';
import { startOrderJobs } from './modules/orders/worker.js';
import { routeReceipts } from './modules/payments/receipt.js';
import { startJobs } from './modules/reports/worker.js';
import { createWhatsAppClient } from './modules/whatsapp/client.js';
import { startWebhookDrain } from './modules/whatsapp/drain.js';
import { echoReply, startWhatsAppJobs, type Responder } from './modules/whatsapp/worker.js';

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
  // Eventos que guardó el Worker de Cloudflare y todavía no se procesaron (respaldo cada minuto).
  await startWebhookDrain(boss, db, logger);
  const sender = senderConfig(config);
  let stopNotifier = () => {};
  if (sender) {
    const client = createWhatsAppClient(sender);
    const s3 = s3Config(config);
    if (!s3) logger.warn('Sin S3_*: los comprobantes quedan en memoria (se pierden al reiniciar)');
    const llm = config.ANTHROPIC_API_KEY ? createLlmClient(config.ANTHROPIC_API_KEY) : undefined;
    const bot: Responder = llm
      ? withDailyBudget(
          db,
          config.BOT_DAILY_BUDGET_USD,
          createBotResponder(db, config.ANTHROPIC_API_KEY as string, config.BOT_MODEL, llm),
          logger,
        )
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
  return {
    boss,
    stop: async () => {
      stopNotifier();
      await boss.stop({ timeout: 20_000 });
    },
  };
}
