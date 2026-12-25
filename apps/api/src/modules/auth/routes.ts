import { loginSchema, signupSchema, type Me } from '@fasttrack/shared';
import { Router, type Response } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byBodyEmailAndIp, byIp, limitStoreOf, rateLimit } from '../../http/rate-limit.js';
import { audit } from '../audit.js';
import { checkDemoInvite, demoTenantId } from '../demo-chat/invites.js';
import { authOf, clientIp, requireAuth } from './middleware.js';
import { dummyHash, hashPassword, verifyPassword } from './passwords.js';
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

export function authRoutes(
  db: Db,
  {
    secureCookies,
    demoViewerEmail,
    demoTenantSlug,
  }: { secureCookies: boolean; demoViewerEmail?: string; demoTenantSlug?: string },
): Router {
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

  // Demo pública: entra sin contraseña como el usuario de solo lectura (rol `viewer`). Sin
  // DEMO_VIEWER_EMAIL la ruta no existe; si ese usuario no es `viewer`, no entra nadie.
  if (demoViewerEmail) {
    router.post(
      '/demo',
      rateLimit('demo-ip', { limit: 20, windowMs: WINDOW_MS }, byIp),
      async (req, res) => {
        const viewer = await db
          .selectFrom('users')
          .innerJoin('memberships', 'memberships.user_id', 'users.id')
          .select(['users.id as userId', 'memberships.tenant_id as tenantId'])
          .where('users.email', '=', demoViewerEmail)
          .where('users.is_active', '=', true)
          .where('memberships.is_active', '=', true)
          .where('memberships.role', '=', 'viewer')
          .executeTakeFirst();
        if (!viewer) throw new AppError(404, 'not_found', 'La demo no está disponible');
        const { token } = await createSession(db, {
          ...viewer,
          ip: clientIp(req),
          userAgent: req.get('user-agent') ?? null,
        });
        res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL_MS });
        const auth = await loadAuth(db, token);
        if (!auth) throw new AppError(404, 'not_found', 'La demo no está disponible');
        res.json(toMe(auth));
      },
    );
  }

  // Crear cuenta en la demo: con un código de invitación para cuentas (de un solo uso), entra al
  // negocio de la demo con el rol del código (uno por rol, para ver la demo desde cada uno). Sin DEMO_TENANT_SLUG la ruta no existe. La
  // cuenta vive en la base de la demo y se borra con su reinicio diario.
  if (demoTenantSlug) {
    router.post(
      '/signup',
      rateLimit('signup-ip', { limit: 10, windowMs: WINDOW_MS }, byIp),
      async (req, res) => {
        const input = signupSchema.parse(req.body);
        const tenantId = await demoTenantId(db, demoTenantSlug);
        const exists = await db
          .selectFrom('users')
          .select('id')
          .where('email', '=', input.email)
          .executeTakeFirst();
        if (exists) throw new AppError(409, 'conflict', 'Ya existe una cuenta con ese mail');
        const passwordHash = await hashPassword(input.password);

        const userId = await db.transaction().execute(async (trx) => {
          // Gasta el código dentro de la transacción: si algo falla después, vuelve a servir.
          const { role } = await checkDemoInvite(trx, req, tenantId, input.code, true, 'signup');
          const user = await trx
            .insertInto('users')
            .values({ email: input.email, name: input.name, password_hash: passwordHash })
            .returning('id')
            .executeTakeFirstOrThrow();
          await trx
            .insertInto('memberships')
            .values({ tenant_id: tenantId, user_id: user.id, role })
            .execute();
          await audit(trx, {
            tenantId,
            actorUserId: user.id,
            action: 'auth.signup',
            entity: 'user',
            entityId: user.id,
            data: { email: input.email, role },
            ip: clientIp(req),
          });
          return user.id;
        });

        const { token } = await createSession(db, {
          userId,
          tenantId,
          ip: clientIp(req),
          userAgent: req.get('user-agent') ?? null,
        });
        res.cookie(SESSION_COOKIE, token, { ...cookieOptions, maxAge: SESSION_TTL_MS });
        const auth = await loadAuth(db, token);
        if (!auth) throw new AppError(500, 'internal', 'No se pudo abrir la sesión');
        res.status(201).json(toMe(auth));
      },
    );
  }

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
