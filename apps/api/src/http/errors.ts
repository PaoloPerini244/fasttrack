import type { ApiError, ErrorCode } from '@fasttrack/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

/** Error esperado de negocio: se responde con su estado y código tal cual. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | (string & {}),
    message: string,
    /** Errores puntuales (por campo o por línea de un archivo), como los de validación. */
    readonly issues?: { path: string; message: string }[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound: RequestHandler = (req) => {
  throw new AppError(404, 'not_found', `No existe ${req.method} ${req.path}`);
};

/** Código SQLSTATE de un error de Postgres (pg), si lo es. */
function pgCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  const { code } = err;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/** Error de body-parser (JSON mal formado, cuerpo demasiado grande): trae su estado 4xx. */
function bodyErrorStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  if (!('type' in err) || !('status' in err) || typeof err.type !== 'string') return undefined;
  const { status } = err;
  return typeof status === 'number' && status >= 400 && status < 500 ? status : undefined;
}

/** Convención: unique y exclusión → 409, FK, check y número o formato inválido → 422, ZodError → 422, AppError → su estado, cualquier otro → 500 (se loguea, no se expone). */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  let status: number;
  let body: ApiError;

  if (err instanceof ZodError) {
    status = 422;
    body = {
      error: {
        code: 'validation_error',
        message: 'Datos inválidos',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    };
  } else if (pgCode(err) === '23505') {
    status = 409;
    body = { error: { code: 'conflict', message: 'Ya existe un registro con ese código o mail' } };
  } else if (pgCode(err) === '23P01') {
    status = 409;
    body = { error: { code: 'conflict', message: 'Se superpone con otro registro vigente' } };
  } else if (pgCode(err) === '40P01' || pgCode(err) === '40001') {
    status = 409;
    body = {
      error: { code: 'conflict', message: 'Chocó con otra operación al mismo tiempo: reintentá' },
    };
  } else if (pgCode(err) === '23503') {
    status = 422;
    body = { error: { code: 'validation_error', message: 'Hace referencia a algo que no existe' } };
  } else if (['23514', '22003', '22P02'].includes(pgCode(err) ?? '')) {
    status = 422;
    body = {
      error: { code: 'validation_error', message: 'Esa combinación de datos no es válida' },
    };
  } else if (err instanceof AppError) {
    status = err.status;
    body = {
      error: { code: err.code, message: err.message, ...(err.issues && { issues: err.issues }) },
    };
  } else if (bodyErrorStatus(err) !== undefined) {
    status = bodyErrorStatus(err) ?? 400;
    body = {
      error: {
        code: 'validation_error',
        message:
          status === 413 ? 'El pedido es demasiado grande' : 'El cuerpo del pedido no es válido',
      },
    };
  } else {
    status = 500;
    req.log.error({ err }, 'Error no controlado');
    body = { error: { code: 'internal_error', message: 'Error interno' } };
  }

  res.status(status).json(body);
};
