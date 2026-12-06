import { describe, expect, it } from 'vitest';
import { receiptIssues } from './receipt.js';

const order = { total: 12500, confirmedAt: new Date('2026-12-06T15:00:00Z') };
const business = { alias: 'FASTTRACK.DEMO', cbu: null };
const ok = {
  isTransferReceipt: true,
  amount: 12500,
  date: '2026-12-06',
  destination: 'fasttrack.demo',
  operationNumber: '0001234',
};

describe('receiptIssues', () => {
  it('sin diferencias si coincide monto, alias (sin importar mayúsculas ni puntos) y fecha', () => {
    expect(receiptIssues(ok, order, business, null)).toEqual([]);
  });

  it('marca monto, destino, fecha anterior y número repetido', () => {
    const issues = receiptIssues(
      { ...ok, amount: 12000, destination: 'otro.alias', date: '2026-11-30' },
      order,
      business,
      7,
    );
    expect(issues).toEqual([
      'Monto distinto: 12000.00 en vez de 12500.00',
      'Destino distinto: otro.alias',
      'Número de operación repetido (ya figura en el pedido #7)',
      'Fecha anterior al pedido: 2026-11-30',
    ]);
  });

  it('acepta el CBU como destino', () => {
    const issues = receiptIssues(
      { ...ok, destination: '0000003100012345678901' },
      order,
      { alias: 'FASTTRACK.DEMO', cbu: '0000003100012345678901' },
      null,
    );
    expect(issues).toEqual([]);
  });

  it('avisa lo que no se pudo leer y si no parece un comprobante', () => {
    expect(receiptIssues(null, order, business, null)).toEqual([
      'No se pudo leer el comprobante: revisalo a mano',
    ]);
    expect(receiptIssues({ isTransferReceipt: false }, order, business, null)).toEqual([
      'No parece un comprobante de transferencia',
      'No se leyó el monto',
      'No se leyó el destino',
      'No se leyó el número de operación',
    ]);
  });
});
