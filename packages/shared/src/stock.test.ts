import { describe, expect, it } from 'vitest';
import {
  allocateFefo,
  fromMilli,
  movementInputSchema,
  toMilli,
  weightedAverageCost,
} from './stock.ts';

const lot = (lotId: string, expiresOn: string | null, available: number) => ({
  lotId,
  expiresOn,
  availableMilli: available * 1000,
});

describe('allocateFefo', () => {
  it('saca primero del lote que vence antes y sigue con el próximo', () => {
    const lots = [lot('c', null, 5), lot('b', '2027-03-01', 4), lot('a', '2027-01-15', 2)];
    expect(allocateFefo(lots, 5000)).toEqual({
      allocations: [
        { lotId: 'a', quantityMilli: 2000 },
        { lotId: 'b', quantityMilli: 3000 },
      ],
      missingMilli: 0,
    });
  });

  it('los lotes sin vencimiento salen al final', () => {
    const { allocations } = allocateFefo([lot('x', null, 10), lot('y', '2030-01-01', 1)], 2000);
    expect(allocations.map((a) => a.lotId)).toEqual(['y', 'x']);
  });

  it('saltea los vencidos cuando se pide y avisa lo que falta', () => {
    const lots = [lot('vencido', '2026-01-01', 3), lot('ok', '2027-01-01', 1)];
    expect(allocateFefo(lots, 2000, '2026-12-06')).toEqual({
      allocations: [{ lotId: 'ok', quantityMilli: 1000 }],
      missingMilli: 1000,
    });
  });

  it('ignora lotes sin disponible', () => {
    const { allocations } = allocateFefo(
      [lot('a', '2027-01-01', 0), lot('b', '2028-01-01', 1)],
      1000,
    );
    expect(allocations).toEqual([{ lotId: 'b', quantityMilli: 1000 }]);
  });
});

describe('weightedAverageCost', () => {
  it('pondera el saldo con el ingreso', () => {
    // 10 a $100 + 30 a $120 = 40 a $115
    expect(weightedAverageCost(10, 100, 30, 120)).toBe(115);
  });

  it('sin saldo (o negativo), el costo es el del ingreso', () => {
    expect(weightedAverageCost(0, 100, 5, 80)).toBe(80);
    expect(weightedAverageCost(-2, 100, 5, 80)).toBe(80);
  });
});

describe('milésimas', () => {
  it('convierte sin errores de coma flotante', () => {
    expect(toMilli('0.1') + toMilli('0.2')).toBe(toMilli('0.3'));
    expect(fromMilli(-1500)).toBe('-1.500');
  });
});

describe('movementInputSchema', () => {
  const base = {
    idempotencyKey: 'clave-12345',
    locationId: '00000000-0000-4000-8000-000000000001',
    lines: [{ productId: '00000000-0000-4000-8000-000000000002', quantity: 2 }],
  };

  it('exige costo en un ingreso por compra', () => {
    expect(movementInputSchema.safeParse({ ...base, type: 'RECEIPT' }).success).toBe(false);
    const ok = { ...base, type: 'RECEIPT', lines: [{ ...base.lines[0], unitCost: 10 }] };
    expect(movementInputSchema.safeParse(ok).success).toBe(true);
  });

  it('exige motivo en mermas y ajustes', () => {
    expect(movementInputSchema.safeParse({ ...base, type: 'WASTE' }).success).toBe(false);
    expect(
      movementInputSchema.safeParse({ ...base, type: 'WASTE', reason: 'Rotura' }).success,
    ).toBe(true);
  });

  it('solo el ajuste lleva cantidad negativa', () => {
    const neg = { ...base, lines: [{ ...base.lines[0], quantity: -1 }], reason: 'Conteo' };
    expect(movementInputSchema.safeParse({ ...neg, type: 'SALE' }).success).toBe(false);
    expect(movementInputSchema.safeParse({ ...neg, type: 'ADJUSTMENT' }).success).toBe(true);
  });

  it('no acepta más de 3 decimales', () => {
    const line = { ...base.lines[0], quantity: 1.2345 };
    expect(movementInputSchema.safeParse({ ...base, type: 'SALE', lines: [line] }).success).toBe(
      false,
    );
  });
});
