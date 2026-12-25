import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { AppError } from './errors.js';

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

/**
 * Dónde se cuentan los intentos. En producción, Postgres (`rate_limits`): los límites valen
 * entre reinicios y con varias instancias de la API. En memoria, para los tests unitarios.
 */
export interface LimitStore {
  /**
   * Suma un intento a la clave y devuelve cuántos lleva y cuándo se libera (ms). La ventana es
   * fija; con `slide`, cada intento la estira (se olvida tras `windowMs` sin intentos).
   */
  hit(key: string, windowMs: number, slide?: boolean): Promise<{ count: number; resetAt: number }>;
  /** Intentos vigentes de la clave. */
  count(key: string): Promise<number>;
  reset(key: string): Promise<void>;
  /** Borra lo vencido (tarea programada). */
  purge(): Promise<void>;
}

export function createMemoryLimitStore(now: () => number = Date.now): LimitStore {
  const entries = new Map<string, { count: number; resetAt: number }>();
  const current = (key: string) => {
    const entry = entries.get(key);
    if (entry && entry.resetAt <= now()) entries.delete(key);
    return entries.get(key);
  };
  return {
    hit(key, windowMs, slide = false) {
      const time = now();
      if (entries.size > 10_000) {
        for (const [k, entry] of entries) if (entry.resetAt <= time) entries.delete(k);
      }
      const entry = current(key) ?? { count: 0, resetAt: time + windowMs };
      entry.count += 1;
      if (slide) entry.resetAt = time + windowMs;
      entries.set(key, entry);
      return Promise.resolve({ ...entry });
    },
    count(key) {
      return Promise.resolve(current(key)?.count ?? 0);
    },
    reset(key) {
      entries.delete(key);
      return Promise.resolve();
    },
    purge() {
      for (const [k, entry] of entries) if (entry.resetAt <= now()) entries.delete(k);
      return Promise.resolve();
    },
  };
}

/** La clave se guarda como hash: la tabla no junta mails ni IPs. */
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

export function createPgLimitStore(db: Kysely<Database>): LimitStore {
  return {
    async hit(key, windowMs, slide = false) {
      // Una sola sentencia: dos pedidos a la vez no se pisan la cuenta.
      const { rows } = await sql<{ count: number; reset_at: Date }>`
        insert into rate_limits as r (key, count, expires_at)
        values (${hashKey(key)}, 1, now() + make_interval(secs => ${windowMs / 1000}))
        on conflict (key) do update set
          count = case when r.expires_at <= now() then 1 else r.count + 1 end,
          expires_at = case when r.expires_at <= now() or ${slide}
            then excluded.expires_at else r.expires_at end
        returning count, expires_at as reset_at`.execute(db);
      const row = rows[0];
      if (!row) throw new Error('rate_limits no devolvió la fila');
      return { count: row.count, resetAt: row.reset_at.getTime() };
    },
    async count(key) {
      const row = await db
        .selectFrom('rate_limits')
        .select('count')
        .where('key', '=', hashKey(key))
        .where('expires_at', '>', sql<Date>`now()`)
        .executeTakeFirst();
      return row?.count ?? 0;
    },
    async reset(key) {
      await db.deleteFrom('rate_limits').where('key', '=', hashKey(key)).execute();
    },
    async purge() {
      await db
        .deleteFrom('rate_limits')
        .where('expires_at', '<=', sql<Date>`now()`)
        .execute();
    },
  };
}

/** El almacén de la app (lo pone `createApp`). */
export function limitStoreOf(req: Request): LimitStore {
  return req.app.locals.limitStore as LimitStore;
}

/**
 * Middleware que aplica el límite `name` a la clave que devuelve `keyOf` (sin clave, no limita:
 * por ejemplo, un cuerpo sin mail). El nombre separa las cuentas de cada límite.
 */
export function rateLimit(
  name: string,
  { limit, windowMs }: RateLimitRule,
  keyOf: (req: Request, res: Response) => string | undefined,
): RequestHandler {
  return async (req, res, next) => {
    const key = keyOf(req, res);
    if (key === undefined) {
      next();
      return;
    }
    const { count, resetAt } = await limitStoreOf(req).hit(`${name}|${key}`, windowMs);
    if (count > limit) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
      throw new AppError(429, 'rate_limited', 'Demasiados intentos. Probá de nuevo en un rato.');
    }
    next();
  };
}

export const byIp = (req: Request): string => req.ip ?? 'desconocida';

/** Clave por cuenta: el mail del cuerpo, en minúsculas. */
export const byBodyEmail = (req: Request): string | undefined => {
  const email: unknown = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : undefined;
};

/** Clave por cuenta e IP: quien falla desde otra IP no bloquea al dueño de la cuenta. */
export const byBodyEmailAndIp = (req: Request): string | undefined => {
  const email = byBodyEmail(req);
  return email === undefined ? undefined : `${email}|${byIp(req)}`;
};
