import { loadDotenv, parseConfig } from './config/env.js';
import { createDb } from './db/index.js';
import { createApp } from './http/app.js';
import { createLogger } from './logger.js';

loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL);
const server = createApp({ db, logger, secureCookies: config.NODE_ENV === 'production' }).listen(
  config.PORT,
  () => {
    logger.info(`API escuchando en http://localhost:${config.PORT}`);
  },
);

function shutdown(signal: string): void {
  logger.info({ signal }, 'Cerrando');
  server.close(() => {
    void db.destroy().finally(() => process.exit(0));
  });
}
process.on('SIGINT', () => {
  shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
