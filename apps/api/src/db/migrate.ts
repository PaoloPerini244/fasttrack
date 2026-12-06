import { loadDotenv, parseOwnerUrl } from '../config/env.js';
import { createDb } from './index.js';
import { createMigrator } from './migrator.js';

loadDotenv();
const db = createDb(parseOwnerUrl(process.env), 1);
const { error, results } = await createMigrator(db).migrateToLatest();

for (const result of results ?? []) {
  const mark =
    result.status === 'Success' ? 'ok' : result.status === 'Error' ? 'ERROR' : 'sin correr';
  console.log(`${mark}: ${result.migrationName}`);
}
if (results?.length === 0) console.log('Sin migraciones pendientes.');
await db.destroy();

if (error) {
  console.error('Falló la migración:', error);
  process.exitCode = 1;
}
