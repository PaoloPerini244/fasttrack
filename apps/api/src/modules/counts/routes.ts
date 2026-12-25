import { approveCountSchema, countEntryInputSchema, countInputSchema } from '@fasttrack/shared';
import { Router, type Response } from 'express';
import type { Db } from '../../db/index.js';
import { authOf, requireAuth, requirePermission } from '../auth/middleware.js';
import { actorOf } from '../inventory/routes.js';
import { adjustLimitOf } from '../inventory/settings.js';
import { idParam } from '../params.js';
import {
  approveCount,
  cancelCount,
  countDetail,
  listCounts,
  recordEntry,
  startCount,
  submitCount,
} from './service.js';

const canApprove = (res: Response) => authOf(res).permissions.includes('counts.approve');

/** Inventario físico: lo inicia y aprueba el encargado o el dueño; cuenta cualquiera que escanea. */
export function countRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('stock.read');
  const scan = requirePermission('stock.scan');
  const approve = requirePermission('counts.approve');
  const detail = (res: Response, id: string) =>
    countDetail(db, actorOf(res), id, canApprove(res)).then((c) => res.json(c));

  router.get('/', read, async (_req, res) => {
    res.json(await listCounts(db, actorOf(res)));
  });

  router.post('/', approve, async (req, res) => {
    const id = await startCount(db, actorOf(res), countInputSchema.parse(req.body));
    res.status(201);
    await detail(res, id);
  });

  router.get('/:id', read, async (req, res) => {
    await detail(res, idParam(req.params.id, 'el conteo'));
  });

  router.post('/:id/entries', scan, async (req, res) => {
    const id = idParam(req.params.id, 'el conteo');
    await recordEntry(db, actorOf(res), id, countEntryInputSchema.parse(req.body));
    await detail(res, id);
  });

  router.post('/:id/submit', scan, async (req, res) => {
    const id = idParam(req.params.id, 'el conteo');
    await submitCount(db, actorOf(res), id);
    await detail(res, id);
  });

  router.post('/:id/approve', approve, async (req, res) => {
    const id = idParam(req.params.id, 'el conteo');
    const { idempotencyKey } = approveCountSchema.parse(req.body);
    const limit = await adjustLimitOf(db, authOf(res));
    await approveCount(db, actorOf(res), id, idempotencyKey, limit);
    await detail(res, id);
  });

  router.post('/:id/cancel', approve, async (req, res) => {
    const id = idParam(req.params.id, 'el conteo');
    await cancelCount(db, actorOf(res), id);
    await detail(res, id);
  });

  return router;
}
