import { describe, expect, it } from 'vitest';
import { orderUpdateText } from './notify.js';

describe('orderUpdateText', () => {
  it('arma el aviso de cada estado con el número de pedido', () => {
    expect(orderUpdateText('paid', 12, null)).toContain('#12');
    expect(orderUpdateText('on_the_way', 12, null)).toBe('Tu pedido *#12* está en camino.');
    expect(orderUpdateText('cancelled', 3, 'sin stock')).toContain(': sin stock');
    expect(orderUpdateText('confirmed', 3, 'monto distinto')).toContain('(monto distinto)');
  });

  it('no avisa los estados que ya contestó el bot', () => {
    expect(orderUpdateText('payment_reported', 1, null)).toBeNull();
    expect(orderUpdateText('cart', 1, null)).toBeNull();
  });
});
