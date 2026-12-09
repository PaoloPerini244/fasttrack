import { DEMO_CHAT_PATH } from '@fasttrack/shared';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { errorHandler } from '../../http/errors.js';
import { createMemoryLimitStore } from '../../http/rate-limit.js';
import { demoChatRoutes } from './routes.js';

function app(deps?: Parameters<typeof demoChatRoutes>[0]) {
  const a = express();
  a.locals.limitStore = createMemoryLimitStore();
  a.use(express.json());
  a.use(DEMO_CHAT_PATH, demoChatRoutes(deps));
  a.use(errorHandler);
  return a;
}

const sessionId = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';

describe('POST /v1/demo/chat', () => {
  it('sin LLM configurado responde 503', async () => {
    const res = await request(app()).post(DEMO_CHAT_PATH).send({ sessionId, text: 'hola' });
    expect(res.status).toBe(503);
  });

  it('valida el cuerpo: sesión, texto o botón', async () => {
    const deps = {} as Parameters<typeof demoChatRoutes>[0];
    const bad = [
      { text: 'hola' },
      { sessionId: 'x', text: 'hola' },
      { sessionId },
      { sessionId, text: 'hola', choice: `confirmar:${sessionId}` },
      { sessionId, choice: 'borrar:todo' },
      { sessionId, choice: `dia:${sessionId}:mañana` },
      { sessionId, text: 'x'.repeat(501) },
    ];
    for (const body of bad) {
      const res = await request(app(deps)).post(DEMO_CHAT_PATH).send(body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
  });

  it('limita los mensajes por IP y minuto', async () => {
    const a = app();
    let last = 0;
    for (let i = 0; i < 11; i += 1) {
      last = (await request(a).post(DEMO_CHAT_PATH).send({ sessionId, text: 'hola' })).status;
    }
    expect(last).toBe(429);
  });
});

describe('códigos de invitación', () => {
  it('se generan con el formato FT-XXXX-XXXX-XXXX y el hash ignora guiones y mayúsculas', async () => {
    const { generateDemoCode, hashDemoCode } = await import('./invites.js');
    const code = generateDemoCode();
    expect(code).toMatch(/^FT-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(hashDemoCode(code.toLowerCase().replaceAll('-', ''))).toBe(hashDemoCode(code));
    expect(generateDemoCode()).not.toBe(code);
  });
});
