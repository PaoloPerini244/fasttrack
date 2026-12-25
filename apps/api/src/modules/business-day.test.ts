import { expect, it } from 'vitest';
import { businessDate } from './business-day.js';

it('a las 21:30 de Argentina todavía es hoy, aunque en UTC ya sea mañana', () => {
  expect(businessDate(new Date('2026-12-25T00:30:00Z'))).toBe('2026-12-24');
  expect(businessDate(new Date('2026-12-25T03:00:00Z'))).toBe('2026-12-25');
});
