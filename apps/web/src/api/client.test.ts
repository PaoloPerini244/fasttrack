import type { FormInstance } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  errorMessage,
  isWakingUp,
  retryWhileWaking,
  showFieldErrors,
  wakingRetryDelay,
} from './client.js';

describe('reintentos mientras la API despierta', () => {
  it('reintenta errores de red y 502/503/504, no 4xx ni 500', () => {
    expect(isWakingUp(new ApiError(0, 'network_error', 'x'))).toBe(true);
    expect(isWakingUp(new ApiError(502, 'internal_error', 'x'))).toBe(true);
    expect(isWakingUp(new ApiError(504, 'internal_error', 'x'))).toBe(true);
    expect(isWakingUp(new ApiError(401, 'unauthorized', 'x'))).toBe(false);
    expect(isWakingUp(new ApiError(500, 'internal_error', 'x'))).toBe(false);
    expect(isWakingUp(new Error('x'))).toBe(false);
  });

  it('corta a los N intentos y espacia hasta 10 s', () => {
    const retry = retryWhileWaking(3);
    const down = new ApiError(503, 'internal_error', 'x');
    expect(retry(2, down)).toBe(true);
    expect(retry(3, down)).toBe(false);
    expect(wakingRetryDelay(0)).toBe(2000);
    expect(wakingRetryDelay(5)).toBe(10_000);
  });
});

describe('errores de la API en un formulario', () => {
  const formWith = (...names: string[]) => {
    const setFields = vi.fn();
    const form = {
      getFieldsError: () => names.map((n) => ({ name: [n], errors: [] })),
      setFields,
    } as unknown as FormInstance;
    return { form, setFields };
  };
  const error = (path: string) =>
    new ApiError(422, 'validation_error', 'Datos inválidos', [{ path, message: 'No puede ser 0' }]);

  it('la ruta de la línea va a su campo', () => {
    const { form, setFields } = formWith('quantity');
    expect(showFieldErrors(form, error('lines.0.quantity'))).toBe(true);
    expect(setFields).toHaveBeenCalledWith([{ name: 'quantity', errors: ['No puede ser 0'] }]);
  });

  it('sin campo donde mostrarlo, avisa que falta y el mensaje trae el detalle', () => {
    const { form } = formWith('quantity');
    expect(showFieldErrors(form, error('lines'))).toBe(false);
    expect(errorMessage(error('lines'))).toBe('Datos inválidos: No puede ser 0');
  });
});
