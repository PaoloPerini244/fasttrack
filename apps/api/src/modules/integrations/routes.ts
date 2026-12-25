import {
  POS_KEY_PREFIX,
  posCatalogQuerySchema,
  posIntegrationInputSchema,
  posProductInputSchema,
  posSaleInputSchema,
  posStockQuerySchema,
  idempotencyKeySchema,
  type PosCredentials,
  type PosIntegration,
  type PosScope,
} from '@fasttrack/shared';
import { randomBytes } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { audit } from '../audit.js';
import { authOf, clientIp, requireAuth, requirePermission } from '../auth/middleware.js';
import { hashToken } from '../auth/sessions.js';
import { idParam } from '../params.js';
import { checkSignature, decryptSecret, encryptSecret } from './crypto.js';
import {
  availableStock,
  catalogPage,
  createProduct,
  postSale,
  type PosIntegrationContext,
} from './service.js';

export const POS_API_PATH = '/v1/integrations/pos';

/** El cuerpo tal como llegó (la firma se verifica sobre los bytes, no sobre el JSON re-armado). */
export interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

const disabled = () =>
  new AppError(503, 'integrations_disabled', 'Las integraciones no están configuradas');

const posOf = (res: Response): PosIntegrationContext => {
  const integ = res.locals.pos as PosIntegrationContext | undefined;
  if (!integ) throw new Error('Falta la integración de la caja');
  return integ;
};

/**
 * Autenticación de la caja: `Authorization: Bearer ft_live_…` (se compara su SHA-256) y
 * `X-Berry-Timestamp` + `X-Berry-Signature` = HMAC-SHA256 de `timestamp.MÉTODO.ruta.cuerpo` con el
 * secreto de firma de la integración, a menos de 5 minutos.
 */
function requirePosAuth(db: Db, masterKey: string | undefined): RequestHandler {
  return async (req: RawBodyRequest, res, next) => {
    if (!masterKey) throw disabled();
    const header = req.get('authorization') ?? '';
    const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!key.startsWith(POS_KEY_PREFIX)) {
      throw new AppError(401, 'invalid_key', 'Falta la clave de la integración');
    }
    const row = await db
      .selectFrom('pos_integrations')
      .select([
        'id',
        'tenant_id',
        'branch_id',
        'location_id',
        'price_list_id',
        'scopes',
        'status',
        'signing_secret_enc',
        'last_used_at',
      ])
      .where('key_hash', '=', hashToken(key))
      .executeTakeFirst();
    if (!row) throw new AppError(401, 'invalid_key', 'La clave no es válida');
    if (row.status !== 'active') {
      throw new AppError(401, 'key_revoked', 'La integración fue revocada en Fasttrack');
    }
    const check = checkSignature({
      secret: decryptSecret(masterKey, row.signing_secret_enc),
      timestamp: req.get('x-berry-timestamp'),
      signature: req.get('x-berry-signature'),
      method: req.method,
      path: req.originalUrl,
      body: req.rawBody?.toString('utf8') ?? '',
    });
    if (check === 'stale') {
      throw new AppError(401, 'stale_timestamp', 'La marca de tiempo está fuera de la ventana');
    }
    if (check !== 'ok') throw new AppError(401, 'invalid_signature', 'La firma no coincide');
    // «Último uso» con un minuto de resolución (no una escritura por escaneo).
    if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000) {
      await db
        .updateTable('pos_integrations')
        .set({ last_used_at: new Date() })
        .where('id', '=', row.id)
        .execute();
    }
    const integ: PosIntegrationContext = {
      id: row.id,
      tenantId: row.tenant_id,
      branchId: row.branch_id,
      locationId: row.location_id,
      priceListId: row.price_list_id,
      scopes: row.scopes,
    };
    res.locals.pos = integ;
    next();
  };
}

function requireScope(scope: PosScope): RequestHandler {
  return (_req, res, next) => {
    if (!posOf(res).scopes.includes(scope)) {
      throw new AppError(403, 'missing_scope', `La integración no tiene el permiso ${scope}`);
    }
    next();
  };
}

