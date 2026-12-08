import { loadDotenv, parseConfig, s3Config } from './config/env.js';
import { createDb } from './db/index.js';
import { createApp } from './http/app.js';
import { createFakeLlm } from './modules/bot/fake-llm.js';
import { createLlmClient } from './modules/bot/responder.js';
import { createS3Storage } from './modules/files/storage.js';
import { createLogger } from './logger.js';
import { startWorker } from './runtime.js';

loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL);
// En Render gratis los trabajos corren en este mismo proceso (RUN_WORKER=true).
const worker = config.RUN_WORKER ? await startWorker(config, db, logger) : undefined;
const s3 = s3Config(config);
const llm = config.ANTHROPIC_API_KEY
  ? createLlmClient(config.ANTHROPIC_API_KEY)
  : config.BOT_FAKE_LLM
    ? createFakeLlm()
    : undefined;
if (!llm) logger.warn('Sin ANTHROPIC_API_KEY: el chat «Probá el bot» responde 503');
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
const server = createApp({
  db,
  logger,
  secureCookies: config.NODE_ENV === 'production',
  ...(s3 ? { storage: createS3Storage(s3) } : {}),
  publicUrl: config.PUBLIC_API_URL,
  ...(config.INTERNAL_SECRET ? { internalSecret: config.INTERNAL_SECRET } : {}),
  ...(demoChat ? { demoChat } : {}),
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
