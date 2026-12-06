import { z } from 'zod';

/** Ruta de salud: la usan la API, el proxy de Vite, el E2E y el host. */
export const HEALTH_PATH = '/health';

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  db: z.enum(['up', 'down']),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
