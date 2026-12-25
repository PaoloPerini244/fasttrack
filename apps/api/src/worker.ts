import { loadDotenv, parseConfig } from './config/env.js';
import { createDb } from './db/index.js';
import { createLogger } from './logger.js';
import { startWorker } from './runtime.js';

// Segundo proceso del monolito (en Render gratis va dentro de la API con RUN_WORKER=true).
loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL, 4, {
  onError: (err) => {
    logger.error({ err }, 'Conexión con la base cortada');
  },
});
const worker = await startWorker(config, db, logger);

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Cerrando el worker');
  await worker.stop();
  await db.destroy();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
