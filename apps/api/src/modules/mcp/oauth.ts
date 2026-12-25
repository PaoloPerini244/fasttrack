import { randomUUID } from 'node:crypto';
import { can } from '@fasttrack/shared';
import {
  OAuthError,
  OAuthErrorCode,
  type AuthInfo,
  type OAuthClientInformationFull,
  type OAuthTokens,
} from '@modelcontextprotocol/server';
import {
  InvalidGrantError,
  InvalidRequestError,
  type AuthorizationParams,
  type OAuthServerProvider,
} from '@modelcontextprotocol/server-legacy/auth';
import express, { Router, type Response } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { audit } from '../audit.js';
import { dummyHash, verifyPassword } from '../auth/passwords.js';
import { hashToken, newToken } from '../auth/sessions.js';

// Servidor de autorización OAuth 2.1 del MCP (Hito 8.5). El SDK (`mcpAuthRouter`) atiende los
// metadatos, el registro dinámico, PKCE y el endpoint de tokens; acá se guarda todo en Postgres y
// la persona entra con su usuario de Fasttrack. La identidad la da ese login, no la cuenta del
// cliente MCP; el permiso es el del rol (`stock.receive`).

export const MCP_SCOPE = 'stock.receive';
const REQUEST_TTL_MS = 10 * 60 * 1000;
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_MS = 60 * 60 * 1000;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const LOGIN_PATH = '/oauth/login';

/** Lo que el MCP sabe de quien llama: va en `AuthInfo.extra`. */
export interface McpCaller {
  userId: string;
  tenantId: string;
}

const html = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

function loginPage(
  res: Response,
  requestId: string,
  clientName: string,
  redirectUri: string,
  error?: string,
) {
  // Sin scripts; el formulario solo puede ir a esta API y, al terminar, al callback del cliente.
  res
    .status(error ? 401 : 200)
    .set(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(redirectUri).origin}; frame-ancestors 'none'`,
    )
    .type('html').send(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Fasttrack · Conectar</title>
<style>body{font-family:system-ui,sans-serif;max-width:360px;margin:64px auto;padding:0 16px;color:#1f1f1f}
input,button{display:block;width:100%;box-sizing:border-box;margin:8px 0;padding:10px;font-size:15px}
button{background:#1f1f1f;color:#fff;border:0;border-radius:6px}.err{color:#b42318}</style></head>
<body><h1>Fasttrack</h1><p><b>${html(clientName)}</b> quiere cargar recepciones con tu usuario.</p>
${error ? `<p class="err">${html(error)}</p>` : ''}
<form method="post" action="${LOGIN_PATH}"><input type="hidden" name="request" value="${html(requestId)}">
<input name="email" type="email" placeholder="Mail" autocomplete="username" required>
<input name="password" type="password" placeholder="Contraseña" autocomplete="current-password" required>
<button>Entrar y conectar</button></form></body></html>`);
}

async function issueTokens(
  db: Db,
  grant: {
    client_id: string;
    user_id: string;
    tenant_id: string;
    scopes: string[];
    resource: string | null;
  },
): Promise<OAuthTokens> {
  const access = newToken();
  const refresh = newToken();
  const now = Date.now();
  await db
    .insertInto('oauth_tokens')
    .values([
      {
        ...grant,
        token_hash: hashToken(access),
        kind: 'access',
        expires_at: new Date(now + ACCESS_TTL_MS),
      },
      {
        ...grant,
        token_hash: hashToken(refresh),
        kind: 'refresh',
        expires_at: new Date(now + REFRESH_TTL_MS),
      },
    ])
    .execute();
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_MS / 1000,
    refresh_token: refresh,
    scope: grant.scopes.join(' '),
  };
}

