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
  /** Corta el pedido a los N ms (cuenta como error de red, que se puede reintentar). */
  timeoutMs?: number;
}

/** Pedido a la API (`/api/v1`). Los cambios viajan siempre como JSON (lo exige la API, por CSRF). */
export async function apiRequest<T = void>(
  path: string,
  { method = 'GET', body, schema, headers, timeoutMs }: RequestOptions<T> = {},
): Promise<T> {
  const sendsBody = method !== 'GET';
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: { ...headers, ...(sendsBody && { 'Content-Type': 'application/json' }) },
      ...(sendsBody && { body: JSON.stringify(body ?? {}) }),
      ...(timeoutMs && { signal: AbortSignal.timeout(timeoutMs) }),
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

/**
 * La API en Render gratis duerme sin uso y tarda hasta ~1 minuto en despertar: mientras tanto el
 * pedido se corta (red) o vuelve 502/503/504 del proxy. Esos errores se reintentan.
 */
export const isWakingUp = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 0 || error.status >= 502);

/** Reintentos mientras la API despierta: hasta `max` intentos, cada vez más espaciados (≤ 10 s). */
export const retryWhileWaking =
  (max: number) =>
  (failureCount: number, error: unknown): boolean =>
    isWakingUp(error) && failureCount < max;
export const wakingRetryDelay = (attempt: number): number => Math.min(2000 * 2 ** attempt, 10_000);

/**
 * Muestra en el formulario los errores por campo de la API; `lines.0.quantity` va al campo
 * `quantity` (los formularios cargan una sola línea). Devuelve si todos encontraron su campo: si no,
 * quien llama muestra el mensaje.
 */
export function showFieldErrors<T>(form: FormInstance<T>, error: unknown): boolean {
  if (!(error instanceof ApiError) || error.issues.length === 0) return false;
  const known = new Set(form.getFieldsError().map((f) => f.name.join('.')));
  const shown = error.issues
    .map((i) => ({ name: i.path.replace(/^lines\.\d+\./, ''), errors: [i.message] }))
    .filter((f) => known.has(f.name));
  form.setFields(shown as Parameters<FormInstance<T>['setFields']>[0]);
  return shown.length === error.issues.length;
}

/** Mensaje para mostrar; si la API detalló qué está mal, con el detalle. */
export const errorMessage = (error: unknown): string =>
  error instanceof ApiError && error.issues.length > 0
    ? `${error.message}: ${[...new Set(error.issues.map((i) => i.message))].join('. ')}`
    : error instanceof Error
      ? error.message
      : 'Algo salió mal. Probá de nuevo.';
