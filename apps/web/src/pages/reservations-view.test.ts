import type { Reservation } from '@fasttrack/shared';
import { describe, expect, it } from 'vitest';
import {
  expiresIn,
  isNewReservation,
  isUrgent,
  openCount,
  partialLines,
  productName,
  withProduct,
} from './reservations-view.js';

const now = new Date('2026-12-10T15:00:00Z');
const later = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

const reservation = (id: string, lines: [string, number][]): Reservation => ({
  id,
  number: 1,
  status: 'confirmed',
  fulfillment: 'pickup',
  scheduledFor: '2026-12-10',
  reservedUntil: later(60),
  total: 100,
  customerName: null,
  customerPhone: null,
  zone: null,
  confirmedAt: now,
  closedAt: null,
  lines: lines.map(([productId, quantity]) => ({
    productId,
    product: `Producto ${productId}`,
    quantity,
    deliveredQuantity: null,
    unitPrice: 10,
  })),
});

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';

describe('vence en', () => {
  it('muestra días, horas y minutos según lo que falte', () => {
    expect(expiresIn(later(40), now)).toBe('vence en 40 min');
    expect(expiresIn(later(135), now)).toBe('vence en 2 h 15 min');
    expect(expiresIn(later(120), now)).toBe('vence en 2 h');
    expect(expiresIn(later(1440 + 180), now)).toBe('vence en 1 día 3 h');
    expect(expiresIn(later(2 * 1440), now)).toBe('vence en 2 días');
  });

  it('vencida o sin vencimiento', () => {
    expect(expiresIn(later(-5), now)).toBe('vencida');
    expect(expiresIn(null, now)).toBeNull();
  });

  it('urgente con menos de una hora', () => {
    expect(isUrgent(later(59), now)).toBe(true);
    expect(isUrgent(later(61), now)).toBe(false);
    expect(isUrgent(null, now)).toBe(false);
  });
});

describe('filtro por producto desde Stock', () => {
  const list = [reservation('1', [[A, 1]]), reservation('2', [[B, 2]])];

  it('deja solo las reservas con ese producto', () => {
    expect(withProduct(list, A).map((r) => r.id)).toEqual(['1']);
    expect(withProduct(list, null)).toHaveLength(2);
    expect(productName(list, B)).toBe(`Producto ${B}`);
  });
});

describe('insignia y aviso', () => {
  it('cuenta las reservas abiertas', () => {
    expect(openCount({ pickup: 2, delivery: 1, expiredToday: 4, lastConfirmedAt: null })).toBe(3);
    expect(openCount(undefined)).toBe(0);
  });

  it('avisa solo si cambió la última confirmación después de la primera consulta', () => {
    expect(isNewReservation(undefined, now)).toBe(false);
    expect(isNewReservation(null, now)).toBe(true);
    expect(isNewReservation(now, now)).toBe(false);
    expect(isNewReservation(now, later(1))).toBe(true);
    expect(isNewReservation(now, null)).toBe(false);
  });
});

describe('retirado parcial', () => {
  const r = reservation('1', [
    [A, 3],
    [B, 2],
  ]);

  it('sin cambios se lleva todo', () => {
    expect(partialLines(r, {})).toBeNull();
    expect(partialLines(r, { [A]: 3 })).toBeNull();
  });

  it('manda las cantidades de cada línea y no pasa de lo reservado', () => {
    expect(partialLines(r, { [A]: 1 })).toEqual([
      { productId: A, quantity: 1 },
      { productId: B, quantity: 2 },
    ]);
    expect(partialLines(r, { [A]: 9, [B]: 0 })).toEqual([
      { productId: A, quantity: 3 },
      { productId: B, quantity: 0 },
    ]);
  });
});
