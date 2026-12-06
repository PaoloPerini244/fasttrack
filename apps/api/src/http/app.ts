import { HEALTH_PATH, type HealthResponse } from '@fasttrack/shared';
import express, { type Express } from 'express';

import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { pingDb, type Db } from '../db/index.js';
import { errorHandler, notFound } from './errors.js';

export interface AppDeps {
  db: Db;
  logger: Logger;
}

export function createApp({ db, logger }: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === HEALTH_PATH } }));
  app.use(express.json({ limit: '100kb' }));

  app.get(HEALTH_PATH, async (_req, res) => {
    const up = await pingDb(db);
    const body: HealthResponse = { status: up ? 'ok' : 'degraded', db: up ? 'up' : 'down' };
    res.status(up ? 200 : 503).json(body);
  });

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
