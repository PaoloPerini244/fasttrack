import { createHash, randomBytes } from 'node:crypto';
import { permissionsOf, type Permission, type Role } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';

export const SESSION_COOKIE = 'sid';
/** Sesión de un turno de trabajo largo: vence a las 12 horas y hay que volver a entrar. */
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Quién hace el pedido: usuario, negocio, rol y la sucursal a la que está atado (null = todas). */
export interface Auth {
  sessionId: string;
  userId: string;
  email: string;
  name: string;
  tenantId: string;
  tenantName: string;
  role: Role;
  branchId: string | null;
  permissions: readonly Permission[];
}

/** Token opaco de 256 bits para la cookie; en la base solo queda su SHA-256. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export async function createSession(
  db: Db,
  input: { userId: string; tenantId: string; ip: string | null; userAgent: string | null },
): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db
    .insertInto('sessions')
    .values({
      token_hash: hashToken(token),
      user_id: input.userId,
      tenant_id: input.tenantId,
      expires_at: expiresAt,
      ip: input.ip,
      user_agent: input.userAgent?.slice(0, 300) ?? null,
    })
    .execute();
  return { token, expiresAt };
}

/** La sesión vigente del token, si el usuario y su membresía siguen activos. */
export async function loadAuth(db: Db, token: string): Promise<Auth | undefined> {
  const row = await db
    .selectFrom('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .innerJoin('memberships as m', (j) =>
      j.onRef('m.user_id', '=', 's.user_id').onRef('m.tenant_id', '=', 's.tenant_id'),
    )
    .innerJoin('tenants as t', 't.id', 's.tenant_id')
    .select([
      's.id as sessionId',
      'u.id as userId',
      'u.email',
      'u.name',
      't.id as tenantId',
      't.name as tenantName',
      'm.role',
      'm.branch_id as branchId',
    ])
    .where('s.token_hash', '=', hashToken(token))
    .where('s.expires_at', '>', sql<Date>`now()`)
    .where('u.is_active', '=', true)
    .where('m.is_active', '=', true)
    .executeTakeFirst();
  return row && { ...row, permissions: permissionsOf(row.role) };
}

export async function deleteSession(db: Db, sessionId: string): Promise<void> {
  await db.deleteFrom('sessions').where('id', '=', sessionId).execute();
}

/** Cierra todas las sesiones de un usuario (al cambiarle el rol, la clave o desactivarlo). */
export async function deleteUserSessions(db: Db, userId: string): Promise<void> {
  await db.deleteFrom('sessions').where('user_id', '=', userId).execute();
}
