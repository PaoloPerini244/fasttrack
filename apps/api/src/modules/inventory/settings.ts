import type { StockSettings } from '@fasttrack/shared';
import type { Db } from '../../db/index.js';
import type { Auth } from '../auth/sessions.js';

/** Umbrales de conteo y de ajuste del negocio (📦 › 11. Inventario físico y 13. Permisos). */
export async function stockSettings(db: Db, tenantId: string): Promise<StockSettings> {
  const row = await db
    .selectFrom('tenants')
    .select(['count_recount_quantity', 'count_recount_value', 'manager_adjust_limit'])
    .where('id', '=', tenantId)
    .executeTakeFirstOrThrow();
  return {
    recountQuantity: Number(row.count_recount_quantity),
    recountValue: Number(row.count_recount_value),
    managerAdjustLimit: Number(row.manager_adjust_limit),
  };
}

/** Tope valorizado de lo que ajusta o aprueba este usuario: el dueño no tiene. */
export async function adjustLimitOf(db: Db, auth: Auth): Promise<number | undefined> {
  if (auth.role === 'owner') return undefined;
  return (await stockSettings(db, auth.tenantId)).managerAdjustLimit;
}
