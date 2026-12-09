import { describe, expect, it } from 'vitest';
import { fullName, orderText, qtyStep, validQty } from './chat-catalog-view.js';

describe('fullName', () => {
  it('suma la marca si el nombre no la dice', () => {
    expect(fullName({ name: 'Yerba 1 kg', brand: 'Playadito' })).toBe('Yerba 1 kg Playadito');
  });
  it('no repite la marca ni inventa una', () => {
    expect(fullName({ name: 'Coca-Cola 2,25 l', brand: 'coca-cola' })).toBe('Coca-Cola 2,25 l');
    expect(fullName({ name: 'Pan francés', brand: null })).toBe('Pan francés');
  });
});

describe('orderText', () => {
  it('por unidad: «quiero N nombre»', () => {
    expect(orderText({ name: 'Yerba 1 kg', brand: 'Playadito', unit: 'unit' }, 2)).toBe(
      'quiero 2 Yerba 1 kg Playadito',
    );
  });
  it('por kilo o litro: con la unidad y coma decimal', () => {
    expect(orderText({ name: 'Pan francés', brand: null, unit: 'kg' }, 1.5)).toBe(
      'quiero 1,5 kg de Pan francés',
    );
    expect(orderText({ name: 'Leche suelta', brand: null, unit: 'l' }, 2)).toBe(
      'quiero 2 l de Leche suelta',
    );
  });
});

describe('validQty', () => {
  it('acepta enteros por unidad y medios por kilo', () => {
    expect(qtyStep('unit')).toBe(1);
    expect(validQty('unit', 3)).toBe(3);
    expect(validQty('kg', 0.5)).toBe(0.5);
  });
  it('rechaza cero, vacío y fracciones que no van', () => {
    expect(validQty('unit', 0)).toBeNull();
    expect(validQty('unit', null)).toBeNull();
    expect(validQty('unit', 1.5)).toBeNull();
    expect(validQty('kg', 0.3)).toBeNull();
  });
});
