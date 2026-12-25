import { z } from 'zod';
import {
  DEMO_ACCESS_PATH,
  DEMO_BUSINESS_VIEW_PATH,
  DEMO_CATALOG_PATH,
  DEMO_CHAT_PATH,
  HEALTH_PATH,
  type HealthResponse,
} from '@fasttrack/shared';
import { timingSafeEqual } from 'node:crypto';
import express, { type Express } from 'express';

import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { pingDb, type Db } from '../db/index.js';
import { authRoutes } from '../modules/auth/routes.js';
import { branchRoutes } from '../modules/branches/routes.js';
import { CATALOG_IMPORT_PATH, catalogRoutes } from '../modules/catalog/routes.js';
import { countRoutes } from '../modules/counts/routes.js';
import { demoBusinessViewRoutes } from '../modules/demo-chat/business-view.js';
import { demoCatalogRoutes } from '../modules/demo-chat/catalog.js';
import { demoAccessRoutes, demoChatRoutes } from '../modules/demo-chat/routes.js';
import type { DemoChatDeps } from '../modules/demo-chat/service.js';
import { inventoryRoutes } from '../modules/inventory/routes.js';
import { mcpRoutes } from '../modules/mcp/server.js';
import { reservationRoutes } from '../modules/orders/reservation-routes.js';
import { orderRoutes } from '../modules/orders/routes.js';
import { purchaseRoutes } from '../modules/purchases/routes.js';
import {
  demoMailUnsubscribeRoutes,
  replenishmentRoutes,
  type DemoMailDeps,
} from '../modules/replenishment/routes.js';
import {
  integrationAdminRoutes,
  POS_API_PATH,
  posRoutes,
  type RawBodyRequest,
} from '../modules/integrations/routes.js';
import { reportRoutes } from '../modules/reports/routes.js';
import { userRoutes } from '../modules/users/routes.js';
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
  /** Comprobantes de pago (S3; en memoria si no hay credenciales). */
  /**
   * Secreto compartido con el Worker de Cloudflare: con él, solo se atiende lo que pasa por el
   * Worker (salvo /health) y se toma la IP real del cliente; habilita las rutas /internal.
   */
  internalSecret?: string;
  /** Clave maestra de los secretos de firma de las integraciones de caja (sin ella, 503). */
  integrationsKey?: string;
  /** Chat público «Probá el bot» (sin LLM, responde 503). */
  demoChat?: DemoChatDeps;
  /** Negocio del catálogo público de la demo (sin él, responde 503). */
  demoTenantSlug?: string;
  /** Mail del usuario de solo lectura de la demo pública. */
  demoViewerEmail?: string;
  /** Corrida de la reposición (solo con el worker en este proceso): POST /internal/replenishment/run. */
  runReplenishment?: (force: boolean) => Promise<unknown>;
  /** «Probalo con tu mail» de la demo (solo con el worker en este proceso). */
  sendDemoMail?: DemoMailDeps['send'];
  /** Commit desplegado, para /health. */
  version?: string;
}

function sameSecret(given: string | undefined, expected: string): boolean {
  const a = Buffer.from(given ?? '');
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function createApp({
  db,
  logger,
  integrationsKey,
  limitStore,
  secureCookies = false,
  publicUrl = 'http://localhost:3000',
  internalSecret,
  demoViewerEmail,
  demoChat: demoChatDeps,
  demoTenantSlug,
  runReplenishment: runReplenishmentNow,
  sendDemoMail,
  version,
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
  if (internalSecret) {
    app.use((req, _res, next) => {
      if (req.path === HEALTH_PATH) {
        next();
        return;
      }
      if (!sameSecret(req.get('x-proxy-secret'), internalSecret)) {
        throw new AppError(403, 'forbidden', 'Entrá por la dirección pública');
      }
      const ip = req.get('x-client-ip');
      // Lo que entra por el Worker es público (viene con la marca o con la IP del cliente): las
      // rutas /internal no existen para eso. Express no distingue mayúsculas; acá tampoco.
      if (
        /^\/+internal(\/|$)/i.test(req.path) &&
        (ip !== undefined || req.get('x-proxy-public') !== undefined)
      ) {
        throw new AppError(404, 'not_found', `No existe ${req.method} ${req.path}`);
      }
      if (ip) Object.defineProperty(req, 'ip', { value: ip });
      next();
    });
  }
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
  // La caja firma el cuerpo: se guardan los bytes tal como llegaron para verificar el HMAC.
  app.use(
    POS_API_PATH,
    express.json({
      limit: '100kb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf;
      },
    }),
  );
  app.use(express.json({ limit: '100kb' }));

  app.get(HEALTH_PATH, async (_req, res) => {
    const up = await pingDb(db);
    const body: HealthResponse = {
      status: up ? 'ok' : 'degraded',
      db: up ? 'up' : 'down',
      ...(version ? { version } : {}),
    };
    res.status(up ? 200 : 503).json(body);
  });

  app.use(
    '/v1/auth',
    authRoutes(db, {
      secureCookies,
      ...(demoViewerEmail ? { demoViewerEmail } : {}),
      ...(demoTenantSlug ? { demoTenantSlug } : {}),
    }),
  );
  app.use(DEMO_ACCESS_PATH, demoAccessRoutes(db, demoTenantSlug));
  app.use(DEMO_CHAT_PATH, demoChatRoutes(demoChatDeps));
  app.use(DEMO_CATALOG_PATH, demoCatalogRoutes(db, demoTenantSlug));
  app.use(DEMO_BUSINESS_VIEW_PATH, demoBusinessViewRoutes(db, demoTenantSlug));
  // Baja de los mails de la demo: sin sesión, antes de las rutas de /v1 que la piden.
  app.use('/v1/demo/mail', demoMailUnsubscribeRoutes(db));
  app.use('/v1/users', userRoutes(db));
  // Antes de `/v1` (sucursales exige sesión en todo `/v1`): la caja entra con clave y firma.
  app.use(POS_API_PATH, posRoutes(db, integrationsKey));
  app.use('/v1/integrations', integrationAdminRoutes(db, integrationsKey));
  app.use('/v1', branchRoutes(db));
  app.use('/v1/catalog', catalogRoutes(db));
  app.use('/v1/stock', inventoryRoutes(db));
  app.use('/v1/purchases', purchaseRoutes(db));
  app.use('/v1/counts', countRoutes(db));
  app.use('/v1/reports', reportRoutes(db));
  app.use('/v1/orders', orderRoutes(db));
  app.use('/v1/reservations', reservationRoutes(db));
  app.use(
    '/v1/replenishment',
    replenishmentRoutes(
      db,
      demoTenantSlug
        ? { tenantSlug: demoTenantSlug, ...(sendDemoMail ? { send: sendDemoMail } : {}) }
        : undefined,
    ),
  );
  // Correr la reposición a mano: solo detrás del Worker (el secreto ya se exigió arriba).
  if (internalSecret && runReplenishmentNow) {
    app.post('/internal/replenishment/run', async (req, res) => {
      const { force } = z.object({ force: z.boolean().default(false) }).parse(req.body ?? {});
      res.json({ results: await runReplenishmentNow(force) });
    });
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
