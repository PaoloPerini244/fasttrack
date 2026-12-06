import { loginSchema, type Me } from '@fasttrack/shared';
import { Router, type Response } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byBodyEmailAndIp, byIp, limitStoreOf, rateLimit } from '../../http/rate-limit.js';
import { audit } from '../audit.js';
import { authOf, clientIp, requireAuth } from './middleware.js';
import { dummyHash, verifyPassword } from './passwords.js';
import {
  createSession,
  deleteSession,
  loadAuth,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  type Auth,
} from './sessions.js';

const WINDOW_MS = 15 * 60 * 1000;
/** Fallos seguidos por cuenta e IP antes de frenar; entrar bien los borra. */
export const MAX_LOGIN_FAILURES = 5;

const badCredentials = () => new AppError(401, 'unauthorized', 'Mail o contraseña incorrectos');

export function toMe(auth: Auth): Me {
  return {
    user: { id: auth.userId, email: auth.email, name: auth.name },
    tenant: { id: auth.tenantId, name: auth.tenantName },
    role: auth.role,
    branchId: auth.branchId,
    permissions: [...auth.permissions],
  };
}

export function authRoutes(db: Db, { secureCookies }: { secureCookies: boolean }): Router {
  const router = Router();
  const cookieOptions = {
    httpOnly: true,
    secure: secureCookies,
    sameSite: 'strict' as const,
    path: '/',
  };
  const clearCookie = (res: Response) => res.clearCookie(SESSION_COOKIE, cookieOptions);

  router.post(
    '/login',
    rateLimit('login-ip', { limit: 50, windowMs: WINDOW_MS }, byIp),
    async (req, res) => {
      const { email, password } = loginSchema.parse(req.body);
      const store = limitStoreOf(req);
      const failKey = `login-fail|${byBodyEmailAndIp(req) ?? email}`;
      if ((await store.count(failKey)) >= MAX_LOGIN_FAILURES) {
        throw new AppError(
          429,
          'rate_limited',
          'Demasiados intentos. Probá de nuevo en 15 minutos.',
        );
      }

      const user = await db
        .selectFrom('users')
        .select(['id', 'password_hash', 'is_active'])
        .where('email', '=', email)
        .executeTakeFirst();
      // Con mail inexistente se verifica igual contra un hash falso: misma demora, sin pistas.
      const ok = await verifyPassword(user?.password_hash ?? (await dummyHash), password);
      const membership =
        user && ok && user.is_active
          ? await db
              .selectFrom('memberships')
              .select(['tenant_id'])
              .where('user_id', '=', user.id)
              .where('is_active', '=', true)
              .orderBy('created_at')
              .executeTakeFirst()
          : undefined;
      if (!user || !membership) {
        await store.hit(failKey, WINDOW_MS, true);
        throw badCredentials();
      }
      await store.reset(failKey);

      const { token } = await createSession(db, {
        userId: user.id,
        tenantId: membership.tenant_id,
        ip: clientIp(req),
        userAgent: req.get('user-agent') ?? null,
      });
      await audit(db, {
        tenantId: membership.tenant_id,
        actorUserId: user.id,
        action: 'auth.login',
        entity: 'user',
        entityId: user.id,
        ip: clientIp(req),
      });
      res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL_MS });
      const auth = await loadAuth(db, token);
      if (!auth) throw badCredentials();
      res.json(toMe(auth));
    },
  );

  router.get('/me', requireAuth(db), (_req, res) => {
    res.json(toMe(authOf(res)));
  });

  router.post('/logout', requireAuth(db), async (_req, res) => {
    await deleteSession(db, authOf(res).sessionId);
    clearCookie(res);
    res.status(204).end();
  });

  return router;
}
