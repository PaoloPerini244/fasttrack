/**
 * Worker del panel (🚀 Deploy, igual que turnOK). Los archivos del build los sirve Cloudflare
 * directo (SPA y `_headers`); por acá pasan solo:
 * - `/api/*` → la API en Render, sin el prefijo, con el secreto del proxy y la IP real del cliente
 *   (la cookie de sesión queda de primera parte).
 * - `/webhooks/whatsapp` → el webhook de Meta: verifica la firma, guarda el evento crudo en Neon y
 *   responde 200 al instante (Render puede estar dormido); después marca leído con «escribiendo…»
 *   y le avisa a la API que procese.
 * - El cron: mantiene despierta a la API en el horario de la demo y avisa si no responde.
 */
import {
  extractWebhook,
  verifySubscription,
  verifyWebhookSignature,
  webhookPayloadSchema,
  WHATSAPP_SIGNATURE_HEADER,
  WHATSAPP_WEBHOOK_PATH,
} from '@fasttrack/shared';
import { neon } from '@neondatabase/serverless';

export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** https://fasttrack-api-64da.onrender.com (sin barra final). */
  API_ORIGIN: string;
  /** Mismo valor que INTERNAL_SECRET de la API. */
  INTERNAL_SECRET: string;
  WA_APP_SECRET?: string;
  WA_VERIFY_TOKEN?: string;
  WA_ACCESS_TOKEN?: string;
  WA_GRAPH_VERSION: string;
  /** Rol `fasttrack_edge`: solo puede insertar en `webhook_events`. */
  EDGE_DATABASE_URL?: string;
  /** Opcional: a dónde avisar si la API no responde (compatible con ntfy.sh). */
  ALERT_WEBHOOK_URL?: string;
  ALERT_EMAIL?: string;
}

export interface Ctx {
  waitUntil(promise: Promise<unknown>): void;
}

/** Guarda el evento crudo; se reemplaza en los tests. */
export type SaveEvent = (
  env: Env,
  event: { payload: string; messages: number; statuses: number },
) => Promise<void>;

const saveInNeon: SaveEvent = async (env, event) => {
  if (!env.EDGE_DATABASE_URL) throw new Error('Falta EDGE_DATABASE_URL');
  const sql = neon(env.EDGE_DATABASE_URL);
  await sql`insert into webhook_events (source, payload, messages, statuses)
    values ('whatsapp', ${event.payload}::jsonb, ${event.messages}, ${event.statuses})`;
};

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

function internal(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(new URL(path, env.API_ORIGIN), {
    ...init,
    headers: { 'X-Proxy-Secret': env.INTERNAL_SECRET, 'Content-Type': 'application/json' },
  });
}

/** Leído + «escribiendo…» para cada mensaje nuevo, antes de que la API conteste. */
async function markRead(env: Env, messages: { phoneNumberId: string; wamid: string }[]) {
  if (!env.WA_ACCESS_TOKEN) return;
  await Promise.allSettled(
    messages.map((m) =>
      fetch(`https://graph.facebook.com/${env.WA_GRAPH_VERSION}/${m.phoneNumberId}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.WA_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          status: 'read',
          message_id: m.wamid,
          typing_indicator: { type: 'text' },
        }),
      }),
    ),
  );
}

export async function handleWebhook(
  request: Request,
  env: Env,
  ctx: Ctx,
  save: SaveEvent = saveInNeon,
): Promise<Response> {
  if (!env.WA_APP_SECRET || !env.WA_VERIFY_TOKEN) {
    return new Response('WhatsApp no está configurado', { status: 503 });
  }
  if (request.method === 'GET') {
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const challenge = verifySubscription(query, env.WA_VERIFY_TOKEN);
    return challenge === null
      ? new Response('Token de verificación inválido', { status: 403 })
      : new Response(challenge, { headers: { 'Content-Type': 'text/plain' } });
  }
  if (request.method !== 'POST') return new Response(null, { status: 405 });

  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > 1_000_000) return new Response(null, { status: 413 });
  const signature = request.headers.get(WHATSAPP_SIGNATURE_HEADER);
  if (!(await verifyWebhookSignature(raw, signature, env.WA_APP_SECRET))) {
    return new Response('Firma inválida', { status: 401 });
  }
  const text = new TextDecoder().decode(raw);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return new Response('El cuerpo no es JSON', { status: 400 });
  }
  const parsed = webhookPayloadSchema.safeParse(json);
  // Firmado por Meta pero con otra forma: se acepta para que no reintente durante días.
  if (!parsed.success) return new Response(null, { status: 200 });
  const { messages, statuses } = extractWebhook(parsed.data);
  // Si no se pudo guardar, 500: Meta reintenta.
  await save(env, { payload: text, messages: messages.length, statuses: statuses.length });
  ctx.waitUntil(
    Promise.allSettled([
      markRead(env, messages),
      internal(env, '/internal/whatsapp/drain', { method: 'POST', body: '{}' }),
    ]),
  );
  return new Response(null, { status: 200 });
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
  fetch(request: Request, env: Env, ctx: Ctx): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === WHATSAPP_WEBHOOK_PATH) return handleWebhook(request, env, ctx);
    if (pathname === '/api' || pathname.startsWith('/api/')) return proxyApi(request, env);
    return env.ASSETS.fetch(request);
  },
  scheduled(_controller: unknown, env: Env, ctx: Ctx): void {
    ctx.waitUntil(keepAwake(env));
  },
};