/** Membresía activa con el permiso del MCP; si no, el token no sirve (rol cambiado o usuario dado de baja). */
export async function activeCaller(db: Db, userId: string, tenantId: string) {
  const m = await db
    .selectFrom('memberships as m')
    .innerJoin('users as u', 'u.id', 'm.user_id')
    .select(['m.role', 'm.branch_id as branchId'])
    .where('m.user_id', '=', userId)
    .where('m.tenant_id', '=', tenantId)
    .where('m.is_active', '=', true)
    .where('u.is_active', '=', true)
    .executeTakeFirst();
  return m && can(m.role, MCP_SCOPE) ? m : undefined;
}

export function createOAuthProvider(db: Db): OAuthServerProvider {
  return {
    clientsStore: {
      async getClient(clientId) {
        const row = await db
          .selectFrom('oauth_clients')
          .select('info')
          .where('client_id', '=', clientId)
          .executeTakeFirst();
        return row
          ? ({ ...row.info, client_id: clientId } as OAuthClientInformationFull)
          : undefined;
      },
      async registerClient(client) {
        const full = {
          ...client,
          client_id: randomUUID(),
          client_id_issued_at: Math.floor(Date.now() / 1000),
        } as OAuthClientInformationFull;
        await db
          .insertInto('oauth_clients')
          .values({ client_id: full.client_id, info: JSON.stringify(full) })
          .execute();
        return full;
      },
    },

    async authorize(client, params: AuthorizationParams, res) {
      const id = newToken();
      await db
        .insertInto('oauth_requests')
        .values({
          id,
          client_id: client.client_id,
          redirect_uri: params.redirectUri,
          code_challenge: params.codeChallenge,
          state: params.state ?? null,
          // El SDK manda [] cuando el cliente no pide `scope`: se otorga el único que hay.
          scopes: params.scopes?.length ? params.scopes : [MCP_SCOPE],
          resource: params.resource?.href ?? null,
          expires_at: new Date(Date.now() + REQUEST_TTL_MS),
        })
        .execute();
      loginPage(res, id, client.client_name ?? 'Un cliente MCP', params.redirectUri);
    },

    async challengeForAuthorizationCode(_client, code) {
      const row = await db
        .selectFrom('oauth_codes')
        .select('code_challenge')
        .where('code_hash', '=', hashToken(code))
        .executeTakeFirst();
      if (!row) throw new InvalidGrantError('Código inválido');
      return row.code_challenge;
    },

    async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
      // Un código se usa una sola vez: lo marca quien llega primero.
      const row = await db
        .updateTable('oauth_codes')
        .set({ used_at: new Date() })
        .where('code_hash', '=', hashToken(code))
        .where('used_at', 'is', null)
        .where('expires_at', '>', new Date())
        .returning(['client_id', 'user_id', 'tenant_id', 'redirect_uri', 'scopes', 'resource'])
        .executeTakeFirst();
      if (!row || row.client_id !== client.client_id)
        throw new InvalidGrantError('Código inválido o vencido');
      if (redirectUri !== undefined && redirectUri !== row.redirect_uri) {
        throw new InvalidGrantError('redirect_uri distinto del autorizado');
      }
      return issueTokens(db, {
        client_id: row.client_id,
        user_id: row.user_id,
        tenant_id: row.tenant_id,
        scopes: row.scopes,
        resource: row.resource,
      });
    },

    async exchangeRefreshToken(client, refreshToken) {
      // Rotación: el refresh usado se revoca y sale uno nuevo.
      const row = await db
        .updateTable('oauth_tokens')
        .set({ revoked_at: new Date() })
        .where('token_hash', '=', hashToken(refreshToken))
        .where('kind', '=', 'refresh')
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .returning(['client_id', 'user_id', 'tenant_id', 'scopes', 'resource'])
        .executeTakeFirst();
      if (!row || row.client_id !== client.client_id)
        throw new InvalidGrantError('Refresh token inválido');
      if (!(await activeCaller(db, row.user_id, row.tenant_id))) {
        throw new InvalidGrantError('El usuario ya no tiene permiso');
      }
      return issueTokens(db, row);
    },

    async verifyAccessToken(token): Promise<AuthInfo> {
      const row = await db
        .selectFrom('oauth_tokens')
        .select(['client_id', 'user_id', 'tenant_id', 'scopes', 'resource', 'expires_at'])
        .where('token_hash', '=', hashToken(token))
        .where('kind', '=', 'access')
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', new Date())
        .executeTakeFirst();
      if (!row || !(await activeCaller(db, row.user_id, row.tenant_id))) {
        // El de `server`, no el de `server-legacy`: el guardia de /mcp solo reconoce este. Con el otro
        // contesta 500, y el cliente no sabe que tiene que renovar el token.
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Token inválido o vencido');
      }
      return {
        token,
        clientId: row.client_id,
        scopes: row.scopes,
        expiresAt: Math.floor(row.expires_at.getTime() / 1000),
        ...(row.resource ? { resource: new URL(row.resource) } : {}),
        extra: { userId: row.user_id, tenantId: row.tenant_id } satisfies McpCaller,
      };
    },
  };
}

