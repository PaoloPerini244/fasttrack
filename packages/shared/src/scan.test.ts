import { describe, expect, it } from 'vitest';
import { needsRecount } from './operations.ts';
import { GS, gs1Date, gtinCandidates, normalizeScan, parseGs1 } from './scan.ts';

// 07791234567898: GTIN-14 con dígito verificador correcto (0 + EAN-13 7791234567898).
const GTIN = '07791234567898';

describe('gs1Date', () => {
  it('pasa AAMMDD a fecha ISO', () => {
    expect(gs1Date('261231')).toBe('2026-12-31');
  });
  it('el día 00 es el último del mes', () => {
    expect(gs1Date('270200')).toBe('2027-02-28');
  });
  it('rechaza meses y días imposibles', () => {
    expect(gs1Date('261301')).toBeNull();
    expect(gs1Date('260231')).toBeNull();
  });
});

describe('parseGs1', () => {
  it('lee la forma cruda con GS después del lote', () => {
    expect(parseGs1(`01${GTIN}10L-55${GS}17261231`)).toEqual({
      gtin: GTIN,
      lotCode: 'L-55',
      expiresOn: '2026-12-31',
    });
  });
  it('lee la forma cruda con el lote al final y prefijo de simbología', () => {
    expect(parseGs1(`]C101${GTIN}1727063010ABC123`)).toEqual({
      gtin: GTIN,
      lotCode: 'ABC123',
      expiresOn: '2027-06-30',
    });
  });
  it('lee la forma legible con paréntesis', () => {
    expect(parseGs1(`(01)${GTIN}(17)261231(10)L1`)).toEqual({
      gtin: GTIN,
      lotCode: 'L1',
      expiresOn: '2026-12-31',
    });
  });
  it('no confunde un EAN-13 suelto ni un GTIN-14 solo', () => {
    expect(parseGs1('7791234567898')).toBeNull();
    expect(parseGs1(GTIN)).toBeNull();
  });
  it('rechaza un GTIN con dígito verificador incorrecto', () => {
    expect(parseGs1(`(01)07791234567890(10)L1`)).toBeNull();
  });
  it('rechaza un vencimiento imposible', () => {
    expect(parseGs1(`01${GTIN}17261340`)).toBeNull();
  });
});

describe('gtinCandidates', () => {
  it('prueba el GTIN-14, el EAN-13 y el UPC-A', () => {
    expect(gtinCandidates('00012345678905')).toEqual([
      '00012345678905',
      '0012345678905',
      '012345678905',
    ]);
  });
});

describe('normalizeScan', () => {
  it('saca el Enter del lector y traduce ^] a GS', () => {
    expect(normalizeScan('0107791234567898^]10L1\r\n')).toBe(`0107791234567898${GS}10L1`);
  });
});

describe('needsRecount', () => {
  const settings = { recountQuantity: 5, recountValue: 10000 };
  it('pide recuento si pasa la cantidad', () => {
    expect(needsRecount(-6000, 1, settings)).toBe(true);
  });
  it('pide recuento si pasa el valor', () => {
    expect(needsRecount(2000, 6000, settings)).toBe(true);
  });
  it('no pide recuento dentro de los dos umbrales', () => {
    expect(needsRecount(3000, 100, settings)).toBe(false);
  });
});
