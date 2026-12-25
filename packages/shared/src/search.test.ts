import { describe, expect, it } from 'vitest';
import { normalizeSearchText, parseSearch, rankProducts, trigramSimilarity } from './search.ts';

// Como en `catalogo-ejemplo.csv`: tres variantes por tres tamaños, más vecinos parecidos.
const coca = (variant: string, size: string) => ({
  id: `coca ${variant} ${size}`,
  name: `Gaseosa Coca-Cola ${variant} ${size}`,
  brand: 'Coca-Cola',
  synonyms: ['coca', 'coca cola'],
});
const CATALOG = [
  ...['Original', 'Sin Azúcar', 'Light'].flatMap((v) =>
    ['500 ml', '1,5 l', '2,25 l'].map((s) => coca(v, s)),
  ),
  { id: 'fernet', name: 'Fernet Branca 750 ml', brand: 'Branca', synonyms: ['fernet'] },
  { id: 'leche', name: 'Leche entera La Serenísima 1 l', brand: 'La Serenísima' },
  { id: 'playadito', name: 'Yerba Playadito 1 kg', brand: 'Playadito' },
  { id: 'taragui', name: 'Yerba Taragüi 500 g', brand: 'Taragüi' },
  { id: 'queso', name: 'Queso cremoso', brand: null },
];

const top = (q: string) => rankProducts(q, CATALOG)[0]?.item.id;

describe('normalizeSearchText', () => {
  it('saca acentos y signos, y deja la coma decimal como punto', () => {
    expect(normalizeSearchText('Coca-Cola 2,25 L.')).toBe('coca cola 2.25 l');
    expect(normalizeSearchText('Yerba Taragüi ¿tenés?')).toBe('yerba taragui tenes');
  });
});

describe('parseSearch', () => {
  it('entiende la misma presentación escrita de muchas formas', () => {
    for (const q of ['2l', '2 l', '2 litros', '2 lts', '2lts', '2 lt.', '2000 cc', '2000ml']) {
      expect(parseSearch(q).sizes, q).toEqual([{ value: 2, dim: 'l' }]);
    }
    expect(parseSearch('medio kilo de queso')).toEqual({
      words: ['queso'],
      sizes: [{ value: 0.5, dim: 'kg' }],
    });
    expect(parseSearch('1/2 kg').sizes).toEqual([{ value: 0.5, dim: 'kg' }]);
    expect(parseSearch('500 grs').sizes).toEqual([{ value: 0.5, dim: 'kg' }]);
  });

  it('saca las palabras de relleno', () => {
    expect(parseSearch('quiero una coca de 2 litros').words).toEqual(['coca']);
  });
});

describe('trigramSimilarity', () => {
  it('da 1 si son iguales y poco si no se parecen', () => {
    expect(trigramSimilarity('coca', 'coca')).toBe(1);
    expect(trigramSimilarity('coca', 'leche')).toBe(0);
  });
});

describe('rankProducts', () => {
  it('las variantes del pedido eligen la coca original de 2,25 l', () => {
    for (const q of ['coca de 2 litros', 'cocacola 2l', 'coca cola 2 lts', 'Coca-Cola 2,25']) {
      expect(top(q), q).toBe('coca Original 2,25 l');
    }
  });

  it('respeta la variante y el tamaño que se nombran', () => {
    expect(top('coca sin azucar 1,5')).toBe('coca Sin Azúcar 1,5 l');
    expect(top('coca light de medio litro')).toBe('coca Light 500 ml');
    expect(top('coca zero 500cc')).toBe('coca Original 500 ml');
  });

  it('tolera errores de tipeo y prefijos', () => {
    expect(top('yerva playadito')).toBe('playadito');
    expect(top('cocacla 2 l')).toBe('coca Original 2,25 l');
    expect(top('ferne')).toBe('fernet');
    expect(top('ques cremoso')).toBe('queso');
  });

  it('elige por tamaño entre productos con las mismas palabras', () => {
    expect(top('yerba de medio kilo')).toBe('taragui');
    expect(top('yerba 1 kilo')).toBe('playadito');
  });

  it('no trae lo que no se parece', () => {
    expect(rankProducts('pilas AA', CATALOG)).toEqual([]);
    expect(rankProducts('NUEVO-1', CATALOG)).toEqual([]); // el 1 solo no alcanza
    expect(rankProducts('coca', CATALOG).every((r) => r.item.id.startsWith('coca'))).toBe(true);
  });

  it('sin palabras ordena por tamaño y deja todo', () => {
    expect(rankProducts('', CATALOG)).toHaveLength(CATALOG.length);
    expect(rankProducts('750 ml', CATALOG)[0]?.item.id).toBe('fernet');
  });
});
