import type { DemoBusinessOrder } from '@fasttrack/shared';
import { describe, expect, it } from 'vitest';
import { changedProducts, diffOrders, orderNotice, statusText } from './demo-business-view.js';

const P = '00000000-0000-4000-8000-0000000000a1';
const cart: DemoBusinessOrder = {
  id: '00000000-0000-4000-8000-000000000001',
  number: 12,
  status: 'cart',
  fulfillment: 'pickup',
  scheduledFor: '2026-12-10',
  reservedUntil: null,
  total: 3200,
  zone: null,
  updatedAt: new Date('2026-12-09T15:00:00Z'),
  lines: [{ productId: P, product: 'Coca-Cola 2,25 l', quantity: 1 }],
};

describe('vista del negocio de la demo', () => {
  it('nombra el estado como lo ve el negocio', () => {
    expect(statusText(cart)).toBe('Armando carrito');
    expect(statusText({ status: 'confirmed', fulfillment: 'pickup' })).toBe('Reservado');
    expect(statusText({ status: 'confirmed', fulfillment: 'delivery' })).toBe('Esperando pago');
  });

  it('avisa el carrito armado, la reserva confirmada, cancelada y el cambio de día', () => {
    expect(orderNotice(undefined, cart)).toBe('Carrito #12 armado');
    const confirmed = { ...cart, status: 'confirmed' };
    expect(orderNotice(cart, confirmed)).toBe('Reserva #12 confirmada');
    expect(orderNotice(confirmed, { ...confirmed, status: 'cancelled' })).toBe(
      'Reserva #12 cancelada',
    );
    expect(orderNotice(confirmed, { ...confirmed, scheduledFor: '2026-12-11' })).toMatch(
      /^Reserva #12 pasó al \S+ 11\/12$/,
    );
    expect(
      orderNotice(cart, {
        ...cart,
        lines: [{ productId: P, product: 'Coca-Cola 2,25 l', quantity: 2 }],
      }),
    ).toBe('Carrito #12 actualizado');
    expect(orderNotice(cart, { ...cart, fulfillment: 'delivery', status: 'confirmed' })).toBe(
      'Pedido #12 confirmado',
    );
    expect(orderNotice(cart, { ...cart, updatedAt: new Date() })).toBeNull();
  });

  it('la primera lectura no resalta; después, solo lo nuevo o cambiado', () => {
    expect(diffOrders(undefined, [cart])).toEqual({ changed: [], notices: [] });
    const other = { ...cart, id: '00000000-0000-4000-8000-000000000002', number: 13 };
    const next = [{ ...cart, status: 'confirmed' }, other];
    const diff = diffOrders([cart], next);
    expect(diff).toEqual({
      changed: [cart.id, other.id],
      notices: ['Reserva #12 confirmada', 'Carrito #13 armado'],
    });
    expect(diffOrders(next, next).changed).toEqual([]);
    expect([...changedProducts(next, [cart.id])]).toEqual([P]);
  });
});
