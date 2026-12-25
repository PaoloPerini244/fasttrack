// Corre ya, sin esperar al horario, los trabajos del worker: la foto del día (o de la fecha pasada
// como argumento, `YYYY-MM-DD`) y las alertas. Uso: `pnpm jobs:run [fecha]`.
import { loadDotenv, parseConfig } from '../config/env.js';
import { createDb } from '../db/index.js';
import { createLogger } from '../logger.js';
import { runAlerts, runSnapshot } from '../modules/reports/worker.js';

loadDotenv();
const config = parseConfig(process.env);
const logger = createLogger(config);
const db = createDb(config.DATABASE_URL, 1);
const date = process.argv[2];
if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Fecha: YYYY-MM-DD');
try {
  await runSnapshot(db, logger, date === undefined ? {} : { date });
  await runAlerts(db, logger);
} finally {
  await db.destroy();
}
