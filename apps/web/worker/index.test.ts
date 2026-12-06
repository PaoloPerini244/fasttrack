import { signWebhookBody } from '@fasttrack/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { handleWebhook, keepAwake, proxyApi, type Env, type SaveEvent } from './index.js';

const env: Env = {
  ASSETS: { fetch: () => Promise.resolve(new Response('index')) },
  API_ORIGIN: 'https://api.test',
  INTERNAL_SECRET: 'secreto-interno',
  WA_APP_SECRET: 'app-secret',
  WA_VERIFY_TOKEN: 'token-de-verificacion',
  WA_ACCESS_TOKEN: 'wa-token',
  WA_GRAPH_VERSION: 'v27.0',
};

const payload = JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: '1',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '1', phone_number_id: 'PNID' },
            contacts: [{ wa_id: '5491100000000', profile: { name: 'Ana' } }],
            messages: [
              {
                from: '5491100000000',
                id: 'wamid.1',
                timestamp: '1700000000',
                type: 'text',
                text: { body: 'hola' },
              },
            ],
          },
        },
      ],
    },
  ],
});

function ctx() {
  const pending: Promise<unknown>[] = [];
  return { waitUntil: (p: Promise<unknown>) => pending.push(p), pending };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('proxy de /api', () => {
  it('saca el prefijo, pone el secreto y la IP real, y descarta las cabeceras del cliente', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', fetchMock);
    const request = new Request('https://fasttrack.test/api/v1/auth/me?x=1', {
      headers: { 'CF-Connecting-IP': '1.2.3.4', 'X-Proxy-Secret': 'falso' },
    });
    await proxyApi(request, env);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('https://api.test/v1/auth/me?x=1');
    const headers = new Headers(init.headers);
    expect(headers.get('x-proxy-secret')).toBe('secreto-interno');
    expect(headers.get('x-client-ip')).toBe('1.2.3.4');
  });

  it('no deja cambiar de host ni llegar a /internal (el secreto no sale de la API)', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', fetchMock);
    for (const path of ['/api//evil.com/x', '/api/\\evil.com', '/api/internal/whatsapp/drain']) {
      const res = await proxyApi(new Request(`https://fasttrack.test${path}`), env);
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lo demás va a los archivos del build', async () => {
    const res = await worker.fetch(new Request('https://fasttrack.test/pedidos'), env, ctx());
    expect(await res.text()).toBe('index');
  });
});

describe('webhook de WhatsApp', () => {
  it('verifica la suscripción con el token', async () => {
    const url =
      'https://f.test/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=token-de-verificacion&hub.challenge=42';
    const res = await handleWebhook(new Request(url), env, ctx());
    expect(await res.text()).toBe('42');
  });

  it('rechaza una firma inválida sin guardar nada', async () => {
    const save = vi.fn<SaveEvent>();
    const request = new Request('https://f.test/webhooks/whatsapp', {
      method: 'POST',
      body: payload,
      headers: { 'x-hub-signature-256': 'sha256=00' },
    });
    const res = await handleWebhook(request, env, ctx(), save);
    expect(res.status).toBe(401);
    expect(save).not.toHaveBeenCalled();
  });

  it('guarda el evento, responde 200 y después marca leído y avisa a la API', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}')));
    vi.stubGlobal('fetch', fetchMock);
    const save = vi.fn<SaveEvent>(() => Promise.resolve());
    const c = ctx();
    const request = new Request('https://f.test/webhooks/whatsapp', {
      method: 'POST',
      body: payload,
      headers: { 'x-hub-signature-256': await signWebhookBody(payload, 'app-secret') },
    });
    const res = await handleWebhook(request, env, c, save);
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledWith(env, { payload, messages: 1, statuses: 0 });
    await Promise.all(c.pending);
    const urls = fetchMock.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(urls).toContain('https://graph.facebook.com/v27.0/PNID/messages');
    expect(urls).toContain('https://api.test/internal/whatsapp/drain');
  });

  it('si no se pudo guardar, falla para que Meta reintente', async () => {
    const save = vi.fn<SaveEvent>(() => Promise.reject(new Error('sin base')));
    const request = new Request('https://f.test/webhooks/whatsapp', {
      method: 'POST',
      body: payload,
      headers: { 'x-hub-signature-256': await signWebhookBody(payload, 'app-secret') },
    });
    await expect(handleWebhook(request, env, ctx(), save)).rejects.toThrow('sin base');
  });
});

describe('cron', () => {
  it('avisa recién al segundo intento fallido', async () => {
    const fetchMock = vi.fn((url: URL | string) =>
      Promise.resolve(new Response(null, { status: String(url).includes('ntfy') ? 200 : 503 })),
    );
    const result = await keepAwake(
      { ...env, ALERT_WEBHOOK_URL: 'https://ntfy.sh/x' },
      fetchMock as unknown as typeof fetch,
    );
    expect(result).toEqual({ ok: false, alerted: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('no avisa si la API contesta', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })));
    expect(await keepAwake(env, fetchMock as unknown as typeof fetch)).toEqual({
      ok: true,
      alerted: false,
    });
  });
});
