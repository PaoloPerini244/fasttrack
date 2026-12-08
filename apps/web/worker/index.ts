/**
 * Worker del panel (🚀 Deploy, igual que turnOK). Los archivos del build los sirve Cloudflare
 * directo (SPA y `_headers`); por acá pasan solo:
 * - `/api/*` → la API en Render, sin el prefijo, con el secreto del proxy y la IP real del cliente
 *   (la cookie de sesión queda de primera parte).
 * - El cron: mantiene despierta a la API en el horario de la demo y avisa si no responde.
 */
export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** https://fasttrack-api-64da.onrender.com (sin barra final). */
  API_ORIGIN: string;
  /** Mismo valor que INTERNAL_SECRET de la API. */
  INTERNAL_SECRET: string;
  /** Opcional: a dónde avisar si la API no responde (compatible con ntfy.sh). */
  ALERT_WEBHOOK_URL?: string;
  ALERT_EMAIL?: string;
}

export interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

const hopHeaders = ['x-proxy-secret', 'x-client-ip', 'x-forwarded-for', 'host'];

export async function proxyApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, '');
  // `/api//otro-host/x` haría que `new URL` cambie de host y se lleve el secreto: la ruta se pega
  // al origen fijo y se comprueba que siga siendo la API. Las rutas /internal son solo del Worker.
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
    return new Response(null, { status: 400 });
  }
  if (path === '/internal' || path.startsWith('/internal/')) {
    return new Response(null, { status: 404 });
  }
  const origin = new URL(env.API_ORIGIN).origin;
  const target = new URL(origin + path + url.search);
  if (target.origin !== origin) return new Response(null, { status: 400 });
  const headers = new Headers(request.headers);
  for (const name of hopHeaders) headers.delete(name);
  headers.set('X-Proxy-Secret', env.INTERNAL_SECRET);
  const clientIp = request.headers.get('CF-Connecting-IP');
  if (clientIp) headers.set('X-Client-IP', clientIp);
  return fetch(target, {
    method: request.method,
    headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? null : request.body,
    redirect: 'manual',
  });
}

/** Render tarda hasta ~1 minuto en despertar: más que eso es una falla. */
const TIMEOUT_MS = 90_000;

async function ping(env: Env, fetchFn: typeof fetch): Promise<number | null> {
  try {
    const res = await fetchFn(new URL('/health', env.API_ORIGIN), {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.status;
  } catch {
    return null;
  }
}

/** Mantiene despierta a la API; si falla dos veces seguidas, avisa (si hay a dónde). */
export async function keepAwake(env: Env, fetchFn: typeof fetch = fetch) {
  let status = await ping(env, fetchFn);
  if (status === 200) return { ok: true, alerted: false };
  status = await ping(env, fetchFn);
  if (status === 200) return { ok: true, alerted: false };
  const what = status === null ? 'no respondió' : `respondió ${status}`;
  console.error(JSON.stringify({ check: 'health', status }));
  if (!env.ALERT_WEBHOOK_URL) return { ok: false, alerted: false };
  const res = await fetchFn(env.ALERT_WEBHOOK_URL, {
    method: 'POST',
    headers: {
      Title: 'Fasttrack: la API falla',
      ...(env.ALERT_EMAIL ? { Email: env.ALERT_EMAIL } : {}),
    },
    body: `Dos intentos seguidos: /health ${what} en ${env.API_ORIGIN}.`,
  }).catch(() => null);
  return { ok: false, alerted: res?.ok ?? false };
}

export default {
  fetch(request: Request, env: Env, _ctx: Ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/')) return proxyApi(request, env);
    return env.ASSETS.fetch(request);
  },
  scheduled(_controller: unknown, env: Env, ctx: Ctx): void {
    ctx.waitUntil(keepAwake(env));
  },
};