const loginForm = z.object({
  request: z.string().min(1).max(100),
  email: z.string().trim().toLowerCase().max(200),
  password: z.string().max(200),
});

/** POST del formulario de login: con usuario válido y permiso, código y vuelta al cliente. */
export function oauthLoginRoutes(db: Db): Router {
  const router = Router();
  router.post(
    LOGIN_PATH,
    rateLimit('oauth-login-ip', { limit: 20, windowMs: 15 * 60 * 1000 }, byIp),
    express.urlencoded({ extended: false, limit: '4kb' }),
    async (req, res) => {
      const form = loginForm.safeParse(req.body);
      if (!form.success) throw new InvalidRequestError('Formulario inválido');
      const pending = await db
        .selectFrom('oauth_requests as r')
        .innerJoin('oauth_clients as c', 'c.client_id', 'r.client_id')
        .selectAll('r')
        .select(sql`c.info->>'client_name'`.as('clientName'))
        .where('r.id', '=', form.data.request)
        .where('r.expires_at', '>', new Date())
        .executeTakeFirst();
      if (!pending) {
        res
          .status(400)
          .type('text')
          .send('El pedido de conexión venció. Volvé a conectar desde tu cliente MCP.');
        return;
      }
      const user = await db
        .selectFrom('users')
        .select(['id', 'password_hash', 'is_active'])
        .where('email', '=', form.data.email)
        .executeTakeFirst();
      const ok = await verifyPassword(user?.password_hash ?? (await dummyHash), form.data.password);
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
      const allowed = user && membership && (await activeCaller(db, user.id, membership.tenant_id));
      if (!user || !membership || !allowed) {
        const clientName =
          typeof pending.clientName === 'string' ? pending.clientName : 'Un cliente MCP';
        const why = membership
          ? 'Tu rol no puede cargar recepciones.'
          : 'Mail o contraseña incorrectos.';
        loginPage(res, pending.id, clientName, pending.redirect_uri, why);
        return;
      }
      const code = newToken();
      await db.transaction().execute(async (trx) => {
        await trx.deleteFrom('oauth_requests').where('id', '=', pending.id).execute();
        await trx
          .insertInto('oauth_codes')
          .values({
            code_hash: hashToken(code),
            client_id: pending.client_id,
            user_id: user.id,
            tenant_id: membership.tenant_id,
            redirect_uri: pending.redirect_uri,
            code_challenge: pending.code_challenge,
            scopes: pending.scopes,
            resource: pending.resource,
            expires_at: new Date(Date.now() + CODE_TTL_MS),
          })
          .execute();
      });
      await audit(db, {
        tenantId: membership.tenant_id,
        actorUserId: user.id,
        action: 'mcp.connect',
        entity: 'oauth_client',
        entityId: null,
        data: { clientId: pending.client_id },
        ip: req.ip ?? null,
      });
      const back = new URL(pending.redirect_uri);
      back.searchParams.set('code', code);
      if (pending.state) back.searchParams.set('state', pending.state);
      res.redirect(302, back.href);
    },
  );
  return router;
}
