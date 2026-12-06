import { existsSync } from 'node:fs';
import { z } from 'zod';

/** Un secreto por propósito: la API usa DATABASE_URL (rol sin dueño); las migraciones, DATABASE_URL_OWNER. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  /** Dirección pública de la API: emisor de OAuth y URL del servidor MCP (`<url>/mcp`). */
  PUBLIC_API_URL: z.url().default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // WhatsApp Cloud API: opcionales; sin ellas la API y el worker arrancan sin el canal.
  WA_PHONE_NUMBER_ID: z.string().min(1).optional(),
  WA_ACCESS_TOKEN: z.string().min(1).optional(),
  WA_APP_SECRET: z.string().min(1).optional(),
  WA_VERIFY_TOKEN: z.string().min(16).optional(),
  WA_GRAPH_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .default('v27.0'),
  WA_CAP_PER_CUSTOMER: z.coerce.number().int().positive().default(15),
  WA_CAP_TOTAL: z.coerce.number().int().positive().default(30),
  // Bot con Claude: sin clave, el canal contesta con el eco del Hito 7.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  BOT_MODEL: z.string().min(1).default('claude-haiku-4-5'),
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

export function parseOwnerUrl(env: NodeJS.ProcessEnv): string {
  const result = ownerSchema.safeParse(env);
  if (!result.success) throw new Error(`Configuración inválida: ${format(result.error)}`);
  return result.data.DATABASE_URL_OWNER;
}

/** Webhook: hace falta el secreto de la app (firma) y el token de verificación. */
export function webhookConfig(config: Config) {
  return config.WA_APP_SECRET && config.WA_VERIFY_TOKEN
    ? { appSecret: config.WA_APP_SECRET, verifyToken: config.WA_VERIFY_TOKEN }
    : undefined;
}

/** Envío: número y token permanente del usuario del sistema. */
export function senderConfig(config: Config) {
  return config.WA_PHONE_NUMBER_ID && config.WA_ACCESS_TOKEN
    ? {
        phoneNumberId: config.WA_PHONE_NUMBER_ID,
        accessToken: config.WA_ACCESS_TOKEN,
        graphVersion: config.WA_GRAPH_VERSION,
      }
    : undefined;
}
