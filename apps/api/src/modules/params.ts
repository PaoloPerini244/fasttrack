import { z } from 'zod';
import { AppError } from '../http/errors.js';

/** Un id de la ruta que no es uuid es un recurso que no existe (404, no 500 de la base). */
export function idParam(value: unknown, what: string): string {
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw new AppError(404, 'not_found', `No existe ${what}`);
  return parsed.data;
}
