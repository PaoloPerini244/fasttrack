// Hito 7 · Terminado cuando: un mensaje recibe un eco desde el worker, sin duplicados ante
// reintentos. Acá Meta se simula: el webhook firmado entra por la API y el trabajo se corre directo
// con un cliente falso de la Graph API. Corre en el CI (nunca contra Neon).
import { signWebhookBody, WHATSAPP_WEBHOOK_PATH } from '@fasttrack/shared';
import { sql } from 'kysely';
import { PgBoss } from 'pg-boss';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import type {
  OutboundContent,
  DownloadedMedia,
  Recipient,
  WhatsAppClient,
} from '../../src/modules/whatsapp/client.js';
import { WhatsAppApiError } from '../../src/modules/whatsapp/client.js';
import { drainWebhookEvents } from '../../src/modules/whatsapp/drain.js';
import { ingestWebhook } from '../../src/modules/whatsapp/ingest.js';
import {
  bossEnqueue,
  CAP_NOTICE,
  handleInbound,
  WHATSAPP_QUEUE,
  type ChannelDeps,
} from '../../src/modules/whatsapp/worker.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const SECRET = 'secreto-de-la-app';
const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const logger = pino({ level: 'silent' });
const run = Date.now().toString(36);
const PNID = `pnid-${run}`;
let boss: PgBoss;
let app: ReturnType<typeof createApp>;
let tenantId: string;
let n = 0;

class FakeClient implements WhatsAppClient {
  sent: { to: Recipient; content: OutboundContent }[] = [];
  read: string[] = [];
  failNext: WhatsAppApiError | null = null;
  send(to: Recipient, content: OutboundContent) {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      return Promise.reject(error);
    }
    this.sent.push({ to, content });
    return Promise.resolve(`wamid.out-${run}-${++n}`);
  }
  markReadAndTyping(wamid: string) {
    this.read.push(wamid);
    return Promise.resolve();
  }
  media = new Map<string, DownloadedMedia>();
  downloadMedia(mediaId: string) {
    const file = this.media.get(mediaId);
    return file
      ? Promise.resolve(file)
      : Promise.reject(new WhatsAppApiError(404, 131052, 'No existe el medio'));
  }
}

function payload(value: object) {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA',
        changes: [{ field: 'messages', value: { metadata: { phone_number_id: PNID }, ...value } }],
      },
    ],
  });
}

function textFrom(waId: string, wamid: string, body: string, at = Math.floor(Date.now() / 1000)) {
  return payload({
    contacts: [{ profile: { name: 'Ana' }, wa_id: waId, user_id: `AR.${waId}` }],
    messages: [{ from: waId, id: wamid, timestamp: String(at), type: 'text', text: { body } }],
  });
}

async function postSigned(body: string) {
  return request(app)
    .post(WHATSAPP_WEBHOOK_PATH)
    .set('Content-Type', 'application/json')
    .set('X-Hub-Signature-256', await signWebhookBody(body, SECRET))
    .send(body);
}

async function inbound(wamid: string) {
  return db
    .selectFrom('messages')
    .selectAll()
    .where('tenant_id', '=', tenantId)
    .where('wamid', '=', wamid)
    .executeTakeFirstOrThrow();
}

async function jobsFor(wamid: string) {
  const r = await sql<{ n: number }>`
    select count(*)::int as n from pgboss.job where name = ${WHATSAPP_QUEUE} and singleton_key = ${wamid}`.execute(
    db,
  );
  return r.rows[0]?.n ?? 0;
}

const deps = (client: FakeClient, caps = { perCustomer: 15, total: 30 }): ChannelDeps => ({
  db,
  client,
  logger,
  caps,
});

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  tenantId = (
    await owner
      .insertInto('tenants')
      .values({ name: 'WhatsApp', slug: `wa-${run}`, whatsapp_phone_number_id: PNID })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  boss = new PgBoss({
    connectionString: appUrl,
    schema: 'pgboss',
    migrate: false,
    supervise: false,
    schedule: false,
  });
  await boss.start();
  app = createApp({
    db,
    logger,
    whatsapp: {
      appSecret: SECRET,
      verifyToken: 'token-de-verificacion-largo',
      enqueue: bossEnqueue(boss),
    },
  });
});

afterAll(async () => {
  await boss.stop({ timeout: 5_000 });
  await db.destroy();
  await owner.destroy();
});

