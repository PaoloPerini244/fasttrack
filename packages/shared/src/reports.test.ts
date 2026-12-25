import { describe, expect, it } from 'vitest';
import { dashboardQuerySchema } from './reports.ts';

describe('dashboardQuerySchema', () => {
  it('toma 30 días por defecto y acepta solo los períodos del tablero', () => {
    expect(dashboardQuerySchema.parse({})).toEqual({ days: 30 });
    expect(dashboardQuerySchema.parse({ days: '7' }).days).toBe(7);
    expect(dashboardQuerySchema.safeParse({ days: '12' }).success).toBe(false);
    expect(dashboardQuerySchema.safeParse({ branchId: 'x' }).success).toBe(false);
  });
});
