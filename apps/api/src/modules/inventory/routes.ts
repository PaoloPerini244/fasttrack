import {
  balanceQuerySchema,
  kardexQuerySchema,
  MOVEMENT_PERMISSION,
  movementInputSchema,
  productBranchSettingsInputSchema,
  reverseInputSchema,
  stockSettingsSchema,
  transferInputSchema,
  transferReceiveSchema,
  type OperationResult,
} from '@fasttrack/shared';
import { Router, type Response } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { audit } from '../audit.js';
import {
  assertBranchAccess,
  authOf,
  clientIp,
  requireAuth,
  requirePermission,
} from '../auth/middleware.js';
import { idParam } from '../params.js';
import { adjustLimitOf, stockSettings } from './settings.js';
import { kardex, listBalances, listTransfers, productSettings } from './queries.js';
import {
  receiveTransfer,
  recordMovement,
  reverseOperation,
  sendTransfer,
  type Actor,
} from './service.js';

export const actorOf = (res: Response): Actor => {
  const auth = authOf(res);
  return { tenantId: auth.tenantId, userId: auth.userId, branchId: auth.branchId };
};

/** 201 si se hizo ahora; 200 si la clave ya se había usado (reintento). */
const sendResult = (res: Response, result: OperationResult) =>
  res.status(result.replayed ? 200 : 201).json(result);

/** Stock: saldos, kardex, movimientos, transferencias, contramovimientos y mínimos por sucursal. */
export function inventoryRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('stock.read');

  router.get('/locations', read, async (_req, res) => {
    const actor = actorOf(res);
    const rows = await db
      .selectFrom('locations as l')
      .innerJoin('branches as b', 'b.id', 'l.branch_id')
      .select([
        'l.id',
        'l.branch_id as branchId',
        'b.name as branchName',
        'l.name',
        'b.allow_negative_stock as allowNegativeStock',
      ])
      .where('l.tenant_id', '=', actor.tenantId)
      .where('l.is_active', '=', true)
      .where('b.is_active', '=', true)
      .orderBy('b.name')
      .orderBy('l.name')
      .execute();
    // Destinos de transferencia: todas; para operar, solo las de su sucursal (lo marca `own`).
    res.json(
      rows.map((r) => ({ ...r, own: actor.branchId === null || r.branchId === actor.branchId })),
    );
  });

  router.get('/balances', read, async (req, res) => {
    res.json(await listBalances(db, actorOf(res), balanceQuerySchema.parse(req.query)));
  });

  router.get('/products/:id/kardex', read, async (req, res) => {
    const id = idParam(req.params.id, 'el producto');
    res.json(await kardex(db, actorOf(res), id, kardexQuerySchema.parse(req.query)));
  });

  router.post('/movements', async (req, res) => {
    const input = movementInputSchema.parse(req.body);
    if (!authOf(res).permissions.includes(MOVEMENT_PERMISSION[input.type])) {
      throw new AppError(403, 'forbidden', 'Tu rol no permite esta acción');
    }
    // El encargado ajusta hasta su umbral; más arriba, el dueño.
    const maxValue =
      input.type === 'ADJUSTMENT' ? await adjustLimitOf(db, authOf(res)) : undefined;
    sendResult(
      res,
      await recordMovement(db, actorOf(res), input, maxValue === undefined ? {} : { maxValue }),
    );
  });

  router.get('/settings', read, async (_req, res) => {
    res.json(await stockSettings(db, authOf(res).tenantId));
  });

  router.put('/settings', async (req, res) => {
    const auth = authOf(res);
    if (auth.role !== 'owner') {
      throw new AppError(403, 'forbidden', 'Los umbrales los cambia el dueño');
    }
    const input = stockSettingsSchema.parse(req.body);
    await db
      .updateTable('tenants')
      .set({
        count_recount_quantity: input.recountQuantity,
        count_recount_value: input.recountValue,
        manager_adjust_limit: input.managerAdjustLimit,
        updated_at: new Date(),
      })
      .where('id', '=', auth.tenantId)
      .execute();
    await audit(db, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'stock.settings',
      entity: 'stock',
      data: input,
      ip: clientIp(req),
    });
    res.json(await stockSettings(db, auth.tenantId));
  });

  router.get('/transfers', read, async (req, res) => {
    const { status } = z
      .object({ status: z.enum(['in_transit', 'received', 'cancelled']).optional() })
      .parse(req.query);
    res.json(await listTransfers(db, actorOf(res), status));
  });

  router.post('/transfers', requirePermission('stock.transfer'), async (req, res) => {
    sendResult(res, await sendTransfer(db, actorOf(res), transferInputSchema.parse(req.body)));
  });

  router.post('/transfers/:id/receive', requirePermission('stock.transfer'), async (req, res) => {
    const id = idParam(req.params.id, 'la transferencia');
    sendResult(
      res,
      await receiveTransfer(db, actorOf(res), id, transferReceiveSchema.parse(req.body)),
    );
  });

  router.post('/operations/:id/reverse', requirePermission('stock.adjust'), async (req, res) => {
    const id = idParam(req.params.id, 'la operación');
    sendResult(
      res,
      await reverseOperation(db, actorOf(res), id, reverseInputSchema.parse(req.body)),
    );
  });

  router.get('/products/:id/settings', read, async (req, res) => {
    res.json(await productSettings(db, actorOf(res), idParam(req.params.id, 'el producto')));
  });

  router.put(
    '/products/:id/settings/:branchId',
    requirePermission('stock.adjust'),
    async (req, res) => {
      const auth = authOf(res);
      const productId = idParam(req.params.id, 'el producto');
      const branchId = idParam(req.params.branchId, 'la sucursal');
      assertBranchAccess(auth, branchId);
      const input = productBranchSettingsInputSchema.parse(req.body);
      const values = {
        min_stock: input.minStock,
        reorder_point: input.reorderPoint,
        max_stock: input.maxStock,
        is_active: input.isActive,
        updated_at: new Date(),
      };
      // Las FK compuestas devuelven 422 si el producto o la sucursal no son de este negocio.
      const row = await db
        .insertInto('product_branch_settings')
        .values({ tenant_id: auth.tenantId, product_id: productId, branch_id: branchId, ...values })
        .onConflict((oc) =>
          oc.columns(['tenant_id', 'product_id', 'branch_id']).doUpdateSet(values),
        )
        .returning([
          'product_id as productId',
          'branch_id as branchId',
          sql<string | null>`min_stock::text`.as('minStock'),
          sql<string | null>`reorder_point::text`.as('reorderPoint'),
          sql<string | null>`max_stock::text`.as('maxStock'),
          'is_active as isActive',
        ])
        .executeTakeFirstOrThrow();
      res.json(row);
    },
  );

  return router;
}
