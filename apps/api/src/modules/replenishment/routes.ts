import {
  demoMailRequestSchema,
  demoMailUnsubscribeSchema,
  replenishmentExcludeSchema,
  replenishmentSettingsInputSchema,
  type DemoMailResult,
} from '@fasttrack/shared';
import { Router, type RequestHandler } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { clientIp, requireAuth, requirePermission } from '../auth/middleware.js';
import { actorOf } from '../inventory/routes.js';
import { idParam } from '../params.js';
import {
  getSettings,
  listHistory,
  listItems,
  removeDemoRecipient,
  saveSettings,
  setExcluded,
} from './service.js';

const HOUR = 60 * 60 * 1000;

/** Envío inmediato de la demo (necesita la cola: solo con el worker en este proceso). */
export interface DemoMailDeps {
  tenantSlug: string;
  send?: (input: { tenantId: string; email: string; ip: string | null }) => Promise<DemoMailResult>;
}

async function isDemoTenant(db: Db, tenantId: string, demo: DemoMailDeps | undefined) {
  if (!demo) return false;
  const row = await db
    .selectFrom('tenants')
    .select('slug')
    .where('id', '=', tenantId)
    .executeTakeFirst();
  return row?.slug === demo.tenantSlug;
}

/** Pantalla Reposición: frecuencia (solo el dueño), lo acumulado y el historial. */
export function replenishmentRoutes(db: Db, demo?: DemoMailDeps): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('stock.read');
  const manage = requirePermission('replenishment.manage');
  const onlyDemo: RequestHandler = async (_req, res, next) => {
    if (!(await isDemoTenant(db, actorOf(res).tenantId, demo))) {
      throw new AppError(404, 'not_found', 'Solo en la demo');
    }
    next();
  };

  router.get('/settings', read, async (_req, res) => {
    const { tenantId } = actorOf(res);
    res.json({
      ...(await getSettings(db, tenantId)),
      demoMail: await isDemoTenant(db, tenantId, demo),
    });
  });

  // «Probalo con tu mail»: también para el visitante de solo lectura (texto fijo, solo elige a quién).
  router.post(
    '/demo-mail',
    read,
    onlyDemo,
    rateLimit('demo-mail-ip', { limit: 3, windowMs: HOUR }, byIp),
    async (req, res) => {
      if (!demo?.send)
        throw new AppError(503, 'not_configured', 'Los mails de la demo no están activos');
      const { email } = demoMailRequestSchema.parse(req.body);
      res.json(await demo.send({ tenantId: actorOf(res).tenantId, email, ip: clientIp(req) }));
    },
  );

  router.put('/settings', manage, async (req, res) => {
    const data = replenishmentSettingsInputSchema.parse(req.body);
    res.json(await saveSettings(db, actorOf(res).tenantId, data));
  });

  router.get('/items', read, async (_req, res) => {
    res.json(await listItems(db, actorOf(res)));
  });

  router.post('/items/:id/exclude', manage, async (req, res) => {
    const { excluded } = replenishmentExcludeSchema.parse(req.body);
    await setExcluded(db, actorOf(res), idParam(req.params.id, 'ese producto'), excluded);
    res.status(204).end();
  });

  router.get('/orders', read, async (_req, res) => {
    res.json(await listHistory(db, actorOf(res)));
  });

  return router;
}

/** Baja de un visitante de la demo, sin sesión: la usan la tarjeta y el enlace del mail. */
export function demoMailUnsubscribeRoutes(db: Db): Router {
  const router = Router();
  router.post(
    '/unsubscribe',
    rateLimit('demo-mail-unsubscribe-ip', { limit: 30, windowMs: HOUR }, byIp),
    async (req, res) => {
      const { token } = demoMailUnsubscribeSchema.parse(req.body);
      await removeDemoRecipient(db, token);
      res.status(204).end();
    },
  );
  return router;
}
