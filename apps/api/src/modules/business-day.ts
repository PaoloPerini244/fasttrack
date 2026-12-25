import { localDate } from '@fasttrack/shared';
import { sql } from 'kysely';

/** Zona horaria del negocio: define qué es «hoy» y dónde cierra cada día. */
export const BUSINESS_TZ = 'America/Argentina/Buenos_Aires';

/**
 * «Hoy» del negocio en SQL. No es `current_date`, que usa la zona de la sesión (UTC): desde las 21
 * de Argentina daría por vencido un lote que vence hoy.
 */
export const businessDateSql = sql<string>`(now() at time zone 'America/Argentina/Buenos_Aires')::date`;

/** «Hoy» del negocio (`YYYY-MM-DD`) según el reloj del proceso. */
export const businessDate = (now = new Date()): string => localDate(now, BUSINESS_TZ);
