import { existsSync } from 'node:fs';
import { z } from 'zod';

/**
 * Mails (Resend por HTTPS, como Waver). `console` solo los escribe en el log: local, tests y CI.
 * En el negocio de la demo nunca salen al destinatario real: van a MAIL_DEMO_TO, con tope diario.
 */
const mailShape = {
  MAIL_PROVIDER: z.enum(['resend', 'console']).default('console'),
  RESEND_API_KEY: z.string().min(1).optional(),
  MAIL_FROM: z.string().min(3).default('Fasttrack <pedidos@fasttrack.paoloperini.dev>'),
  MAIL_DEMO_TO: z.email().optional(),
  MAIL_DEMO_DAILY_MAX: z.coerce.number().int().nonnegative().default(20),
};

function checkMail(
  env: { MAIL_PROVIDER: 'resend' | 'console'; RESEND_API_KEY?: string | undefined },
  ctx: z.RefinementCtx,
): void {
  if (env.MAIL_PROVIDER === 'resend' && !env.RESEND_API_KEY) {
    ctx.addIssue({ code: 'custom', path: ['RESEND_API_KEY'], message: 'resend la necesita' });
  }
}

const mailSchema = z.object(mailShape).superRefine(checkMail);
export type MailConfig = z.infer<typeof mailSchema>;

/** Un secreto por propósito: la API usa DATABASE_URL (rol sin dueño); las migraciones, DATABASE_URL_OWNER. */
const envSchema = z
  .object({
    ...mailShape,
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Dirección pública de la API: emisor de OAuth y URL del servidor MCP (`<url>/mcp`). */
    PUBLIC_API_URL: z.url().default('http://localhost:3000'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // Bot: Gemini (Google AI Studio). Sin GEMINI_API_KEY, el chat «Probá el bot» responde 503.
    GEMINI_API_KEY: z.string().min(1).optional(),
    BOT_MODEL: z
      .string()
      .regex(/^gemini-/)
      .default('gemini-3.5-flash-lite'),
    // Render gratis: un solo proceso con la API y los trabajos de pg-boss.
    RUN_WORKER: z.stringbool().default(false),
    // Secreto compartido con el Worker de Cloudflare (proxy y cron): rutas /internal.
    INTERNAL_SECRET: z.string().min(32).optional(),
    // Clave maestra (32 bytes en base64) que cifra los secretos de firma de las integraciones de
    // caja. Sin ella, la pantalla Integraciones y /v1/integrations/pos responden 503.
    INTEGRATIONS_KEY: z
      .string()
      .refine((v) => Buffer.from(v, 'base64').length === 32, '32 bytes en base64')
      .optional(),
    // Demo pública: el mail del usuario `viewer` con el que entra cualquiera (solo lectura).
    DEMO_VIEWER_EMAIL: z.email().optional(),
    // Tope diario de gasto en la IA (USD, estimado con el precio del nivel pago): pasado el tope, el bot contesta un mensaje fijo.
    BOT_DAILY_BUDGET_USD: z.coerce.number().positive().default(1),
    // Chat público «Probá el bot» (negocio de la demo). BOT_FAKE_LLM: bot falso para el CI.
    DEMO_TENANT_SLUG: z.string().min(1).default('demo'),
    DEMO_CHAT_MAX_PER_SESSION: z.coerce.number().int().positive().default(20),
    BOT_FAKE_LLM: z.stringbool().default(false),
    // Commit desplegado (Render lo carga solo): lo muestra /health para que el deploy lo espere.
    RENDER_GIT_COMMIT: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    checkMail(env, ctx);
    if (env.NODE_ENV === 'production' && env.BOT_FAKE_LLM) {
      ctx.addIssue({ code: 'custom', path: ['BOT_FAKE_LLM'], message: 'no va en producción' });
    }
    if (env.NODE_ENV === 'production' && !env.INTERNAL_SECRET) {
      ctx.addIssue({ code: 'custom', path: ['INTERNAL_SECRET'], message: 'falta en producción' });
    }
  });

const ownerSchema = z.object({
  DATABASE_URL_OWNER: z.url({ protocol: /^postgres(ql)?$/ }),
});

export type Config = z.infer<typeof envSchema>;

function format(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}

/** Carga `.env` de la carpeta actual si existe (en el host las variables vienen del entorno). */
export function loadDotenv(): void {
  if (existsSync('.env')) process.loadEnvFile('.env');
}

export function parseConfig(env: NodeJS.ProcessEnv): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) throw new Error(`Configuración inválida: ${format(result.error)}`);
  return result.data;
}

/** Solo lo de mails (el script `mail:test` no necesita la base). */
export function parseMailConfig(env: NodeJS.ProcessEnv): MailConfig {
  const result = mailSchema.safeParse(env);
  if (!result.success) throw new Error(`Configuración inválida: ${format(result.error)}`);
  return result.data;
}

export function parseOwnerUrl(env: NodeJS.ProcessEnv): string {
  const result = ownerSchema.safeParse(env);
  if (!result.success) throw new Error(`Configuración inválida: ${format(result.error)}`);
  return result.data.DATABASE_URL_OWNER;
}
