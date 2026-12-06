import { HEALTH_PATH, WHATSAPP_WEBHOOK_PATH, type HealthResponse } from '@fasttrack/shared';
import express, { type Express } from 'express';

import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { pingDb, type Db } from '../db/index.js';
import { authRoutes } from '../modules/auth/routes.js';
import { branchRoutes } from '../modules/branches/routes.js';
import { CATALOG_IMPORT_PATH, catalogRoutes } from '../modules/catalog/routes.js';
import { countRoutes } from '../modules/counts/routes.js';
import { inventoryRoutes } from '../modules/inventory/routes.js';
import { mcpRoutes } from '../modules/mcp/server.js';
import { createMemoryStorage, type FileStorage } from '../modules/files/storage.js';
import { orderRoutes } from '../modules/orders/routes.js';
import { purchaseRoutes } from '../modules/purchases/routes.js';
import { reportRoutes } from '../modules/reports/routes.js';
import { userRoutes } from '../modules/users/routes.js';
import {
  whatsappWebhookRoutes,
  type Ingest,
  type WebhookDeps,
} from '../modules/whatsapp/routes.js';
import { AppError, errorHandler, notFound } from './errors.js';
import { createPgLimitStore, type LimitStore } from './rate-limit.js';

export interface AppDeps {
  db: Db;
  /** Dirección pública de la API (emisor de OAuth del MCP). */
  publicUrl?: string;
  logger: Logger;
  /** Dónde se cuentan los intentos (Postgres por defecto; en memoria en los tests unitarios). */
  limitStore?: LimitStore;
  /** Cookie `Secure` (en producción, siempre). */
  secureCookies?: boolean;
  /** Webhook de WhatsApp (sin esto responde 503). */
  whatsapp?: WebhookDeps;
  /** Reemplaza la ingesta del webhook (tests unitarios). */
  whatsappIngest?: Ingest;
  /** Comprobantes de pago (S3; en memoria si no hay credenciales). */
  storage?: FileStorage;
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createApp({
  db,
  logger,
  limitStore,
  secureCookies = false,
  whatsapp,
  whatsappIngest,
  publicUrl = 'http://localhost:3000',
  storage = createMemoryStorage(),
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.locals.limitStore = limitStore ?? createPgLimitStore(db);
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    next();
  });
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === HEALTH_PATH } }));
  // Webhook de Meta: antes del parser JSON (la firma va sobre el cuerpo crudo) y sin sesión.
  app.use(WHATSAPP_WEBHOOK_PATH, whatsappWebhookRoutes(db, whatsapp, whatsappIngest));
  // MCP con OAuth: los endpoints de OAuth reciben formularios (estándar) y el login es una página
  // propia; van antes de la regla de «solo JSON» del panel y no usan su cookie.
  app.use(mcpRoutes(db, publicUrl));
  // CSRF: además de la cookie SameSite=Strict, todo cambio viaja como JSON (un formulario de otro
  // sitio no puede mandar ese Content-Type sin un preflight que la API no habilita).
  app.use((req, _res, next) => {
    if (UNSAFE_METHODS.has(req.method) && !req.is('application/json')) {
      throw new AppError(415, 'validation_error', 'Los cambios se mandan como JSON');
    }
    next();
  });
  // El CSV del catálogo viaja como texto dentro del JSON: esa ruta acepta hasta 6 MB.
  app.use(CATALOG_IMPORT_PATH, express.json({ limit: '6mb' }));
  app.use(express.json({ limit: '100kb' }));

  app.get(HEALTH_PATH, async (_req, res) => {
    const up = await pingDb(db);
    const body: HealthResponse = { status: up ? 'ok' : 'degraded', db: up ? 'up' : 'down' };
    res.status(up ? 200 : 503).json(body);
  });

  app.use('/v1/auth', authRoutes(db, { secureCookies }));
  app.use('/v1/users', userRoutes(db));
  app.use('/v1', branchRoutes(db));
  app.use('/v1/catalog', catalogRoutes(db));
  app.use('/v1/stock', inventoryRoutes(db));
  app.use('/v1/purchases', purchaseRoutes(db));
  app.use('/v1/counts', countRoutes(db));
  app.use('/v1/reports', reportRoutes(db));
  app.use('/v1/orders', orderRoutes(db, storage));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
