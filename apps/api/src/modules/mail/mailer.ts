import type { Logger } from 'pino';
import type { MailConfig } from '../../config/env.js';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Mismo valor en cada reintento: Resend no manda dos veces el mismo mail (24 h). */
  idempotencyKey?: string;
}

export interface Mailer {
  /** Devuelve el id del proveedor (en `console`, uno inventado). */
  send(message: MailMessage): Promise<{ id: string }>;
}

/**
 * Falla al mandar. `permanent`: reintentar no sirve (datos o clave inválidos, dominio sin
 * verificar); si no, la cola lo reintenta (red, 429, 5xx).
 */
export class MailSendError extends Error {
  constructor(
    message: string,
    readonly permanent: boolean,
  ) {
    super(message);
    this.name = 'MailSendError';
  }
}

const RESEND_URL = 'https://api.resend.com/emails';
const HTTP_TIMEOUT_MS = 15_000;

/** Resend por HTTPS, sin SDK (como Waver): un POST con el mail en JSON. */
export function createResendMailer(
  options: { apiKey: string; from: string },
  fetchFn: typeof fetch = fetch,
): Mailer {
  return {
    async send(message) {
      const response = await fetchFn(RESEND_URL, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${options.apiKey}`,
          'content-type': 'application/json',
          ...(message.idempotencyKey ? { 'idempotency-key': message.idempotencyKey } : {}),
        },
        body: JSON.stringify({
          from: options.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
        }),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        const permanent =
          response.status >= 400 && response.status < 500 && response.status !== 429;
        throw new MailSendError(`Resend respondió ${response.status}: ${detail}`, permanent);
      }
      const body = (await response.json()) as { id?: unknown };
      if (typeof body.id !== 'string') throw new MailSendError('Resend no devolvió el id', false);
      return { id: body.id };
    },
  };
}

/** No manda nada: deja el mail en el log (local, tests y CI). */
export function createConsoleMailer(logger: Logger): Mailer {
  return {
    send(message) {
      const id = `console-${message.idempotencyKey ?? Date.now().toString(36)}`;
      logger.info(
        { to: message.to, subject: message.subject, id },
        `mail (sin enviar):\n${message.text}`,
      );
      return Promise.resolve({ id });
    },
  };
}

export function createMailer(config: MailConfig, logger: Logger, fetchFn?: typeof fetch): Mailer {
  if (config.MAIL_PROVIDER === 'resend') {
    if (!config.RESEND_API_KEY) throw new Error('resend necesita RESEND_API_KEY');
    return createResendMailer({ apiKey: config.RESEND_API_KEY, from: config.MAIL_FROM }, fetchFn);
  }
  return createConsoleMailer(logger);
}
