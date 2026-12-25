import type { Permission } from '@fasttrack/shared';
import type { Request, RequestHandler, Response } from 'express';
import type { Db } from '../../db/index.js';
import { readCookie } from '../../http/cookies.js';
import { AppError } from '../../http/errors.js';
import { loadAuth, SESSION_COOKIE, type Auth } from './sessions.js';

/** Exige una sesión vigente y la deja en `res.locals.auth`. */
export function requireAuth(db: Db): RequestHandler {
  return async (req, res, next) => {
    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    const auth = token ? await loadAuth(db, token) : undefined;
    if (!auth) throw new AppError(401, 'unauthorized', 'Tenés que iniciar sesión');
    res.locals.auth = auth;
    next();
  };
}

export function authOf(res: Response): Auth {
  const auth = res.locals.auth as Auth | undefined;
  if (!auth) throw new Error('authOf sin requireAuth antes');
  return auth;
}

export function requirePermission(permission: Permission): RequestHandler {
  return (_req, res, next) => {
    if (!authOf(res).permissions.includes(permission)) {
      throw new AppError(403, 'forbidden', 'Tu rol no permite esta acción');
    }
    next();
  };
}

/** ¿Puede ver o tocar esta sucursal? Fuera de su sucursal responde 404, como si no existiera. */
export function assertBranchAccess(auth: Auth, branchId: string): void {
  if (auth.branchId !== null && auth.branchId !== branchId) {
    throw new AppError(404, 'not_found', 'No existe la sucursal');
  }
}

export const clientIp = (req: Request): string | null => req.ip ?? null;
