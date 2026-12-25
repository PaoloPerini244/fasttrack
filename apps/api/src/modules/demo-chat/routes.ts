import {
  DEMO_CODE_HEADER,
  demoAccessRequestSchema,
  demoChatRequestSchema,
} from '@fasttrack/shared';
import { Router } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { checkDemoInvite, demoTenantId } from './invites.js';
import { demoChat, type DemoChatDeps } from './service.js';

const MINUTE = 60_000;

/**
 * `POST /v1/demo/chat`, sin sesión pero con código de invitación (`X-Demo-Code`): cada mensaje
 * descuenta uno del tope de la invitación. Sin LLM configurado responde 503.
 */
export function demoChatRoutes(deps: DemoChatDeps | undefined): Router {
  const router = Router();
  router.post(
    '/',
    rateLimit('demo-chat-ip', { limit: 10, windowMs: MINUTE }, byIp),
    rateLimit('demo-chat-ip-day', { limit: 100, windowMs: 24 * 60 * MINUTE }, byIp),
    async (req, res) => {
      if (!deps) throw new AppError(503, 'not_configured', 'El bot de la demo no está activo');
      const body = demoChatRequestSchema.parse(req.body);
      const tenantId = await demoTenantId(deps.db, deps.tenantSlug);
      await checkDemoInvite(deps.db, req, tenantId, req.get(DEMO_CODE_HEADER), true);
      res.json(await demoChat(deps, body));
    },
  );
  return router;
}

/**
 * `POST /v1/demo/access`: comprueba el código de invitación sin gastar mensajes. Cada carga de
 * `/probar` lo llama; adivinar códigos lo frena el tope de intentos fallidos de `checkDemoInvite`.
 */
export function demoAccessRoutes(db: Db, tenantSlug: string | undefined): Router {
  const router = Router();
  router.post(
    '/',
    rateLimit('demo-access-ip', { limit: 60, windowMs: MINUTE }, byIp),
    async (req, res) => {
      const { code } = demoAccessRequestSchema.parse(req.body);
      const tenantId = await demoTenantId(db, tenantSlug);
      // El rol del código queda adentro: solo lo usa crear cuenta.
      const { label, expiresAt, remaining } = await checkDemoInvite(db, req, tenantId, code);
      res.set('Cache-Control', 'no-store').json({ label, expiresAt, remaining });
    },
  );
  return router;
}
