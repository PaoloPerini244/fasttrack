import { describe, expect, it } from 'vitest';
import { toCatalogItem } from './catalog.js';

type Found = Parameters<typeof toCatalogItem>[0];

const product = {
  id: '6f1d1c1e-0000-4000-8000-000000000001',
  name: 'Coca-Cola 2,25 l',
  brandName: 'Coca-Cola',
  categoryName: 'Bebidas',
  unit: 'unit',
  price: 3200,
  sku: 'COCA225',
  vatRate: 21,
} as unknown as Found;

describe('catálogo público', () => {
  it('muestra solo nombre, marca, categoría, unidad y precio', () => {
    expect(toCatalogItem(product)).toEqual({
      id: '6f1d1c1e-0000-4000-8000-000000000001',
      name: 'Coca-Cola 2,25 l',
      brand: 'Coca-Cola',
      category: 'Bebidas',
      unit: 'unit',
      price: 3200,
    });
  });

  it('un producto sin precio no se muestra', () => {
    expect(toCatalogItem({ ...product, price: null })).toBeNull();
  });
});
