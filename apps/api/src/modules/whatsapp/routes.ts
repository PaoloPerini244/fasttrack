import {
  verifySubscription,
  verifyWebhookSignature,
  webhookPayloadSchema,
  WHATSAPP_SIGNATURE_HEADER,
} from '@fasttrack/shared';
import express, { Router } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { ingestWebhook, type EnqueueInbound, type IngestResult } from './ingest.js';

export interface WebhookDeps {
  appSecret: string;
  verifyToken: string;
  enqueue: EnqueueInbound;
}

/** Lo que hace el POST con un payload ya firmado; se reemplaza en los tests unitarios. */
export type Ingest = (payload: Parameters<typeof ingestWebhook>[1]) => Promise<IngestResult>;

/**
 * Webhook de Meta. Va montado antes del parser JSON: la firma se verifica sobre el cuerpo crudo.
 * Sin configuración de WhatsApp responde 503 (la API arranca igual).
 */
export function whatsappWebhookRoutes(
  db: Db,
  deps: WebhookDeps | undefined,
  ingest: Ingest | undefined = deps
    ? (payload) => ingestWebhook(db, payload, deps.enqueue)
    : undefined,
): Router {
  const router = Router();

  router.get('/', (req, res) => {
    if (!deps) throw new AppError(503, 'not_configured', 'WhatsApp no está configurado');
    const challenge = verifySubscription(req.query, deps.verifyToken);
    if (challenge === null) throw new AppError(403, 'forbidden', 'Token de verificación inválido');
    res.type('text/plain').send(challenge);
  });

  router.post('/', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    if (!deps || !ingest) throw new AppError(503, 'not_configured', 'WhatsApp no está configurado');
    const raw = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : new Uint8Array();
    const ok = await verifyWebhookSignature(
      raw,
      req.get(WHATSAPP_SIGNATURE_HEADER),
      deps.appSecret,
    );
    if (!ok) throw new AppError(401, 'unauthorized', 'Firma inválida');
    let json: unknown;
    try {
      json = JSON.parse(Buffer.from(raw).toString('utf8'));
    } catch {
      throw new AppError(400, 'validation_error', 'El cuerpo no es JSON');
    }
    const parsed = webhookPayloadSchema.safeParse(json);
    if (!parsed.success) {
      // Firmado por Meta pero con otra forma: se acepta para que no reintente durante días.
      req.log.warn(
        { issues: parsed.error.issues.slice(0, 3) },
        'Webhook de WhatsApp con otra forma',
      );
      res.sendStatus(200);
      return;
    }
    const result = await ingest(parsed.data);
    req.log.info({ ...result }, 'Webhook de WhatsApp');
    res.sendStatus(200);
  });

  return router;
}
