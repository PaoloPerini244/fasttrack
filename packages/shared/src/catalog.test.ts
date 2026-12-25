import { describe, expect, it } from 'vitest';
import {
  productStockStatus,
  stockStatus,
  classifyBarcode,
  gs1CheckDigit,
  parseCsv,
  parseDecimal,
  parseImportCsv,
  parseScaleBarcode,
  productInputSchema,
} from './catalog.ts';

describe('códigos de barras', () => {
  it('calcula el dígito verificador GS1', () => {
    expect(gs1CheckDigit('779000000001')).toBe(0);
    expect(gs1CheckDigit('400638133393')).toBe(1); // 4006381333931
    expect(gs1CheckDigit('9638507')).toBe(4); // EAN-8 96385074
  });

  it('acepta GS1 con el verificador bien y rechaza el que no coincide', () => {
    expect(classifyBarcode('4006381333931')).toEqual({ kind: 'ean13' });
    expect(classifyBarcode('96385074')).toEqual({ kind: 'ean8' });
    expect(classifyBarcode('036000291452')).toEqual({ kind: 'upca' });
    expect(classifyBarcode('4006381333932')).toEqual({
      error: 'El dígito verificador no coincide',
    });
  });

  it('un código con letras u otro largo es interno', () => {
    expect(classifyBarcode('INT-0042')).toEqual({ kind: 'internal' });
    expect(classifyBarcode('12345')).toEqual({ kind: 'internal' });
    expect(classifyBarcode('con espacio')).toHaveProperty('error');
  });

  it('lee una etiqueta de balanza: PLU y kilos', () => {
    const body = '200004201250'; // PLU 42, 1250 g
    const code = body + String(gs1CheckDigit(body));
    expect(parseScaleBarcode(code)).toEqual({ plu: '42', kg: 1.25 });
    expect(parseScaleBarcode('4006381333931')).toBeNull();
    expect(parseScaleBarcode(body + String((gs1CheckDigit(body) + 1) % 10))).toBeNull();
  });
});

describe('producto', () => {
  it('un pesable se vende por kilo y solo los pesables llevan PLU', () => {
    expect(
      productInputSchema.safeParse({ sku: 'a1', name: 'Queso', isWeighable: true }).success,
    ).toBe(false);
    const ok = productInputSchema.parse({
      sku: 'q-1',
      name: 'Queso',
      unit: 'kg',
      isWeighable: true,
      plu: '00042',
    });
    expect(ok).toMatchObject({ sku: 'Q-1', plu: '42', vatRate: 21 });
    expect(productInputSchema.safeParse({ sku: 'a1', name: 'Yerba', plu: '1' }).success).toBe(
      false,
    );
  });
});

describe('CSV', () => {
  it('respeta comillas, comillas dobles, saltos de línea y BOM; detecta ; como separador', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","di ""hola"""\n\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'di "hola"'],
    ]);
    expect(parseCsv('a;b\n1,5;"dos\nlíneas"')).toEqual([
      ['a', 'b'],
      ['1,5', 'dos\nlíneas'],
    ]);
  });

  it('lee decimales con coma o punto', () => {
    expect(parseDecimal('1.234,50')).toBe(1234.5);
    expect(parseDecimal('99.9')).toBe(99.9);
    expect(parseDecimal('')).toBeNull();
    expect(parseDecimal('abc')).toBeNaN();
  });

  it('arma las filas del catálogo con códigos, factor y sinónimos', () => {
    const { rows, issues } = parseImportCsv(
      'SKU;Nombre;Categoría;Unidad;Pesable;PLU;Códigos;Precio;Sinónimos\n' +
        'beb-1;Fernet Branca 750 ml;Bebidas;;no;;4006381333931|4006381333931X*6;8.500,00;fernet|ferne\n' +
        'fia-1;Queso de máquina;Fiambres;kg;sí;42;;12000;\n',
    );
    expect(issues).toEqual([]);
    expect(rows[0]).toMatchObject({
      line: 2,
      sku: 'BEB-1',
      category: 'Bebidas',
      unit: 'unit',
      price: 8500,
      synonyms: ['fernet', 'ferne'],
      barcodes: [
        { code: '4006381333931', factor: 1 },
        { code: '4006381333931X', factor: 6 },
      ],
    });
    expect(rows[1]).toMatchObject({ unit: 'kg', isWeighable: true, plu: '42', vatRate: 21 });
  });

  it('dice qué columnas trae el archivo (las otras no se tocan al actualizar)', () => {
    expect(parseImportCsv('SKU;Categoría;Nombre;otra\na1;Bebidas;Uno;x').columns).toEqual([
      'sku',
      'nombre',
      'categoria',
    ]);
  });

  it('junta todos los errores con su línea y no deja pasar filas malas', () => {
    const { rows, issues } = parseImportCsv(
      'sku,nombre,codigos,pesable,precio\nA1,Uno,4006381333932,,\nA1,Dos,,quizás,-3\n,Tres,,,\n',
    );
    expect(rows.map((r) => r.sku)).toEqual([]);
    expect(issues).toEqual([
      { line: 2, message: 'Código 4006381333932: El dígito verificador no coincide' },
      { line: 3, message: 'Pesable: sí o no' },
      { line: 3, message: 'Precio: número mayor o igual a 0' },
      { line: 4, message: expect.stringMatching(/^SKU:/) as string },
    ]);
    expect(parseImportCsv('nombre\nx').issues[0]?.message).toBe('Faltan las columnas: sku');
  });
});

describe('estado del stock', () => {
  const none = { minStock: null, reorderPoint: null };
  it('sin disponible es «Sin stock», aunque no tenga mínimo cargado', () => {
    expect(stockStatus(0, none)).toBe('out');
  });
  it('bajo el mínimo o en el punto de pedido es «Bajo mínimo»', () => {
    expect(stockStatus(4, { minStock: 5, reorderPoint: null })).toBe('low');
    expect(stockStatus(8, { minStock: 5, reorderPoint: 8 })).toBe('low');
    expect(stockStatus(9, { minStock: 5, reorderPoint: 8 })).toBe('ok');
    expect(stockStatus(3, none)).toBe('ok');
  });
  it('el producto está sin stock solo si lo está en todas las sucursales', () => {
    const branch = (status: 'out' | 'low' | 'ok') => ({
      branchId: '00000000-0000-4000-8000-000000000000',
      branchName: 'Centro',
      available: 0,
      minStock: null,
      reorderPoint: null,
      maxStock: null,
      status,
    });
    expect(productStockStatus([])).toBe('out');
    expect(productStockStatus([branch('out'), branch('out')])).toBe('out');
    expect(productStockStatus([branch('out'), branch('ok')])).toBe('low');
    expect(productStockStatus([branch('ok'), branch('ok')])).toBe('ok');
  });
});
