import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';
import type { Database } from './types.js';

export type Db = Kysely<Database>;

// `date` (OID 1082) como string `YYYY-MM-DD`: un Date lo correría según la zona horaria del proceso.
pg.types.setTypeParser(pg.types.builtins.DATE, (value) => value);

export interface DbOptions {
  /** Tope por consulta (ms). Sin él no hay: migraciones, scripts y worker pueden tardar. */
  queryTimeoutMs?: number;
  /** Conexión cortada mientras no había una consulta en curso (Neon se suspende, se rehace la demo). */
  onError?: (error: Error) => void;
}

export function createDb(connectionString: string, max = 10, options: DbOptions = {}): Db {
  const onError =
    options.onError ??
    ((error: Error) => {
      console.error('Conexión con la base cortada:', error.message);
    });
  const pool = new pg.Pool({
    connectionString,
    max,
    // Neon tarda unos segundos en despertar; más que esto es una falla, no una espera.
    connectionTimeoutMillis: 20_000,
    keepAlive: true,
    ...(options.queryTimeoutMs !== undefined && { query_timeout: options.queryTimeoutMs }),
  });
  // Sin estos manejadores, una conexión que se corta termina el proceso: `pool` avisa por las
  // ociosas; cada cliente, por las que están tomadas entre dos consultas (una transacción).
  pool.on('error', onError);
  pool.on('connect', (client) => {
    client.on('error', onError);
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** true si la base responde a un `select 1`. */
export async function pingDb<DB>(db: Kysely<DB>): Promise<boolean> {
  try {
    await sql`select 1`.execute(db);
    return true;
  } catch {
    return false;
  }
}
