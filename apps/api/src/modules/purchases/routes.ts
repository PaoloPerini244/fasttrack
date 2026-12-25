import {
  confirmDraftSchema,
  purchaseOrderInputSchema,
  purchaseQuerySchema,
  receiptInputSchema,
} from '@fasttrack/shared';
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { actorOf } from '../inventory/routes.js';
import { idParam } from '../params.js';
import { confirmDraft, discardDraft, listSupplierReceipts } from '../supplier-receipts/service.js';
import { createOrder, finishOrder, listOrders, orderDetail, receiveOrder } from './service.js';

/** Órdenes de compra y sus recepciones. */
export function purchaseRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('stock.read');
  const receive = requirePermission('stock.receive');

  router.get('/orders', read, async (req, res) => {
    const { status } = purchaseQuerySchema.parse(req.query);
    res.json(await listOrders(db, actorOf(res), status));
  });

  router.post('/orders', receive, async (req, res) => {
    const actor = actorOf(res);
    const id = await createOrder(db, actor, purchaseOrderInputSchema.parse(req.body));
    res.status(201).json(await orderDetail(db, actor, id));
  });

  router.get('/orders/:id', read, async (req, res) => {
    res.json(await orderDetail(db, actorOf(res), idParam(req.params.id, 'la orden')));
  });

  router.post('/orders/:id/receipts', receive, async (req, res) => {
    const id = idParam(req.params.id, 'la orden');
    const result = await receiveOrder(db, actorOf(res), id, receiptInputSchema.parse(req.body));
    res.status(result.replayed ? 200 : 201).json(result);
  });

  for (const action of ['close', 'cancel'] as const) {
    router.post(`/orders/:id/${action}`, receive, async (req, res) => {
      const id = idParam(req.params.id, 'la orden');
      await finishOrder(db, actorOf(res), id, action);
      res.json(await orderDetail(db, actorOf(res), id));
    });
  }

  // Recepciones que llegaron por mensaje del proveedor: las registradas y los borradores.
  router.get('/supplier-receipts', read, async (req, res) => {
    const { status } = z
      .object({ status: z.enum(['registered', 'draft', 'confirmed', 'discarded']).optional() })
      .parse(req.query);
    res.json(await listSupplierReceipts(db, actorOf(res), status));
  });

  router.post('/supplier-receipts/:id/confirm', receive, async (req, res) => {
    const id = idParam(req.params.id, 'el borrador');
    res.json(await confirmDraft(db, actorOf(res), id, confirmDraftSchema.parse(req.body)));
  });

  router.post('/supplier-receipts/:id/discard', receive, async (req, res) => {
    await discardDraft(db, actorOf(res), idParam(req.params.id, 'el borrador'));
    res.status(204).end();
  });

  return router;
}
