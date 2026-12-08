import {
  orderReasonSchema,
  pickupBodySchema,
  reservationDays,
  reservationListQuerySchema,
  scheduleBodySchema,
} from '@fasttrack/shared';
import { Router } from 'express';
import type { Db } from '../../db/index.js';
import { requireAuth, requirePermission } from '../auth/middleware.js';
import { actorOf } from '../inventory/routes.js';
import { idParam } from '../params.js';
import {
  extendReservation,
  listReservations,
  pickupReservation,
  reactivateReservation,
  releaseReservation,
  reservationById,
  reservationsSummary,
} from './reservations.js';
import { reservationSettings } from './service.js';

/** Página Reservados: ver con `orders.read`; Retirado, Extender, Reactivar y Liberar con `orders.manage`. */
export function reservationRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('orders.read');
  const manage = requirePermission('orders.manage');

  router.get('/', read, async (req, res) => {
    res.json(await listReservations(db, actorOf(res), reservationListQuerySchema.parse(req.query)));
  });

  router.get('/summary', read, async (_req, res) => {
    res.json(await reservationsSummary(db, actorOf(res)));
  });

  /** Días válidos para Extender o Reactivar (los mismos que ofrece el bot). */
  router.get('/days', read, async (_req, res) => {
    const settings = await reservationSettings(db, actorOf(res).tenantId);
    res.json(reservationDays(new Date(), settings));
  });

  router.get('/:id', read, async (req, res) => {
    res.json(await reservationById(db, actorOf(res), idParam(req.params.id, 'la reserva')));
  });

  router.post('/:id/pickup', manage, async (req, res) => {
    const id = idParam(req.params.id, 'la reserva');
    const { lines } = pickupBodySchema.parse(req.body ?? {});
    await pickupReservation(db, actorOf(res), id, lines);
    res.json(await reservationById(db, actorOf(res), id));
  });

  router.post('/:id/extend', manage, async (req, res) => {
    const id = idParam(req.params.id, 'la reserva');
    const { scheduledFor } = scheduleBodySchema.parse(req.body);
    await extendReservation(db, actorOf(res), id, scheduledFor);
    res.json(await reservationById(db, actorOf(res), id));
  });

  router.post('/:id/reactivate', manage, async (req, res) => {
    const id = idParam(req.params.id, 'la reserva');
    const { scheduledFor } = scheduleBodySchema.parse(req.body);
    await reactivateReservation(db, actorOf(res), id, scheduledFor);
    res.json(await reservationById(db, actorOf(res), id));
  });

  router.post('/:id/release', manage, async (req, res) => {
    const id = idParam(req.params.id, 'la reserva');
    const { reason } = orderReasonSchema.parse(req.body);
    await releaseReservation(db, actorOf(res), id, reason);
    res.json(await reservationById(db, actorOf(res), id));
  });

  return router;
}