describe('webhook → base y cola', () => {
  it('un mensaje nuevo crea cliente, conversación, mensaje, evento y un trabajo', async () => {
    const wamid = `wamid.${run}.1`;
    expect((await postSigned(textFrom('5491100000001', wamid, 'hola'))).status).toBe(200);
    const msg = await inbound(wamid);
    expect(msg).toMatchObject({ direction: 'in', kind: 'text', body: 'hola', status: 'received' });
    const customer = await db
      .selectFrom('customers')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('wa_id', '=', '5491100000001')
      .executeTakeFirstOrThrow();
    expect(customer).toMatchObject({ bsuid: 'AR.5491100000001', name: 'Ana' });
    expect(await jobsFor(wamid)).toBe(1);
    const events = await db
      .selectFrom('webhook_events')
      .select(['messages'])
      .where('tenant_id', '=', tenantId)
      .execute();
    expect(events.length).toBeGreaterThanOrEqual(1);
  });

  it('Meta reintenta el mismo webhook: no hay mensaje ni trabajo duplicado', async () => {
    const wamid = `wamid.${run}.dup`;
    const body = textFrom('5491100000002', wamid, 'repetido');
    for (let i = 0; i < 3; i++) expect((await postSigned(body)).status).toBe(200);
    const rows = await db
      .selectFrom('messages')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('wamid', '=', wamid)
      .execute();
    expect(rows).toHaveLength(1);
    expect(await jobsFor(wamid)).toBe(1);
  });

  it('reintentos en paralelo tampoco duplican', async () => {
    const wamid = `wamid.${run}.race`;
    const body = textFrom('5491100000003', wamid, 'carrera');
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => postSigned(body)));
    // Alguno puede chocar con el índice único y dar 500: Meta lo reintentaría y quedaría igual.
    expect(results.some((r) => r.status === 'fulfilled' && r.value.status === 200)).toBe(true);
    expect(await jobsFor(wamid)).toBe(1);
    expect(
      (await db.selectFrom('messages').select('id').where('wamid', '=', wamid).execute()).length,
    ).toBe(1);
  });

  it('si encolar falla, no queda el mensaje (todo en una transacción) y Meta puede reintentar', async () => {
    const wamid = `wamid.${run}.rollback`;
    const parsed = JSON.parse(textFrom('5491100000004', wamid, 'x')) as Parameters<
      typeof ingestWebhook
    >[1];
    await expect(
      ingestWebhook(db, parsed, () => Promise.reject(new Error('cola caída'))),
    ).rejects.toThrow('cola caída');
    expect(
      await db.selectFrom('messages').select('id').where('wamid', '=', wamid).execute(),
    ).toEqual([]);
    const ok = await ingestWebhook(db, parsed, bossEnqueue(boss));
    expect(ok.queued).toBe(1);
  });

  it('un número que no es de ningún negocio se guarda como evento y no crea mensajes', async () => {
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: `otro-${run}` },
                messages: [
                  {
                    from: '1',
                    id: `wamid.${run}.otro`,
                    timestamp: '1',
                    type: 'text',
                    text: { body: 'x' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    expect((await postSigned(body)).status).toBe(200);
    expect(
      await db
        .selectFrom('messages')
        .select('id')
        .where('wamid', '=', `wamid.${run}.otro`)
        .execute(),
    ).toEqual([]);
  });
});

describe('worker: eco, idempotencia, estados', () => {
  it('responde con eco citando el mensaje, marca leído y deja la traza', async () => {
    const wamid = `wamid.${run}.eco`;
    await postSigned(textFrom('5491100000010', wamid, 'tienen yerba?'));
    const msg = await inbound(wamid);
    const client = new FakeClient();
    await handleInbound(deps(client), { messageId: msg.id, wamid });
    expect(client.read).toEqual([wamid]);
    expect(client.sent).toEqual([
      {
        to: { waId: '5491100000010', bsuid: 'AR.5491100000010' },
        content: { kind: 'text', body: 'Eco: tienen yerba?' },
      },
    ]);
    const after = await inbound(wamid);
    expect(after.status).toBe('handled');
    expect(after.trace.map((s) => s.step)).toEqual(['webhook', 'job', 'read_typing', 'reply']);

    // El trabajo se repite (pg-boss reintenta): no sale otro mensaje.
    await handleInbound(deps(client), { messageId: msg.id, wamid });
    expect(client.sent).toHaveLength(1);
  });

  it('si Meta falla de forma transitoria, el reintento manda una sola vez', async () => {
    const wamid = `wamid.${run}.retry`;
    await postSigned(textFrom('5491100000011', wamid, 'reintento'));
    const msg = await inbound(wamid);
    const client = new FakeClient();
    client.failNext = new WhatsAppApiError(503, null, 'caído');
    await expect(handleInbound(deps(client), { messageId: msg.id, wamid })).rejects.toThrow(
      'caído',
    );
    await handleInbound(deps(client), { messageId: msg.id, wamid });
    await handleInbound(deps(client), { messageId: msg.id, wamid });
    expect(client.sent).toHaveLength(1);
    const outs = await db
      .selectFrom('messages')
      .select(['status'])
      .where('reply_to', '=', msg.id)
      .execute();
    expect(outs).toEqual([{ status: 'accepted' }]);
  });

  it('los estados avanzan aunque lleguen desordenados o repetidos', async () => {
    const wamid = `wamid.${run}.est`;
    await postSigned(textFrom('5491100000012', wamid, 'estados'));
    const msg = await inbound(wamid);
    await handleInbound(deps(new FakeClient()), { messageId: msg.id, wamid });
    const out = await db
      .selectFrom('messages')
      .select(['wamid'])
      .where('reply_to', '=', msg.id)
      .executeTakeFirstOrThrow();
    const status = (s: string, ts: number) =>
      postSigned(
        payload({
          statuses: [{ id: out.wamid, status: s, timestamp: String(ts), recipient_id: '1' }],
        }),
      );
    await status('read', 30);
    await status('sent', 10);
    await status('delivered', 20);
    await status('read', 30);
    const final = await db
      .selectFrom('messages')
      .select(['status'])
      .where('wamid', '=', out.wamid)
      .executeTakeFirstOrThrow();
    expect(final.status).toBe('read');
  });
});

