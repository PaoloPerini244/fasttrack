import { describe, expect, it } from 'vitest';
import express, { type Request } from 'express';
import request from 'supertest';
import { byBodyEmailAndIp, createMemoryLimitStore, rateLimit } from './rate-limit.js';
import { errorHandler } from './errors.js';

describe('createMemoryLimitStore', () => {
  it('cuenta por ventana fija y vuelve a cero cuando termina', async () => {
    let time = 0;
    const store = createMemoryLimitStore(() => time);
    expect(await store.hit('a', 60_000)).toEqual({ count: 1, resetAt: 60_000 });
    time = 15_000;
    expect(await store.hit('a', 60_000)).toEqual({ count: 2, resetAt: 60_000 });
    expect((await store.hit('b', 60_000)).count).toBe(1);
    time = 60_000;
    expect((await store.hit('a', 60_000)).count).toBe(1);
  });

  it('con slide, cada intento estira la ventana', async () => {
    let time = 0;
    const store = createMemoryLimitStore(() => time);
    await store.hit('a', 1000, true);
    time = 900;
    expect(await store.hit('a', 1000, true)).toEqual({ count: 2, resetAt: 1900 });
    time = 1500;
    expect(await store.count('a')).toBe(2);
  });
});

describe('rateLimit', () => {
  it('deja pasar hasta el límite y frena el siguiente con Retry-After', async () => {
    const app = express();
    app.locals.limitStore = createMemoryLimitStore();
    app.get(
      '/',
      rateLimit('prueba', { limit: 2, windowMs: 60_000 }, () => 'k'),
      (_req, res) => {
        res.sendStatus(204);
      },
    );
    app.use(errorHandler);
    await request(app).get('/').expect(204);
    await request(app).get('/').expect(204);
    const res = await request(app).get('/').expect(429);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('byBodyEmailAndIp', () => {
  it('separa la misma cuenta por IP', () => {
    const req = (ip: string) =>
      ({ ip, body: { email: ' Ana@Example.com ' } }) as unknown as Request;
    expect(byBodyEmailAndIp(req('203.0.113.9'))).toBe('ana@example.com|203.0.113.9');
    expect(byBodyEmailAndIp(req('198.51.100.7'))).not.toBe(byBodyEmailAndIp(req('203.0.113.9')));
    expect(byBodyEmailAndIp({ ip: '1.1.1.1', body: {} } as unknown as Request)).toBeUndefined();
  });
});
