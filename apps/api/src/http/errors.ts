import type { ApiError, ErrorCode } from '@fasttrack/shared';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';

/** Error esperado de negocio: se responde con su estado y código tal cual. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | (string & {}),
    message: string,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const notFound: RequestHandler = (req) => {
  throw new AppError(404, 'not_found', `No existe ${req.method} ${req.path}`);
};

/** Convención: ZodError → 422, AppError → su estado, cualquier otro → 500 (se loguea, no se expone). */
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
  } else if (err instanceof AppError) {
    status = err.status;
    body = { error: { code: err.code, message: err.message } };
  } else {
    status = 500;
    req.log.error({ err }, 'Error no controlado');
    body = { error: { code: 'internal_error', message: 'Error interno' } };
  }

  res.status(status).json(body);
};
