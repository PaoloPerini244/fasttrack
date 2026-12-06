import { webhookPayloadSchema } from '@fasttrack/shared';
import { sql } from 'kysely';
import type { PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { Db } from '../../db/index.js';
import { DRAIN_QUEUE } from '../../db/migrations/0012_edge_webhook.js';
import { ingestInTransaction, type EnqueueInbound } from './ingest.js';
import { bossEnqueue } from './worker.js';

export { DRAIN_QUEUE };

export interface DrainResult {
  events: number;
  queued: number;
  /** Eventos firmados por Meta con otra forma: se marcan procesados sin hacer nada. */
  skipped: number;
}

/**
 * Procesa los eventos que guardó el Worker de Cloudflare (`processed_at` null), de a uno y en su
 * propia transacción, con `skip locked` para que dos corridas a la vez no tomen el mismo.
 */
export async function drainWebhookEvents(
  db: Db,
  enqueue: EnqueueInbound,
  limit = 50,
): Promise<DrainResult> {
  const result: DrainResult = { events: 0, queued: 0, skipped: 0 };
  for (let i = 0; i < limit; i++) {
    const done = await db.transaction().execute(async (trx) => {
      const event = await trx
        .selectFrom('webhook_events')
        .select(['id', 'payload'])
        .where('processed_at', 'is', null)
        .orderBy('received_at')
        .limit(1)
        .forUpdate()
        .skipLocked()
        .executeTakeFirst();
      if (!event) return true;
      result.events++;
      const parsed = webhookPayloadSchema.safeParse(event.payload);
      if (!parsed.success) {
        result.skipped++;
        await trx
          .updateTable('webhook_events')
          .set({ processed_at: sql<Date>`now()` })
          .where('id', '=', event.id)
          .execute();
        return false;
      }
      const ingest = await ingestInTransaction(trx, parsed.data, enqueue, event.id);
      result.queued += ingest.queued;
      return false;
    });
    if (done) break;
  }
  return result;
}

/** Respaldo: cada minuto, por si el aviso del Worker no llegó (Render dormido, por ejemplo). */
export async function startWebhookDrain(boss: PgBoss, db: Db, logger: Logger): Promise<void> {
  const enqueue = bossEnqueue(boss);
  await boss.schedule(DRAIN_QUEUE, '* * * * *', null, { retryLimit: 0 });
  await boss.work(DRAIN_QUEUE, async () => {
    const result = await drainWebhookEvents(db, enqueue);
    if (result.events > 0) logger.info({ ...result }, 'Eventos del Worker procesados');
  });
}
