import { describe, expect, it } from 'vitest';
import { orderUpdateText } from './notify.js';

describe('orderUpdateText', () => {
  it('arma el aviso de cada estado con el número de pedido', () => {
    expect(orderUpdateText('paid', 12, null)).toContain('#12');
    expect(orderUpdateText('on_the_way', 12, null)).toBe('Tu pedido *#12* está en camino.');
    expect(orderUpdateText('cancelled', 3, 'sin stock')).toContain(': sin stock');
    expect(orderUpdateText('confirmed', 3, 'monto distinto')).toContain('(monto distinto)');
  });

  it('avisa el día nuevo de una reserva extendida o reactivada desde el panel', () => {
    expect(orderUpdateText('confirmed', 5, 'Nuevo día: 2026-12-12')).toBe(
      'Tu reserva *#5* quedó para el 12/12. Te la guardamos hasta el cierre de ese día.',
    );
    expect(orderUpdateText('confirmed', 5, 'Reactivada para 2026-12-14')).toContain('14/12');
  });

  it('no avisa los estados que ya contestó el bot', () => {
    expect(orderUpdateText('payment_reported', 1, null)).toBeNull();
    expect(orderUpdateText('cart', 1, null)).toBeNull();
  });
});
