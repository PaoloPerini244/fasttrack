import { demoChatRequestSchema } from '@fasttrack/shared';
import { Router } from 'express';
import { AppError } from '../../http/errors.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { demoChat, type DemoChatDeps } from './service.js';

const MINUTE = 60_000;

/** `POST /v1/demo/chat`, sin sesión. Sin LLM configurado responde 503. */
export function demoChatRoutes(deps: DemoChatDeps | undefined): Router {
  const router = Router();
  router.post(
    '/',
    rateLimit('demo-chat-ip', { limit: 10, windowMs: MINUTE }, byIp),
    rateLimit('demo-chat-ip-day', { limit: 100, windowMs: 24 * 60 * MINUTE }, byIp),
    async (req, res) => {
      if (!deps) throw new AppError(503, 'not_configured', 'El bot de la demo no está activo');
      res.json(await demoChat(deps, demoChatRequestSchema.parse(req.body)));
    },
  );
  return router;
}
