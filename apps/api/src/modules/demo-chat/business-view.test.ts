import { DEMO_BUSINESS_VIEW_PATH } from '@fasttrack/shared';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Db } from '../../db/index.js';
import { errorHandler } from '../../http/errors.js';
import { createMemoryLimitStore } from '../../http/rate-limit.js';
import { demoBusinessViewRoutes } from './business-view.js';

function app(tenantSlug?: string) {
  const a = express();
  a.locals.limitStore = createMemoryLimitStore();
  // Sin base: los casos de acá no llegan a consultarla.
  a.use(DEMO_BUSINESS_VIEW_PATH, demoBusinessViewRoutes(null as unknown as Db, tenantSlug));
  a.use(errorHandler);
  return a;
}

describe('GET /v1/demo/business-view', () => {
  it('sin negocio de la demo responde 503', async () => {
    const res = await request(app()).get(
      `${DEMO_BUSINESS_VIEW_PATH}?sessionId=6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b`,
    );
    expect(res.status).toBe(503);
  });

  it('sin código de invitación responde 401 antes de mirar la base', async () => {
    const res = await request(app('demo')).get(
      `${DEMO_BUSINESS_VIEW_PATH}?sessionId=6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b`,
    );
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ error: { code: 'demo_code_required' } });
  });
});
