import { describe, expect, it } from 'vitest';
import { adjustmentDelta, formatDelta } from './stock-adjust.js';

describe('adjustmentDelta', () => {
  it('resta el físico a lo contado, sin errores de coma', () => {
    expect(adjustmentDelta('12.000', 15)).toBe(3);
    expect(adjustmentDelta('0.300', 0.1)).toBe(-0.2);
    expect(adjustmentDelta('-2.000', 0)).toBe(2);
  });

  it('sin diferencia no hay ajuste', () => {
    expect(adjustmentDelta('4.500', 4.5)).toBeNull();
  });
});

describe('formatDelta', () => {
  it('muestra el signo', () => {
    expect(formatDelta(3)).toBe('+3');
    expect(formatDelta(-1.5)).toBe('−1,5');
  });
});
