import { apiErrorSchema } from '@fasttrack/shared';
import type { FormInstance } from 'antd';
import type { z } from 'zod';

/** Error de la API con su código y mensaje (forma de `apiErrorSchema`). */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly issues: { path: string; message: string }[] = [],
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  schema?: z.ZodType<T>;
  headers?: Record<string, string>;
}

/** Pedido a la API (`/api/v1`). Los cambios viajan siempre como JSON (lo exige la API, por CSRF). */
export async function apiRequest<T = void>(
  path: string,
  { method = 'GET', body, schema, headers }: RequestOptions<T> = {},
): Promise<T> {
  const sendsBody = method !== 'GET';
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: { ...headers, ...(sendsBody && { 'Content-Type': 'application/json' }) },
      ...(sendsBody && { body: JSON.stringify(body ?? {}) }),
    });
  } catch {
    throw new ApiError(0, 'network_error', 'No hay conexión con el servidor. Probá de nuevo.');
  }
  if (!res.ok) {
    const parsed = apiErrorSchema.safeParse(await res.json().catch(() => null));
    if (parsed.success) {
      const { code, message, issues } = parsed.data.error;
      throw new ApiError(res.status, code, message, issues);
    }
    throw new ApiError(res.status, 'internal_error', 'Algo salió mal. Probá de nuevo.');
  }
  if (!schema) return undefined as T;
  return schema.parse(res.status === 204 ? undefined : await res.json());
}

/** Muestra en el formulario los errores por campo de la API. Devuelve si había alguno. */
export function showFieldErrors<T>(form: FormInstance<T>, error: unknown): boolean {
  if (!(error instanceof ApiError) || error.issues.length === 0) return false;
  form.setFields(
    error.issues.map((i) => ({ name: i.path, errors: [i.message] })) as Parameters<
      FormInstance<T>['setFields']
    >[0],
  );
  return true;
}

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Algo salió mal. Probá de nuevo.';
