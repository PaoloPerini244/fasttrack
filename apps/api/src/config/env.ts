import { existsSync } from 'node:fs';
import { z } from 'zod';

/** Un secreto por propósito: la API usa DATABASE_URL (rol sin dueño); las migraciones, DATABASE_URL_OWNER. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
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
