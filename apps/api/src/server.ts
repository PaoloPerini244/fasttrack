import { PgBoss } from 'pg-boss';
import { loadDotenv, parseConfig, s3Config, webhookConfig } from './config/env.js';
import { createDb } from './db/index.js';
import { createApp } from './http/app.js';
import { createS3Storage } from './modules/files/storage.js';
import { createLogger } from './logger.js';
import { bossEnqueue } from './modules/whatsapp/worker.js';

loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL);
// La API solo encola (el webhook de WhatsApp); los trabajos los atiende el worker.
const webhook = webhookConfig(config);
const boss = webhook
  ? new PgBoss({
      connectionString: config.DATABASE_URL,
      schema: 'pgboss',
      migrate: false,
      supervise: false,
      schedule: false,
      max: 2,
    })
  : undefined;
boss?.on('error', (error) => {
  logger.error({ err: error }, 'pg-boss');
});
await boss?.start();
if (!webhook) logger.warn('WhatsApp sin configurar: el webhook responde 503');
const whatsapp = webhook && boss ? { ...webhook, enqueue: bossEnqueue(boss) } : undefined;
const s3 = s3Config(config);
const server = createApp({
  db,
  logger,
  secureCookies: config.NODE_ENV === 'production',
  ...(s3 ? { storage: createS3Storage(s3) } : {}),
  publicUrl: config.PUBLIC_API_URL,
  ...(whatsapp ? { whatsapp } : {}),
}).listen(config.PORT, () => {
  logger.info(`API escuchando en http://localhost:${config.PORT}`);
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'Cerrando');
  server.close(() => {
    void Promise.resolve(boss?.stop({ timeout: 10_000 }))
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