/** API de la caja integrada (Berry): ping, catálogo, productos, stock y ventas. */
export function posRoutes(db: Db, masterKey: string | undefined): Router {
  const router = Router();
  // Antes de autenticar, por IP (claves probadas al azar); después, por integración.
  router.use(rateLimit('pos-ip', { limit: 1200, windowMs: 60_000 }, byIp));
  router.use(requirePosAuth(db, masterKey));
  router.use(rateLimit('pos', { limit: 600, windowMs: 60_000 }, (_req, res) => posOf(res).id));

  router.get('/ping', async (_req, res) => {
    const integ = posOf(res);
    const info = await db
      .selectFrom('pos_integrations as i')
      .innerJoin('tenants as t', 't.id', 'i.tenant_id')
      .innerJoin('branches as b', 'b.id', 'i.branch_id')
      .innerJoin('locations as l', 'l.id', 'i.location_id')
      .innerJoin('price_lists as pl', 'pl.id', 'i.price_list_id')
      .select([
        'i.id',
        'i.name',
        't.name as tenantName',
        'b.name as branchName',
        'l.code as locationCode',
        'l.name as locationName',
        'pl.code as priceListCode',
        'pl.name as priceListName',
      ])
      .where('i.id', '=', integ.id)
      .executeTakeFirstOrThrow();
    res.json({
      integration: { id: info.id, name: info.name, scopes: integ.scopes },
      tenant: { id: integ.tenantId, name: info.tenantName },
      branch: { id: integ.branchId, name: info.branchName },
      location: { id: integ.locationId, code: info.locationCode, name: info.locationName },
      priceList: { id: integ.priceListId, code: info.priceListCode, name: info.priceListName },
      serverTime: new Date().toISOString(),
    });
  });

  router.get('/catalog', requireScope('catalog.read'), async (req, res) => {
    const { since, limit } = posCatalogQuerySchema.parse(req.query);
    res.json(await catalogPage(db, posOf(res), since, limit));
  });

  router.post('/products', requireScope('catalog.write'), async (req, res) => {
    const input = posProductInputSchema.parse(req.body);
    const { created, product } = await createProduct(db, posOf(res), input);
    res.status(created ? 201 : 200).json(product);
  });

  router.get('/stock', requireScope('stock.read'), async (req, res) => {
    const { productIds } = posStockQuerySchema.parse(req.query);
    res.json(await availableStock(db, posOf(res), productIds));
  });

  router.post('/sales', requireScope('stock.sales'), async (req, res) => {
    const key = idempotencyKeySchema.safeParse(req.get('idempotency-key'));
    if (!key.success) {
      throw new AppError(422, 'validation_error', 'Falta la cabecera Idempotency-Key');
    }
    const input = posSaleInputSchema.parse(req.body);
    const result = await postSale(db, posOf(res), key.data, input, clientIp(req));
    res.status(result.status === 'replayed' ? 200 : 201).json(result);
  });

  return router;
}

// ── Pantalla Configuración › Integraciones (sesión del dueño) ────────────────

const newApiKey = () => `${POS_KEY_PREFIX}${randomBytes(32).toString('base64url')}`;
const newSigningSecret = () => `ft_sig_${randomBytes(32).toString('base64url')}`;
const prefixOf = (key: string) => `${key.slice(0, POS_KEY_PREFIX.length + 4)}…`;

async function listIntegrations(db: Db, tenantId: string, id?: string): Promise<PosIntegration[]> {
  const rows = await db
    .selectFrom('pos_integrations as i')
    .innerJoin('branches as b', 'b.id', 'i.branch_id')
    .innerJoin('locations as l', 'l.id', 'i.location_id')
    .innerJoin('price_lists as pl', 'pl.id', 'i.price_list_id')
    .select([
      'i.id',
      'i.name',
      'i.branch_id as branchId',
      'b.name as branchName',
      'i.location_id as locationId',
      'l.name as locationName',
      'i.price_list_id as priceListId',
      'pl.name as priceListName',
      'i.key_prefix as keyPrefix',
      'i.scopes',
      'i.status',
      'i.last_used_at as lastUsedAt',
      'i.created_at as createdAt',
      'i.revoked_at as revokedAt',
    ])
    .where('i.tenant_id', '=', tenantId)
    .$if(id !== undefined, (qb) => qb.where('i.id', '=', id ?? ''))
    .orderBy('i.created_at', 'desc')
    .execute();
  return rows.map((r) => ({
    ...r,
    lastUsedAt: r.lastUsedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    revokedAt: r.revokedAt?.toISOString() ?? null,
  }));
}

