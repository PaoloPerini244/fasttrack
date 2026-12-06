import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { RESERVATION_EXPIRY_QUEUE } from '../../db/migrations/0008_orders.js';
import { BUSINESS_TZ } from '../reports/jobs.js';
import { expireReservations } from './service.js';

/** Cada minuto: los pedidos confirmados sin comprobante a tiempo liberan su reserva. */
export async function startOrderJobs(boss: PgBoss, db: Db, logger: Logger): Promise<void> {
  await boss.schedule(RESERVATION_EXPIRY_QUEUE, '* * * * *', null, {
    tz: BUSINESS_TZ,
    retryLimit: 3,
    retryBackoff: true,
  });
  await boss.work(RESERVATION_EXPIRY_QUEUE, async () => {
    const expired = await expireReservations(db);
    if (expired > 0) logger.info({ expired }, 'Reservas vencidas');
  });
}
