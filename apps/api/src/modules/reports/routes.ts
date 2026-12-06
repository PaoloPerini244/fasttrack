import { dashboardQuerySchema } from '@fasttrack/shared';
import { Router } from 'express';
import type { Db } from '../../db/index.js';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { actorOf } from '../inventory/routes.js';
import { dashboard } from './queries.js';

/** Reportes de stock: el tablero lo ve cualquiera que pueda ver el stock. */
export function reportRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/dashboard', requirePermission('stock.read'), async (req, res) => {
    res.json(await dashboard(db, actorOf(res), dashboardQuerySchema.parse(req.query)));
  });

  return router;
}
