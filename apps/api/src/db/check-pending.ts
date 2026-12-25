// predev: avisa si la base de desarrollo tiene migraciones sin aplicar (no frena el arranque).
import { loadDotenv, parseOwnerUrl } from '../config/env.js';
import { createDb } from './index.js';
import { pendingMigrations } from './migrator.js';

loadDotenv();
const db = createDb(parseOwnerUrl(process.env), 1);
try {
  const pending = await pendingMigrations(db);
  if (pending.length > 0) {
    console.warn(
      `\n⚠️  Migraciones pendientes: ${pending.join(', ')}\n   Correr: pnpm db:migrate\n`,
    );
  }
} catch (error) {
  console.warn('⚠️  No se pudo revisar las migraciones pendientes:', (error as Error).message);
} finally {
  await db.destroy();
}
