import { loadDotenv, parseConfig } from './config/env.js';
import { createDb } from './db/index.js';
import { createApp } from './http/app.js';
import { createFakeLlm } from './modules/bot/fake-llm.js';
import { createGeminiLlm } from './modules/bot/gemini-llm.js';
import { createLogger } from './logger.js';
import { runReplenishment, sendDemoNow } from './modules/replenishment/service.js';
import { startWorker } from './runtime.js';

loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL, 10, {
  queryTimeoutMs: 120_000,
  onError: (err) => {
    logger.error({ err }, 'Conexión con la base cortada');
  },
});
// En Render gratis los trabajos corren en este mismo proceso (RUN_WORKER=true).
const worker = config.RUN_WORKER ? await startWorker(config, db, logger) : undefined;
const llm = config.GEMINI_API_KEY
  ? createGeminiLlm(config.GEMINI_API_KEY)
  : config.BOT_FAKE_LLM
    ? createFakeLlm()
    : undefined;
if (!llm) logger.warn(`Sin GEMINI_API_KEY: el chat «Probá el bot» responde 503`);
const demoChat = llm
  ? {
      db,
      llm,
      model: config.BOT_MODEL,
      tenantSlug: config.DEMO_TENANT_SLUG,
      budgetUsd: config.BOT_DAILY_BUDGET_USD,
      maxPerSession: config.DEMO_CHAT_MAX_PER_SESSION,
      logger,
    }
  : undefined;
// Enlaces de los mails («Dejar de recibir»): el panel vive en el mismo dominio que el proxy /api.
const webUrl = new URL(config.PUBLIC_API_URL).origin;
const demoOptions = { demoTenantSlug: config.DEMO_TENANT_SLUG, webUrl };
const server = createApp({
  db,
  logger,
  secureCookies: config.NODE_ENV === 'production',
  publicUrl: config.PUBLIC_API_URL,
  ...(config.INTERNAL_SECRET ? { internalSecret: config.INTERNAL_SECRET } : {}),
  ...(config.INTEGRATIONS_KEY ? { integrationsKey: config.INTEGRATIONS_KEY } : {}),
  ...(demoChat ? { demoChat } : {}),
  demoTenantSlug: config.DEMO_TENANT_SLUG,
  ...(worker
    ? {
        runReplenishment: (force: boolean) =>
          runReplenishment(db, worker.boss, logger, { force, ...demoOptions }),
        sendDemoMail: (input) =>
          sendDemoNow(db, worker.boss, {
            ...input,
            webUrl,
            dailyMax: config.MAIL_DEMO_DAILY_MAX,
          }),
      }
    : {}),
  ...(config.DEMO_VIEWER_EMAIL ? { demoViewerEmail: config.DEMO_VIEWER_EMAIL } : {}),
  ...(config.RENDER_GIT_COMMIT ? { version: config.RENDER_GIT_COMMIT } : {}),
}).listen(config.PORT, () => {
  logger.info(`API escuchando en http://localhost:${config.PORT}`);
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'Cerrando');
  server.close(() => {
    void Promise.resolve(worker?.stop())
      .then(() => db.destroy())
      .finally(() => process.exit(0));
  });
}
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
