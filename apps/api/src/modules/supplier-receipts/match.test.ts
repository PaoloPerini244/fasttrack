import { describe, expect, it } from 'vitest';
import { bestOrder, findLine, matchOrder, norm } from './service.js';

const line = (
  id: string,
  name: string,
  pending: number,
  unitCost: number,
  extra: string[] = [],
) => ({
  id,
  productId: `p-${id}`,
  name,
  unit: 'unit',
  pending,
  unitCost,
  keys: [name, `SKU-${id}`, ...extra].map(norm),
});
const order = (id: string, lines: ReturnType<typeof line>[]) => ({ id, number: 1, lines });

const coca = line('1', 'Coca-Cola 2,25 L', 24, 1500, ['7790895000997']);
const fernet = line('2', 'Fernet Branca 750 ml', 6, 9000);
const yerba = line('3', 'Yerba Playadito 1 kg', 10, 3000);

describe('reconocer el producto', () => {
  it('por nombre sin tildes ni signos, SKU o código de barras', () => {
    expect(findLine([coca, fernet], 'coca cola 2.25 l')).toBe(coca);
    expect(findLine([coca, fernet], 'COCA-COLA 2,25 l')).toBe(coca);
    expect(findLine([coca, fernet], 'sku-2')).toBe(fernet);
    expect(findLine([coca, fernet], '7790895000997')).toBe(coca);
  });
  it('por parte del nombre solo si no es ambiguo', () => {
    expect(findLine([coca, fernet], 'Fernet')).toBe(fernet);
    const fernetLitro = line('4', 'Fernet Branca 1 L', 6, 12000);
    expect(findLine([fernet, fernetLitro], 'Fernet Branca')).toBeUndefined();
  });
});

describe('cruzar con la orden', () => {
  it('coincide si la cantidad no supera lo pendiente y el precio está dentro de la tolerancia', () => {
    const lines = matchOrder(
      order('a', [coca, fernet]),
      [
        { product: 'Coca-Cola 2,25 L', quantity: 24, unitCost: 1520 },
        { product: 'Fernet', quantity: 3 },
      ],
      0.02,
    );
    expect(lines.map((l) => l.issues)).toEqual([[], []]);
    // Sin precio en el mensaje, el de la orden.
    expect(lines[1]?.unitCost).toBe(9000);
  });
  it('marca cada diferencia', () => {
    const lines = matchOrder(
      order('a', [coca, fernet]),
      [
        { product: 'Coca-Cola 2,25 L', quantity: 25 },
        { product: 'Fernet', quantity: 1, unitCost: 9500 },
        { product: 'Yerba', quantity: 2 },
        { product: 'coca-cola 2,25 l', quantity: 1.5 },
      ],
      0.02,
    );
    expect(lines.map((l) => l.issues)).toEqual([
      ['over_pending'],
      ['price_mismatch'],
      ['not_in_order'],
      ['duplicated_product', 'fractional_units'],
    ]);
  });
});

describe('elegir la orden', () => {
  it('la primera que coincide entera; si ninguna, la de más líneas que coinciden o se reconocen', () => {
    const a = order('a', [coca]);
    const b = order('b', [coca, yerba]);
    const delivered = [
      { product: 'Coca-Cola 2,25 L', quantity: 2 },
      { product: 'Yerba Playadito 1 kg', quantity: 10 },
    ];
    expect(bestOrder([a, b], delivered, 0.02)?.order.id).toBe('b');
    const over = [{ product: 'Yerba Playadito 1 kg', quantity: 99 }, ...delivered.slice(0, 1)];
    expect(bestOrder([a, b], over, 0.02)?.order.id).toBe('b');
    expect(bestOrder([], delivered, 0.02)).toBeUndefined();
  });
});