describe('topes y ventana de 24 h', () => {
  it('pasado el tope por cliente manda un aviso fijo una vez y después silencio', async () => {
    const client = new FakeClient();
    const caps = { perCustomer: 2, total: 100 };
    for (let i = 1; i <= 4; i++) {
      const wamid = `wamid.${run}.cap${i}`;
      await postSigned(textFrom('5491100000020', wamid, `m${i}`));
      await handleInbound(deps(client, caps), { messageId: (await inbound(wamid)).id, wamid });
    }
    expect(client.sent.map((s) => s.content.body)).toEqual(['Eco: m1', 'Eco: m2', CAP_NOTICE]);
  });

  it('fuera de la ventana no llama a Meta y deja el saliente como fallido', async () => {
    const wamid = `wamid.${run}.viejo`;
    await postSigned(
      textFrom('5491100000030', wamid, 'viejo', Math.floor(Date.now() / 1000) - 25 * 3600),
    );
    const msg = await inbound(wamid);
    const client = new FakeClient();
    await handleInbound(deps(client), { messageId: msg.id, wamid });
    expect(client.sent).toEqual([]);
    const out = await db
      .selectFrom('messages')
      .select(['status', 'error'])
      .where('reply_to', '=', msg.id)
      .executeTakeFirstOrThrow();
    expect(out).toEqual({ status: 'failed', error: { reason: 'window_closed' } });
  });
});

describe('eventos que guarda el Worker de Cloudflare', () => {
  const edgeUrl = appUrl.replace('fasttrack_app:app', 'fasttrack_edge:edge');

  it('el rol del Worker solo puede insertar eventos', async () => {
    const edge = createDb(edgeUrl, 1);
    try {
      await sql`insert into webhook_events (source, payload, messages, statuses)
        values ('whatsapp', '{}'::jsonb, 0, 0)`.execute(edge);
      await expect(sql`select id from webhook_events limit 1`.execute(edge)).rejects.toThrow(
        /permission denied/,
      );
      await expect(sql`select id from customers limit 1`.execute(edge)).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await edge.destroy();
    }
  });

  it('la API los procesa una sola vez: mensaje, trabajo y evento marcado', async () => {
    await drainWebhookEvents(db, bossEnqueue(boss));
    const wamid = `wamid.${run}.edge`;
    const edge = createDb(edgeUrl, 1);
    try {
      await sql`insert into webhook_events (source, payload, messages, statuses)
        values ('whatsapp', ${textFrom('5491100000009', wamid, 'desde el borde')}::jsonb, 1, 0)`.execute(
        edge,
      );
    } finally {
      await edge.destroy();
    }
    const [first, second] = await Promise.all([
      drainWebhookEvents(db, bossEnqueue(boss)),
      drainWebhookEvents(db, bossEnqueue(boss)),
    ]);
    expect(first.queued + second.queued).toBe(1);
    expect(await inbound(wamid)).toMatchObject({ body: 'desde el borde', status: 'received' });
    expect(await jobsFor(wamid)).toBe(1);
    const pending = await db
      .selectFrom('webhook_events')
      .select('id')
      .where('processed_at', 'is', null)
      .execute();
    expect(pending).toEqual([]);
    expect(await drainWebhookEvents(db, bossEnqueue(boss))).toEqual({
      events: 0,
      queued: 0,
      skipped: 0,
    });
  });
});
