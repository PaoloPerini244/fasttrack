import { apiErrorSchema, HEALTH_PATH } from '@fasttrack/shared';
import express from 'express';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { pino } from 'pino';
import { pinoHttp } from 'pino-http';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Db } from '../db/index.js';
import type { Database } from '../db/types.js';
import { createApp } from './app.js';
import { AppError, errorHandler } from './errors.js';
import { createMemoryLimitStore } from './rate-limit.js';

const logger = pino({ level: 'silent' });

function fakeDb(fail: boolean): Db {
  class Driver extends DummyDriver {
    override acquireConnection() {
      if (fail) return Promise.reject(new Error('sin base'));
      return super.acquireConnection();
    }
  }
  return new Kysely<Database>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new Driver(),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}

describe('health', () => {
  it('responde 200 con la base arriba', async () => {
    const res = await request(createApp({ db: fakeDb(false), logger })).get(HEALTH_PATH);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', db: 'up' });
  });

  it('responde 503 con la base caída', async () => {
    const res = await request(createApp({ db: fakeDb(true), logger })).get(HEALTH_PATH);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'degraded', db: 'down' });
  });

  it('responde 404 con el formato de error en rutas inexistentes', async () => {
    const res = await request(createApp({ db: fakeDb(false), logger })).get('/nada');
    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({ error: { code: 'not_found' } });
  });
});

describe('auth sin base', () => {
  const app = () => createApp({ db: fakeDb(true), logger, limitStore: createMemoryLimitStore() });

  it('sin cookie de sesión responde 401', async () => {
    for (const path of ['/v1/auth/me', '/v1/users', '/v1/branches']) {
      const res = await request(app()).get(path);
      expect(res.status, path).toBe(401);
      expect(res.body).toMatchObject({ error: { code: 'unauthorized' } });
    }
  });

  it('rechaza cambios que no viajan como JSON (CSRF)', async () => {
    const res = await request(app())
      .post('/v1/auth/login')
      .type('form')
      .send('email=a@b.co&password=x');
    expect(res.status).toBe(415);
  });

  it('valida el cuerpo del login', async () => {
    const res = await request(app()).post('/v1/auth/login').send({ email: 'no-es-mail' });
    expect(res.status).toBe(422);
  });

  it('manda cabeceras de seguridad', async () => {
    const res = await request(app()).get(HEALTH_PATH);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });
});

describe('detrás del Worker de Cloudflare', () => {
  const secret = 'x'.repeat(32);
  const app = createApp({
    db: fakeDb(false),
    logger,
    limitStore: createMemoryLimitStore(),
    internalSecret: secret,
    version: 'abc1234',
  });

  it('/health queda abierto (lo usa Render) y dice el commit', async () => {
    const res = await request(app).get(HEALTH_PATH);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 'abc1234' });
  });

  it('sin el secreto del proxy no atiende nada más', async () => {
    const res = await request(app).get('/v1/auth/me');
    expect(res.status).toBe(403);
    const wrong = await request(app).get('/v1/auth/me').set('X-Proxy-Secret', 'y'.repeat(32));
    expect(wrong.status).toBe(403);
  });

  it('con el secreto pasa', async () => {
    const me = await request(app).get('/v1/auth/me').set('X-Proxy-Secret', secret);
    expect(me.status).toBe(401);
  });

  it('la baja de los mails de la demo no pide sesión (la usa el enlace del mail)', async () => {
    const res = await request(app)
      .post('/v1/demo/mail/unsubscribe')
      .set('X-Proxy-Secret', secret)
      .send({ token: 'corto' });
    // Sin sesión no da 401: llega a la ruta, que valida el token.
    expect(res.status).toBe(422);
  });

  it('sin DEMO_VIEWER_EMAIL no existe la entrada a la demo', async () => {
    const res = await request(app).post('/v1/auth/demo').set('X-Proxy-Secret', secret).send({});
    // Cae en las rutas que piden sesión: no hay sesión de demo que obtener.
    expect(res.status).toBe(401);
    expect(res.get('set-cookie')).toBeUndefined();
  });
});

describe('/internal', () => {
  const run = vi.fn(() => Promise.resolve([]));
  const app = createApp({
    db: fakeDb(false),
    logger,
    limitStore: createMemoryLimitStore(),
    internalSecret: 'secreto',
    runReplenishment: run,
  });
  const post = (path: string) =>
    request(app)
      .post(path)
      .set('x-proxy-secret', 'secreto')
      .set('content-type', 'application/json');

  it('no atiende lo que entra por el Worker, ni con mayúsculas', async () => {
    for (const path of ['/internal/replenishment/run', '/Internal/replenishment/run']) {
      expect((await post(path).set('x-proxy-public', '1').send('{}')).status, path).toBe(404);
      expect((await post(path).set('x-client-ip', '1.2.3.4').send('{}')).status, path).toBe(404);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it('directo a la API y con el secreto, sí', async () => {
    expect((await post('/internal/replenishment/run').send('{}')).status).toBe(200);
    expect(run).toHaveBeenCalledOnce();
  });

  it('un JSON mal formado es un 400, no un 500', async () => {
    expect((await post('/internal/replenishment/run').send('{mal')).status).toBe(400);
  });
});

describe('errorHandler', () => {
  function appThatThrows(err: unknown) {
    const app = express();
    app.use(pinoHttp({ logger }));
    app.get('/', () => {
      throw err;
    });
    app.use(errorHandler);
    return app;
  }

  it('convierte un ZodError en 422 con los campos', async () => {
    const parsed = z.object({ name: z.string() }).safeParse({});
    const res = await request(appThatThrows(parsed.error)).get('/');
    expect(res.status).toBe(422);
    const { error } = apiErrorSchema.parse(res.body);
    expect(error.code).toBe('validation_error');
    expect(error.issues?.[0]?.path).toBe('name');
  });

  it('respeta el estado de un AppError', async () => {
    const res = await request(appThatThrows(new AppError(409, 'conflict', 'Ya existe'))).get('/');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: { code: 'conflict', message: 'Ya existe' } });
  });

  it('convierte un unique de Postgres en 409', async () => {
    const res = await request(
      appThatThrows(Object.assign(new Error('dup'), { code: '23505' })),
    ).get('/');
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'conflict' } });
  });

  it('oculta el detalle de un error inesperado', async () => {
    const res = await request(appThatThrows(new Error('secreto'))).get('/');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'internal_error', message: 'Error interno' } });
  });
});

describe('MCP con OAuth', () => {
  const app = () => createApp({ db: fakeDb(true), logger, limitStore: createMemoryLimitStore() });

  it('publica los metadatos de OAuth con PKCE y registro dinámico', async () => {
    const res = await request(app()).get('/.well-known/oauth-authorization-server');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      issuer: 'http://localhost:3000/',
      authorization_endpoint: 'http://localhost:3000/authorize',
      token_endpoint: 'http://localhost:3000/token',
      registration_endpoint: 'http://localhost:3000/register',
      code_challenge_methods_supported: ['S256'],
    });
    const resource = await request(app()).get('/.well-known/oauth-protected-resource/mcp');
    expect(resource.body).toMatchObject({ resource: 'http://localhost:3000/mcp' });
  });

  it('/mcp sin token responde 401 y dice dónde autorizarse', async () => {
    const res = await request(app())
      .post('/mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('oauth-protected-resource/mcp');
  });
});
