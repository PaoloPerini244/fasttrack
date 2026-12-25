import { createHash, randomInt } from 'node:crypto';
import {
  DEMO_CODE_HEADER,
  normalizeDemoCode,
  ROLES,
  type DemoAccessResponse,
  type Role,
} from '@fasttrack/shared';
import type { Request, RequestHandler } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import type { DemoInviteKind } from '../../db/types.js';
import { AppError } from '../../http/errors.js';
import { byIp, limitStoreOf } from '../../http/rate-limit.js';

// Demo con permiso: invitaciones con código. El código lo da el dueño del portafolio
// (`pnpm demo:invite`) y se guarda solo su hash. El chat descuenta un mensaje del tope de la
// invitación; el catálogo y la vista del negocio solo comprueban que siga vigente.

/** Sin I, L, O ni U (Crockford): no se confunden al dictarlo. 12 caracteres = 60 bits. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generateDemoCode(): string {
  const chars = Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return `FT-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

export function hashDemoCode(code: string): string {
  return createHash('sha256').update(normalizeDemoCode(code)).digest('hex');
}

/** Roles con código de cuenta: solo lectura no lleva, se entra sin cuenta (`POST /v1/auth/demo`). */
export const SIGNUP_ROLES = ROLES.filter((r) => r !== 'viewer');

/**
 * Roles de los códigos de cuenta que pide `pnpm demo:invite --signup`: uno solo (`--role`, por
 * defecto encargado) o uno por cada rol con código (`--all-roles`: dueño, encargado y cajero).
 */
export function signupRoles(opts: { role?: string | undefined; allRoles?: boolean }): Role[] {
  if (opts.allRoles) {
    if (opts.role) throw new Error('Usá --role o --all-roles, no los dos');
    return [...SIGNUP_ROLES];
  }
  if (opts.role === 'viewer') {
    throw new Error('Solo lectura no lleva código: se entra sin cuenta');
  }
  return [z.enum(ROLES).default('manager').parse(opts.role)];
}

/** Lo que devuelve el chequeo: lo público de la invitación más el rol (solo para crear cuenta). */
export type DemoInviteCheck = DemoAccessResponse & { role: Role };

/** Intentos fallidos por IP antes de frenar (para adivinar códigos). */
const FAILS = { limit: 20, windowMs: 60 * 60_000 };

type Invite = {
  id: string;
  label: string;
  expires_at: Date;
  max_messages: number;
  used_messages: number;
  revoked_at: Date | null;
  role: Role;
};

function exhausted(kind: DemoInviteKind): AppError {
  return kind === 'signup'
    ? new AppError(403, 'demo_code_exhausted', 'El código ya se usó para crear una cuenta')
    : new AppError(403, 'demo_code_exhausted', 'El código ya usó todos sus mensajes');
}

function rejection(invite: Invite | undefined, now: Date, kind: DemoInviteKind): AppError | null {
  if (!invite) return new AppError(401, 'demo_code_invalid', 'El código no es válido');
  if (invite.revoked_at)
    return new AppError(403, 'demo_code_revoked', 'El código ya no está activo');
  if (invite.expires_at <= now) return new AppError(403, 'demo_code_expired', 'El código venció');
  if (invite.used_messages >= invite.max_messages) return exhausted(kind);
  return null;
}

/**
 * Comprueba el código (y, con `consume`, descuenta un mensaje). `kind` separa los códigos del bot
 * de los de crear cuenta: uno no sirve para lo otro. Los códigos inexistentes suman al
 * tope de intentos fallidos de la IP; pasado el tope, responde 429 sin mirar la base.
 */
export async function checkDemoInvite(
  db: Db,
  req: Request,
  tenantId: string,
  code: string | undefined,
  consume = false,
  kind: DemoInviteKind = 'bot',
): Promise<DemoInviteCheck> {
  if (!code?.trim()) {
    throw new AppError(401, 'demo_code_required', 'La demo es con invitación: pedime un código');
  }
  const store = limitStoreOf(req);
  const failKey = `demo-code-fail|${byIp(req)}`;
  if ((await store.count(failKey)) >= FAILS.limit) {
    throw new AppError(429, 'rate_limited', 'Demasiados códigos inválidos. Probá en un rato.');
  }
  const codeHash = hashDemoCode(code);
  const now = new Date();
  const invite = consume
    ? await db
        .updateTable('demo_invites')
        .set({ used_messages: sql<number>`used_messages + 1` })
        .where('tenant_id', '=', tenantId)
        .where('code_hash', '=', codeHash)
        .where('kind', '=', kind)
        .where('revoked_at', 'is', null)
        .where('expires_at', '>', now)
        .where('used_messages', '<', sql<number>`max_messages`)
        .returning([
          'id',
          'label',
          'expires_at',
          'max_messages',
          'used_messages',
          'revoked_at',
          'role',
        ])
        .executeTakeFirst()
    : undefined;
  const found =
    invite ??
    (await db
      .selectFrom('demo_invites')
      .select(['id', 'label', 'expires_at', 'max_messages', 'used_messages', 'revoked_at', 'role'])
      .where('tenant_id', '=', tenantId)
      .where('code_hash', '=', codeHash)
      .where('kind', '=', kind)
      .executeTakeFirst());
  // Si el update descontó el mensaje, la invitación servía (aunque ahora quede en cero). Si no
  // devolvió nada, no sirve aunque la lectura de después la vea bien (otra pestaña gastó el último).
  const error = invite ? null : (rejection(found, now, kind) ?? (consume ? exhausted(kind) : null));
  if (error) {
    if (!found) await store.hit(failKey, FAILS.windowMs);
    throw error;
  }
  const ok = found as Invite;
  return {
    label: ok.label,
    expiresAt: ok.expires_at.toISOString(),
    remaining: ok.max_messages - ok.used_messages,
    role: ok.role,
  };
}

export async function demoTenantId(db: Db, slug: string | undefined): Promise<string> {
  const tenant = slug
    ? await db.selectFrom('tenants').select('id').where('slug', '=', slug).executeTakeFirst()
    : undefined;
  if (!tenant) throw new AppError(503, 'not_configured', 'La demo no está disponible');
  return tenant.id;
}

/** Middleware: exige un código vigente en `X-Demo-Code` (sin descontar mensajes). */
export function requireDemoInvite(db: Db, tenantSlug: string | undefined): RequestHandler {
  return async (req, _res, next) => {
    if (!tenantSlug) throw new AppError(503, 'not_configured', 'La demo no está disponible');
    if (!req.get(DEMO_CODE_HEADER)?.trim()) {
      throw new AppError(401, 'demo_code_required', 'La demo es con invitación: pedime un código');
    }
    const tenantId = await demoTenantId(db, tenantSlug);
    await checkDemoInvite(db, req, tenantId, req.get(DEMO_CODE_HEADER));
    next();
  };
}
