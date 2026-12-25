import { describe, expect, it } from 'vitest';
import { HEALTH_PATH, healthResponseSchema } from './health.ts';

describe('health', () => {
  it('expone la ruta de salud', () => {
    expect(HEALTH_PATH).toBe('/health');
  });

  it('valida la respuesta de salud', () => {
    expect(healthResponseSchema.safeParse({ status: 'ok', db: 'up' }).success).toBe(true);
    expect(healthResponseSchema.safeParse({ status: 'ok' }).success).toBe(false);
  });
});
