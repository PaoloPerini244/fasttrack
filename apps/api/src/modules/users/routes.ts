import { createUserSchema, updateUserSchema, type User } from '@fasttrack/shared';
import { Router } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { audit } from '../audit.js';
import { authOf, clientIp, requireAuth, requirePermission } from '../auth/middleware.js';
import { hashPassword } from '../auth/passwords.js';
import { deleteUserSessions } from '../auth/sessions.js';
import { idParam } from '../params.js';

function listQuery(db: Db, tenantId: string) {
  return db
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select([
      'u.id',
      'u.email',
      'u.name',
      'm.role',
      'm.branch_id as branchId',
      'm.is_active as isActive',
    ])
    .where('m.tenant_id', '=', tenantId);
}

/** ABM de usuarios del negocio: solo con `users.manage` (el dueño). */
export function userRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db), requirePermission('users.manage'));

  router.get('/', async (_req, res) => {
    const users: User[] = await listQuery(db, authOf(res).tenantId).orderBy('u.name').execute();
    res.json(users);
  });

  router.post('/', async (req, res) => {
    const auth = authOf(res);
    const input = createUserSchema.parse(req.body);
    const exists = await db
      .selectFrom('users')
      .select('id')
      .where('email', '=', input.email)
      .executeTakeFirst();
    if (exists) throw new AppError(409, 'conflict', 'Ya existe un usuario con ese mail');
    const passwordHash = await hashPassword(input.password);

    const id = await db.transaction().execute(async (trx) => {
      const user = await trx
        .insertInto('users')
        .values({ email: input.email, name: input.name, password_hash: passwordHash })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('memberships')
        .values({
          tenant_id: auth.tenantId,
          user_id: user.id,
          role: input.role,
          branch_id: input.branchId,
        })
        .execute();
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'user.create',
        entity: 'user',
        entityId: user.id,
        data: { email: input.email, role: input.role, branchId: input.branchId },
        ip: clientIp(req),
      });
      return user.id;
    });

    const created: User = await listQuery(db, auth.tenantId)
      .where('u.id', '=', id)
      .executeTakeFirstOrThrow();
    res.status(201).json(created);
  });

  router.patch('/:id', async (req, res) => {
    const auth = authOf(res);
    const id = idParam(req.params.id, 'el usuario');
    const input = updateUserSchema.parse(req.body);
    const current = await listQuery(db, auth.tenantId).where('u.id', '=', id).executeTakeFirst();
    if (!current) throw new AppError(404, 'not_found', 'No existe el usuario');
    const touchesAccess =
      input.role !== undefined || input.branchId !== undefined || input.isActive !== undefined;
    if (id === auth.userId && touchesAccess) {
      throw new AppError(409, 'conflict', 'No podés cambiar tu propio rol, sucursal ni estado');
    }
    const role = input.role ?? current.role;
    const branchId = input.branchId === undefined ? current.branchId : input.branchId;
    if (role === 'owner' && branchId !== null) {
      throw new AppError(409, 'conflict', 'El dueño no se ata a una sucursal');
    }
    const passwordHash = input.password ? await hashPassword(input.password) : undefined;

    await db.transaction().execute(async (trx) => {
      if (input.name !== undefined || passwordHash) {
        await trx
          .updateTable('users')
          .set({
            ...(input.name !== undefined && { name: input.name }),
            ...(passwordHash && { password_hash: passwordHash }),
            updated_at: new Date(),
          })
          .where('id', '=', id)
          .execute();
      }
      const active = input.isActive ?? current.isActive;
      if (current.role === 'owner' && (role !== 'owner' || !active)) {
        // Dueños bloqueados: dos que se sacan a la vez no dejan el negocio sin ninguno.
        const owners = await trx
          .selectFrom('memberships')
          .select('user_id')
          .where('tenant_id', '=', auth.tenantId)
          .where('role', '=', 'owner')
          .where('is_active', '=', true)
          .orderBy('id')
          .forUpdate()
          .execute();
        if (!owners.some((o) => o.user_id !== id)) {
          throw new AppError(409, 'conflict', 'Tiene que quedar al menos un dueño activo');
        }
      }
      if (touchesAccess) {
        await trx
          .updateTable('memberships')
          .set({
            role,
            branch_id: branchId,
            ...(input.isActive !== undefined && { is_active: input.isActive }),
            updated_at: new Date(),
          })
          .where('tenant_id', '=', auth.tenantId)
          .where('user_id', '=', id)
          .execute();
      }
      // Cambió qué puede hacer o con qué clave entra: se cierran sus sesiones abiertas.
      if (touchesAccess || passwordHash) await deleteUserSessions(trx, id);
      // También lo conectado por MCP con la clave anterior (su token se renueva solo).
      if (passwordHash || input.isActive === false) {
        await trx
          .updateTable('oauth_tokens')
          .set({ revoked_at: new Date() })
          .where('user_id', '=', id)
          .where('revoked_at', 'is', null)
          .execute();
        await trx
          .updateTable('oauth_codes')
          .set({ used_at: new Date() })
          .where('user_id', '=', id)
          .where('used_at', 'is', null)
          .execute();
      }
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'user.update',
        entity: 'user',
        entityId: id,
        data: {
          ...(input.name !== undefined && { name: input.name }),
          ...(input.role !== undefined && { role: input.role }),
          ...(input.branchId !== undefined && { branchId: input.branchId }),
          ...(input.isActive !== undefined && { isActive: input.isActive }),
          ...(passwordHash && { password: 'cambiada' }),
        },
        ip: clientIp(req),
      });
    });

    const updated: User = await listQuery(db, auth.tenantId)
      .where('u.id', '=', id)
      .executeTakeFirstOrThrow();
    res.json(updated);
  });

  return router;
}
