import { describe, expect, it } from 'vitest';
import {
  groupBySupplier,
  orderMail,
  roundToPack,
  suggestedQuantity,
  type PlanLine,
} from './plan.js';

const need = {
  unit: 'unit' as const,
  available: 0,
  onOrder: 0,
  minStock: 5,
  reorderPoint: 8,
  maxStock: 20,
};

describe('reposición: cantidad a pedir', () => {
  it('pide hasta el máximo descontando lo disponible y lo ya pedido', () => {
    expect(suggestedQuantity(need)).toBe(20);
    expect(suggestedQuantity({ ...need, available: 3, onOrder: 4 })).toBe(13);
  });
  it('sin máximo, hasta el doble del punto de pedido o del mínimo', () => {
    expect(suggestedQuantity({ ...need, maxStock: null, available: 2 })).toBe(14);
    expect(suggestedQuantity({ ...need, maxStock: null, reorderPoint: null })).toBe(10);
  });
  it('por unidades redondea para arriba; a granel, a 3 decimales', () => {
    expect(suggestedQuantity({ ...need, available: 2.5 })).toBe(18);
    expect(suggestedQuantity({ ...need, unit: 'kg', available: 2.5004 })).toBe(17.5);
  });
  it('redondea para arriba a bultos enteros', () => {
    expect(roundToPack(7, 12)).toBe(12);
    expect(roundToPack(24, 12)).toBe(24);
    expect(roundToPack(1.2, 0.5)).toBe(1.5);
    expect(roundToPack(7, 1)).toBe(7);
    expect(roundToPack(0, 12)).toBe(0);
  });
  it('si ya está cubierto, no pide', () => {
    expect(suggestedQuantity({ ...need, available: 6, onOrder: 30 })).toBe(0);
  });
});

const line = (over: Partial<PlanLine>): PlanLine => ({
  itemId: 'i',
  productId: 'p',
  sku: 'SKU-1',
  productName: 'Yerba <1 kg>',
  supplierCode: null,
  unit: 'unit',
  unitCost: 0,
  branchId: 'b1',
  branchName: 'Centro',
  supplierId: 's1',
  supplierName: 'Distri',
  supplierEmail: 'ventas@distri.test',
  quantity: 3,
  ...over,
});

describe('reposición: un mail por proveedor', () => {
  it('agrupa por proveedor y sucursal y saltea las cantidades en cero', () => {
    const plans = groupBySupplier([
      line({ itemId: 'a' }),
      line({ itemId: 'b', branchId: 'b2', branchName: 'Norte' }),
      line({ itemId: 'c', supplierId: 's2', supplierName: 'Otro' }),
      line({ itemId: 'd', supplierId: 's3', quantity: 0 }),
    ]);
    expect(plans.map((p) => p.supplierId)).toEqual(['s1', 's2']);
    expect(plans[0]?.branches.map((b) => b.lines.length)).toEqual([1, 1]);
  });
  it('el mail lleva el número de orden y escapa los nombres', () => {
    const [plan] = groupBySupplier([line({})]);
    if (!plan) throw new Error('sin plan');
    const mail = orderMail('Almacén', plan, new Map([['b1', 'OC-00012']]));
    expect(mail.subject).toBe('Pedido de Almacén');
    expect(mail.html).toContain('OC-00012');
    expect(mail.html).toContain('Yerba &lt;1 kg&gt;');
    expect(mail.text).toContain('- SKU-1 Yerba <1 kg>: 3 u.');
  });
});