export function integrationAdminRoutes(db: Db, masterKey: string | undefined): Router {
  const router = Router();
  router.use(requireAuth(db), requirePermission('integrations.manage'));

  const one = async (tenantId: string, id: string) => {
    const [row] = await listIntegrations(db, tenantId, id);
    if (!row) throw new AppError(404, 'not_found', 'No existe la integración');
    return row;
  };
  const log = (req: Request, res: Response, action: string, id: string, data = {}) => {
    const auth = authOf(res);
    return audit(db, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action,
      entity: 'pos_integration',
      entityId: id,
      data,
      ip: clientIp(req),
    });
  };

  router.get('/', async (_req, res) => {
    res.json(await listIntegrations(db, authOf(res).tenantId));
  });

  router.post('/', async (req, res) => {
    if (!masterKey) throw disabled();
    const auth = authOf(res);
    const input = posIntegrationInputSchema.parse(req.body);
    const location = await db
      .selectFrom('locations')
      .select('id')
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', input.locationId)
      .where('branch_id', '=', input.branchId)
      .where('is_active', '=', true)
      .executeTakeFirst();
    if (!location) {
      throw new AppError(422, 'validation_error', 'La ubicación no es de esa sucursal', [
        { path: 'locationId', message: 'La ubicación no es de esa sucursal' },
      ]);
    }
    const apiKey = newApiKey();
    const signingSecret = newSigningSecret();
    const row = await db
      .insertInto('pos_integrations')
      .values({
        tenant_id: auth.tenantId,
        name: input.name,
        branch_id: input.branchId,
        location_id: input.locationId,
        price_list_id: input.priceListId,
        key_prefix: prefixOf(apiKey),
        key_hash: hashToken(apiKey),
        signing_secret_enc: encryptSecret(masterKey, signingSecret),
        scopes: [...new Set(input.scopes)],
        created_by: auth.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await log(req, res, 'integration.created', row.id, { name: input.name, scopes: input.scopes });
    const body: PosCredentials = {
      integration: await one(auth.tenantId, row.id),
      apiKey,
      signingSecret,
    };
    res.status(201).json(body);
  });

  const activeOne = async (res: Response, rawId: unknown) => {
    const auth = authOf(res);
    const current = await one(auth.tenantId, idParam(rawId, 'la integración'));
    if (current.status !== 'active') {
      throw new AppError(409, 'conflict', 'La integración está revocada');
    }
    return current;
  };

  router.post('/:id/rotate-key', async (req, res) => {
    const current = await activeOne(res, req.params.id);
    const apiKey = newApiKey();
    await db
      .updateTable('pos_integrations')
      .set({ key_prefix: prefixOf(apiKey), key_hash: hashToken(apiKey), updated_at: new Date() })
      .where('id', '=', current.id)
      .execute();
    await log(req, res, 'integration.key_rotated', current.id);
    const body: PosCredentials = {
      integration: await one(authOf(res).tenantId, current.id),
      apiKey,
    };
    res.json(body);
  });

  router.post('/:id/rotate-secret', async (req, res) => {
    if (!masterKey) throw disabled();
    const current = await activeOne(res, req.params.id);
    const signingSecret = newSigningSecret();
    await db
      .updateTable('pos_integrations')
      .set({ signing_secret_enc: encryptSecret(masterKey, signingSecret), updated_at: new Date() })
      .where('id', '=', current.id)
      .execute();
    await log(req, res, 'integration.secret_rotated', current.id);
    const body: PosCredentials = {
      integration: await one(authOf(res).tenantId, current.id),
      signingSecret,
    };
    res.json(body);
  });

  router.post('/:id/revoke', async (req, res) => {
    const current = await activeOne(res, req.params.id);
    await db
      .updateTable('pos_integrations')
      .set({ status: 'revoked', revoked_at: new Date(), updated_at: new Date() })
      .where('id', '=', current.id)
      .execute();
    await log(req, res, 'integration.revoked', current.id);
    res.json(await one(authOf(res).tenantId, current.id));
  });

  return router;
}
