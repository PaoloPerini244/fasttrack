import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { authOf, requireAuth, requirePermission } from '../auth/middleware.js';
import type { FileStorage } from '../files/storage.js';
import { actorOf } from '../inventory/routes.js';
import { idParam } from '../params.js';
import {
  advanceOrder,
  approvePayment,
  cancelByBusiness,
  deliverOrder,
  listOrders,
  orderDetail,
  rejectPayment,
} from './lifecycle.js';

const reasonSchema = z.object({ reason: z.string().trim().min(3).max(200) });

/** Pedidos del bot en el panel: comprobantes, estados, entrega y cancelación. */
export function orderRoutes(db: Db, storage: FileStorage): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('orders.read');
  const manage = requirePermission('orders.manage');
  const canManage = (res: Parameters<typeof authOf>[0]) =>
    authOf(res).permissions.includes('orders.manage');
  const detail = (res: Parameters<typeof authOf>[0], id: string) =>
    orderDetail(db, actorOf(res), storage, id, canManage(res));

  router.get('/', read, async (req, res) => {
    const { view } = z
      .object({ view: z.enum(['open', 'closed']).default('open') })
      .parse(req.query);
    res.json(await listOrders(db, actorOf(res), { open: view === 'open' }));
  });

  router.get('/:id', read, async (req, res) => {
    res.json(await detail(res, idParam(req.params.id, 'el pedido')));
  });

  router.post('/:id/receipts/:receiptId/approve', manage, async (req, res) => {
    const id = idParam(req.params.id, 'el pedido');
    await approvePayment(db, actorOf(res), id, idParam(req.params.receiptId, 'el comprobante'));
    res.json(await detail(res, id));
  });

  router.post('/:id/receipts/:receiptId/reject', manage, async (req, res) => {
    const id = idParam(req.params.id, 'el pedido');
    const { reason } = reasonSchema.parse(req.body);
    await rejectPayment(
      db,
      actorOf(res),
      id,
      idParam(req.params.receiptId, 'el comprobante'),
      reason,
    );
    res.json(await detail(res, id));
  });

  for (const to of ['preparing', 'on_the_way'] as const) {
    router.post(`/:id/${to === 'preparing' ? 'prepare' : 'dispatch'}`, manage, async (req, res) => {
      const id = idParam(req.params.id, 'el pedido');
      await advanceOrder(db, actorOf(res), id, to);
      res.json(await detail(res, id));
    });
  }

  router.post('/:id/deliver', manage, async (req, res) => {
    const id = idParam(req.params.id, 'el pedido');
    await deliverOrder(db, actorOf(res), id);
    res.json(await detail(res, id));
  });

  router.post('/:id/cancel', manage, async (req, res) => {
    const id = idParam(req.params.id, 'el pedido');
    const { reason } = reasonSchema.parse(req.body);
    await cancelByBusiness(db, actorOf(res), id, reason);
    res.json(await detail(res, id));
  });

  return router;
}
