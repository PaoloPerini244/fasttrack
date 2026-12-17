import { replenishmentExcludeSchema, replenishmentSettingsInputSchema } from '@fasttrack/shared';
import { Router } from 'express';
import type { Db } from '../../db/index.js';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { actorOf } from '../inventory/routes.js';
import { idParam } from '../params.js';
import { getSettings, listHistory, listItems, saveSettings, setExcluded } from './service.js';

/** Pantalla Reposición: frecuencia (solo el dueño), lo acumulado y el historial. */
export function replenishmentRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('stock.read');
  const manage = requirePermission('replenishment.manage');

  router.get('/settings', read, async (_req, res) => {
    res.json(await getSettings(db, actorOf(res).tenantId));
  });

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
