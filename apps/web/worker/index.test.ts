import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { keepAwake, proxyApi, type Env } from './index.js';

const env: Env = {
  ASSETS: { fetch: () => Promise.resolve(new Response('index')) },
  API_ORIGIN: 'https://api.test',
  INTERNAL_SECRET: 'secreto-interno',
};

const ctx = () => ({ waitUntil: () => undefined });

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
    expect(headers.get('x-proxy-public')).toBe('1');
  });

  it('no deja cambiar de host ni llegar a /internal (el secreto no sale de la API)', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('ok')));
    vi.stubGlobal('fetch', fetchMock);
    for (const path of [
      '/api//evil.com/x',
      '/api/\\evil.com',
      '/api/internal/x',
      '/api/internal',
      '/api/Internal/replenishment/run',
      '/api/INTERNAL/x',
      '/api/%69nternal/x',
      '/api/%49nternal/x',
      '/api/%2569nternal/x',
      '/api/internal%2Fx',
      '/api/v1/../Internal/x',
    ]) {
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
