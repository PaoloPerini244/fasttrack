import { existsSync } from 'node:fs';
import { z } from 'zod';

/** Un secreto por propósito: la API usa DATABASE_URL (rol sin dueño); las migraciones, DATABASE_URL_OWNER. */
const S3_KEYS = [
  'S3_ENDPOINT',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_BUCKET',
] as const;

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    /** Dirección pública de la API: emisor de OAuth y URL del servidor MCP (`<url>/mcp`). */
    PUBLIC_API_URL: z.url().default('http://localhost:3000'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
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
    // Aviso de estado del pedido fuera de la ventana de 24 h: plantilla de utilidad aprobada en Meta
    // con dos variables ({{1}} número de pedido, {{2}} estado).
    WA_ORDER_TEMPLATE: z.string().min(1).default('pedido_actualizado'),
    WA_TEMPLATE_LANG: z.string().min(2).default('es_AR'),
    // Comprobantes en Neon Object Storage (API S3). Opcionales en desarrollo y test (si se carga
    // una, van todas; sin ellas, en memoria); obligatorias en producción.
    S3_ENDPOINT: z.url({ protocol: /^https$/ }).optional(),
    S3_REGION: z.string().min(1).optional(),
    S3_ACCESS_KEY_ID: z.string().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
    S3_BUCKET: z.string().min(1).optional(),
    // Render gratis: un solo proceso con la API y los trabajos de pg-boss.
    RUN_WORKER: z.stringbool().default(false),
    // Secreto compartido con el Worker de Cloudflare (proxy, webhook y cron): rutas /internal.
    INTERNAL_SECRET: z.string().min(32).optional(),
    // Demo pública: el mail del usuario `viewer` con el que entra cualquiera (solo lectura).
    DEMO_VIEWER_EMAIL: z.email().optional(),
    // Tope diario de gasto en Claude (USD): pasado el tope, el bot contesta un mensaje fijo.
    BOT_DAILY_BUDGET_USD: z.coerce.number().positive().default(1),
    // Chat público «Probá el bot» (negocio de la demo). BOT_FAKE_LLM: bot falso para el CI.
    DEMO_TENANT_SLUG: z.string().min(1).default('demo'),
    DEMO_CHAT_MAX_PER_SESSION: z.coerce.number().int().positive().default(20),
    BOT_FAKE_LLM: z.stringbool().default(false),
    // Commit desplegado (Render lo carga solo): lo muestra /health para que el deploy lo espere.
    RENDER_GIT_COMMIT: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    const missing = S3_KEYS.filter((k) => !env[k]);
    if (missing.length === 0) return;
    if (env.NODE_ENV === 'production' || missing.length < S3_KEYS.length) {
      for (const key of missing) {
        ctx.addIssue({ code: 'custom', path: [key], message: 'falta (van todas las S3_*)' });
      }
    }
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

/** Almacenamiento de comprobantes: S3 si están todas las variables (en producción, siempre). */
export function s3Config(config: Config) {
  return config.S3_ENDPOINT &&
    config.S3_REGION &&
    config.S3_ACCESS_KEY_ID &&
    config.S3_SECRET_ACCESS_KEY &&
    config.S3_BUCKET
    ? {
        endpoint: config.S3_ENDPOINT,
        region: config.S3_REGION,
        accessKeyId: config.S3_ACCESS_KEY_ID,
        secretAccessKey: config.S3_SECRET_ACCESS_KEY,
        bucket: config.S3_BUCKET,
      }
    : undefined;
}
