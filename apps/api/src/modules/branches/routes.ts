import {
  branchInputSchema,
  branchPatchSchema,
  locationInputSchema,
  locationPatchSchema,
  type Branch,
  type Location,
} from '@fasttrack/shared';
import { Router } from 'express';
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
import type { Auth } from '../auth/sessions.js';
import { idParam } from '../params.js';

const branchColumns = [
  'id',
  'code',
  'name',
  'address',
  'is_active as isActive',
  'allow_negative_stock as allowNegativeStock',
] as const;
const locationColumns = [
  'id',
  'branch_id as branchId',
  'code',
  'name',
  'kind',
  'is_active as isActive',
] as const;

async function findBranch(db: Db, auth: Auth, id: string): Promise<Branch> {
  assertBranchAccess(auth, id);
  const branch = await db
    .selectFrom('branches')
    .select(branchColumns)
    .where('tenant_id', '=', auth.tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  if (!branch) throw new AppError(404, 'not_found', 'No existe la sucursal');
  return branch;
}

/** Sucursales y sus ubicaciones. Quien está atado a una sucursal solo ve esa. */
export function branchRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/branches', requirePermission('branches.read'), async (_req, res) => {
    const auth = authOf(res);
    const branches: Branch[] = await db
      .selectFrom('branches')
      .select(branchColumns)
      .where('tenant_id', '=', auth.tenantId)
      .$call((q) => (auth.branchId === null ? q : q.where('id', '=', auth.branchId)))
      .orderBy('code')
      .execute();
    res.json(branches);
  });

  router.post('/branches', requirePermission('branches.manage'), async (req, res) => {
    const auth = authOf(res);
    const input = branchInputSchema.parse(req.body);
    const branch: Branch = await db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('branches')
        .values({
          tenant_id: auth.tenantId,
          code: input.code,
          name: input.name,
          address: input.address,
          is_active: input.isActive,
          allow_negative_stock: input.allowNegativeStock,
        })
        .returning(branchColumns)
        .executeTakeFirstOrThrow();
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'branch.create',
        entity: 'branch',
        entityId: row.id,
        data: input,
        ip: clientIp(req),
      });
      return row;
    });
    res.status(201).json(branch);
  });

  router.patch('/branches/:id', requirePermission('branches.manage'), async (req, res) => {
    const auth = authOf(res);
    const current = await findBranch(db, auth, idParam(req.params.id, 'la sucursal'));
    const input = branchPatchSchema.parse(req.body);
    const branch: Branch = await db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('branches')
        .set({
          ...(input.code !== undefined && { code: input.code }),
          ...(input.name !== undefined && { name: input.name }),
          ...(input.address !== undefined && { address: input.address }),
          ...(input.isActive !== undefined && { is_active: input.isActive }),
          ...(input.allowNegativeStock !== undefined && {
            allow_negative_stock: input.allowNegativeStock,
          }),
          updated_at: new Date(),
        })
        .where('tenant_id', '=', auth.tenantId)
        .where('id', '=', current.id)
        .returning(branchColumns)
        .executeTakeFirstOrThrow();
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'branch.update',
        entity: 'branch',
        entityId: row.id,
        data: input,
        ip: clientIp(req),
      });
      return row;
    });
    res.json(branch);
  });

  router.get('/branches/:id/locations', requirePermission('branches.read'), async (req, res) => {
    const auth = authOf(res);
    const branch = await findBranch(db, auth, idParam(req.params.id, 'la sucursal'));
    const locations: Location[] = await db
      .selectFrom('locations')
      .select(locationColumns)
      .where('tenant_id', '=', auth.tenantId)
      .where('branch_id', '=', branch.id)
      .orderBy('code')
      .execute();
    res.json(locations);
  });

  router.post('/branches/:id/locations', requirePermission('branches.manage'), async (req, res) => {
    const auth = authOf(res);
    const branch = await findBranch(db, auth, idParam(req.params.id, 'la sucursal'));
    const input = locationInputSchema.parse(req.body);
    const location: Location = await db.transaction().execute(async (trx) => {
      const row = await trx
        .insertInto('locations')
        .values({
          tenant_id: auth.tenantId,
          branch_id: branch.id,
          code: input.code,
          name: input.name,
          kind: input.kind,
          is_active: input.isActive,
        })
        .returning(locationColumns)
        .executeTakeFirstOrThrow();
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'location.create',
        entity: 'location',
        entityId: row.id,
        data: input,
        ip: clientIp(req),
      });
      return row;
    });
    res.status(201).json(location);
  });

  router.patch('/locations/:id', requirePermission('branches.manage'), async (req, res) => {
    const auth = authOf(res);
    const id = idParam(req.params.id, 'la ubicación');
    const input = locationPatchSchema.parse(req.body);
    const current = await db
      .selectFrom('locations')
      .select(['id', 'branch_id'])
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!current) throw new AppError(404, 'not_found', 'No existe la ubicación');
    assertBranchAccess(auth, current.branch_id);
    const location: Location = await db.transaction().execute(async (trx) => {
      const row = await trx
        .updateTable('locations')
        .set({
          ...(input.code !== undefined && { code: input.code }),
          ...(input.name !== undefined && { name: input.name }),
          ...(input.kind !== undefined && { kind: input.kind }),
          ...(input.isActive !== undefined && { is_active: input.isActive }),
          updated_at: new Date(),
        })
        .where('tenant_id', '=', auth.tenantId)
        .where('id', '=', id)
        .returning(locationColumns)
        .executeTakeFirstOrThrow();
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'location.update',
        entity: 'location',
        entityId: id,
        data: input,
        ip: clientIp(req),
      });
      return row;
    });
    res.json(location);
  });

  return router;
}
