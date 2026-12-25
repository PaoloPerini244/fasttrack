import { sql, type Transaction } from 'kysely';
import { fromKysely, type PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { MailConfig } from '../../config/env.js';
import type { Db } from '../../db/index.js';
import { MAIL_QUEUE } from '../../db/migrations/0018_mail_deliveries.js';
import type { Database } from '../../db/types.js';
import { BUSINESS_TZ } from '../reports/jobs.js';
import { resolveRecipient } from './guard.js';
import { MailSendError, type Mailer } from './mailer.js';

export { MAIL_QUEUE };

/** Intentos totales de un mail (el primero más los reintentos de pg-boss). */
export const MAIL_MAX_ATTEMPTS = 5;

export interface MailJob {
  deliveryId: string;
}

export interface NewMail {
  tenantId: string;
  kind: string;
  to: string;
  subject: string;
  html: string;
  text: string;
}

/**
 * Anota el mail y lo encola en la misma transacción que lo origina: si esa transacción se revierte,
 * no sale nada, y el worker lo toma recién después del commit.
 */
export async function enqueueMail(
  trx: Transaction<Database>,
  boss: PgBoss,
  mail: NewMail,
): Promise<string> {
  const { id } = await trx
    .insertInto('mail_deliveries')
    .values({
      tenant_id: mail.tenantId,
      kind: mail.kind,
      to_address: mail.to,
      subject: mail.subject,
      html: mail.html,
      text_body: mail.text,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await boss.send(MAIL_QUEUE, { deliveryId: id } satisfies MailJob, {
    db: fromKysely(trx),
    retryLimit: MAIL_MAX_ATTEMPTS - 1,
    retryDelay: 30,
    retryBackoff: true,
  });
  return id;
}

export interface PendingMail {
  id: string;
  tenantSlug: string;
  status: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  attempts: number;
}

/** Lo que el envío lee y escribe en la base (en los tests, uno en memoria). */
export interface MailStore {
  load(id: string): Promise<PendingMail | undefined>;
  countSentToday(tenantSlug: string): Promise<number>;
  isDemoRecipient(tenantSlug: string, email: string): Promise<boolean>;
  markSent(id: string, sentTo: string, providerId: string): Promise<void>;
  markBlocked(id: string, reason: string): Promise<void>;
  markAttempt(id: string, error: string, failed: boolean): Promise<void>;
}

export type MailOutcome = 'sent' | 'blocked' | 'failed' | 'skipped' | 'retry';

/**
 * Manda un mail anotado. En la demo pasa por la guardia (destinatario y tope). Un error transitorio
 * se relanza para que pg-boss reintente; uno permanente, o el último intento, queda `failed`.
 */
export async function deliverMail(
  deps: {
    store: MailStore;
    mailer: Mailer;
    config: Pick<MailConfig, 'MAIL_DEMO_TO' | 'MAIL_DEMO_DAILY_MAX'>;
    demoTenantSlug: string;
    logger: Logger;
  },
  id: string,
): Promise<MailOutcome> {
  const { store, mailer, config, logger } = deps;
  const mail = await store.load(id);
  if (!mail || mail.status !== 'queued') return 'skipped';

  const isDemo = mail.tenantSlug === deps.demoTenantSlug;
  const decision = resolveRecipient({
    isDemo,
    to: mail.to,
    demoTo: config.MAIL_DEMO_TO,
    isDemoRecipient: isDemo && (await store.isDemoRecipient(mail.tenantSlug, mail.to)),
    sentToday: isDemo ? await store.countSentToday(mail.tenantSlug) : 0,
    dailyMax: config.MAIL_DEMO_DAILY_MAX,
  });
  if (!decision.ok) {
    await store.markBlocked(id, decision.reason);
    logger.warn({ deliveryId: id, reason: decision.reason }, 'Mail frenado');
    return 'blocked';
  }

  try {
    const { id: providerId } = await mailer.send({
      to: decision.to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      idempotencyKey: `mail-${id}`,
    });
    await store.markSent(id, decision.to, providerId);
    logger.info({ deliveryId: id, providerId }, 'Mail enviado');
    return 'sent';
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const permanent = error instanceof MailSendError && error.permanent;
    const failed = permanent || mail.attempts + 1 >= MAIL_MAX_ATTEMPTS;
    await store.markAttempt(id, message, failed);
    logger.error({ deliveryId: id, err: error, failed }, 'Mail no enviado');
    if (failed) return 'failed';
    throw error;
  }
}

export function createMailStore(db: Db): MailStore {
  return {
    async load(id) {
      const row = await db
        .selectFrom('mail_deliveries as m')
        .innerJoin('tenants as t', 't.id', 'm.tenant_id')
        .select([
          'm.id',
          't.slug as tenantSlug',
          'm.status',
          'm.to_address as to',
          'm.subject',
          'm.html',
          'm.text_body as text',
          'm.attempts',
        ])
        .where('m.id', '=', id)
        .executeTakeFirst();
      return row;
    },
    async countSentToday(tenantSlug) {
      const { rows } = await sql<{ n: string }>`
        select count(*) as n
        from mail_deliveries m join tenants t on t.id = m.tenant_id
        where t.slug = ${tenantSlug} and m.status = 'sent'
          and m.sent_at >= (date_trunc('day', now() at time zone ${BUSINESS_TZ}) at time zone ${BUSINESS_TZ})`.execute(
        db,
      );
      return Number(rows[0]?.n ?? 0);
    },
    async isDemoRecipient(tenantSlug, email) {
      const row = await db
        .selectFrom('demo_mail_recipients as r')
        .innerJoin('tenants as t', 't.id', 'r.tenant_id')
        .select('r.id')
        .where('t.slug', '=', tenantSlug)
        .where(sql<string>`lower(r.email)`, '=', email.toLowerCase())
        .executeTakeFirst();
      return row !== undefined;
    },
    async markSent(id, sentTo, providerId) {
      await db
        .updateTable('mail_deliveries')
        .set({
          status: 'sent',
          sent_to: sentTo,
          provider_id: providerId,
          sent_at: new Date(),
          attempts: sql<number>`attempts + 1`,
          last_error: null,
        })
        .where('id', '=', id)
        .execute();
    },
    async markBlocked(id, reason) {
      await db
        .updateTable('mail_deliveries')
        .set({ status: 'blocked', last_error: reason })
        .where('id', '=', id)
        .execute();
    },
    async markAttempt(id, error, failed) {
      await db
        .updateTable('mail_deliveries')
        .set({
          attempts: sql<number>`attempts + 1`,
          last_error: error.slice(0, 1000),
          ...(failed ? { status: 'failed' as const } : {}),
        })
        .where('id', '=', id)
        .execute();
    },
  };
}

export async function startMailJobs(
  boss: PgBoss,
  db: Db,
  mailer: Mailer,
  options: { config: MailConfig; demoTenantSlug: string; logger: Logger },
): Promise<void> {
  const store = createMailStore(db);
  await boss.work<MailJob>(MAIL_QUEUE, async ([job]) => {
    if (!job) return;
    await deliverMail({ store, mailer, ...options }, job.data.deliveryId);
  });
}
