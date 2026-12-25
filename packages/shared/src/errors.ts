import { z } from 'zod';

/** Códigos de error de la API. Toda respuesta de error tiene la forma de `apiErrorSchema`. */
export const ERROR_CODES = [
  'validation_error',
  'not_found',
  'internal_error',
  'unauthorized',
  'forbidden',
  'conflict',
  'rate_limited',
  'insufficient_stock',
  /** El saldo cambió desde que se mostró (`expectedOnHand`): hay que volver a mirarlo. */
  'stock_changed',
  /** Un ajuste o una aprobación pasa el umbral del encargado: lo hace el dueño. */
  'over_threshold',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const apiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
