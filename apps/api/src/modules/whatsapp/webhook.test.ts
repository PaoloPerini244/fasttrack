import { signWebhookBody, WHATSAPP_WEBHOOK_PATH } from '@fasttrack/shared';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
} from 'kysely';
import { pino } from 'pino';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import type { Database } from '../../db/types.js';
import { createApp } from '../../http/app.js';
import { createMemoryLimitStore } from '../../http/rate-limit.js';
import { createWhatsAppClient, WhatsAppApiError } from './client.js';
import type { Ingest } from './routes.js';
import { echoReply } from './worker.js';

const SECRET = 'secreto-de-la-app';
const VERIFY = 'token-de-verificacion-largo';
const db = new Kysely<Database>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (k) => new PostgresIntrospector(k),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});

function appWith(ingest: Ingest, configured = true) {
  return createApp({
    db,
    logger: pino({ level: 'silent' }),
    limitStore: createMemoryLimitStore(),
    ...(configured
      ? {
          whatsapp: { appSecret: SECRET, verifyToken: VERIFY, enqueue: vi.fn() },
          whatsappIngest: ingest,
        }
      : {}),
  });
}

const okIngest = () =>
  vi
    .fn<Ingest>()
    .mockResolvedValue({ eventId: 'e', queued: 1, duplicates: 0, statuses: 0, unknownNumber: 0 });

// El cuerpo con espacios y saltos: la firma se calcula sobre estos bytes, no sobre JSON re-serializado.
const BODY = `{ "object": "whatsapp_business_account",
  "entry": [{ "id": "W", "changes": [{ "field": "messages", "value": {
    "metadata": { "phone_number_id": "PNID" },
    "messages": [{ "from": "549111", "id": "wamid.A", "timestamp": "1700000000", "type": "text", "text": { "body": "hola" } }]
  } }] }] }`;

const post = (app: ReturnType<typeof appWith>, body: string, signature?: string) => {
  const req = request(app).post(WHATSAPP_WEBHOOK_PATH).set('Content-Type', 'application/json');
  return (signature ? req.set('X-Hub-Signature-256', signature) : req).send(body);
};

describe('webhook de WhatsApp · POST', () => {
  it('con firma válida sobre el cuerpo crudo guarda y responde 200', async () => {
    const ingest = okIngest();
    const res = await post(appWith(ingest), BODY, await signWebhookBody(BODY, SECRET));
    expect(res.status).toBe(200);
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest.mock.calls[0]?.[0].entry[0]?.changes[0]?.value.messages?.[0]?.id).toBe('wamid.A');
  });

  it('sin firma, con firma de otro cuerpo o de otro secreto: 401 y no guarda nada', async () => {
    const ingest = okIngest();
    const app = appWith(ingest);
    expect((await post(app, BODY)).status).toBe(401);
    expect(
      (await post(app, BODY, await signWebhookBody(BODY.replace('hola', 'chau'), SECRET))).status,
    ).toBe(401);
    expect((await post(app, BODY, await signWebhookBody(BODY, 'otro'))).status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('firmado pero sin JSON: 400; con otra forma: 200 sin guardar', async () => {
    const ingest = okIngest();
    const app = appWith(ingest);
    expect((await post(app, 'no json', await signWebhookBody('no json', SECRET))).status).toBe(400);
    const otro = '{"hola":1}';
    expect((await post(app, otro, await signWebhookBody(otro, SECRET))).status).toBe(200);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('si la base falla responde 500 para que Meta reintente', async () => {
    const ingest = vi.fn<Ingest>().mockRejectedValue(new Error('sin base'));
    const res = await post(appWith(ingest), BODY, await signWebhookBody(BODY, SECRET));
    expect(res.status).toBe(500);
  });

  it('sin configurar responde 503', async () => {
    const res = await post(appWith(okIngest(), false), BODY, await signWebhookBody(BODY, SECRET));
    expect(res.status).toBe(503);
  });
});

describe('webhook de WhatsApp · GET', () => {
  const get = (query: Record<string, string>) =>
    request(appWith(okIngest())).get(WHATSAPP_WEBHOOK_PATH).query(query);

  it('devuelve el challenge con el token correcto', async () => {
    const res = await get({
      'hub.mode': 'subscribe',
      'hub.verify_token': VERIFY,
      'hub.challenge': '42',
    });
    expect(res.status).toBe(200);
    expect(res.text).toBe('42');
  });

  it('403 con otro token', async () => {
    const res = await get({
      'hub.mode': 'subscribe',
      'hub.verify_token': 'x',
      'hub.challenge': '42',
    });
    expect(res.status).toBe(403);
  });
});

describe('cliente de la Graph API', () => {
  const config = { phoneNumberId: 'PNID', accessToken: 'TOKEN', graphVersion: 'v27.0' };
  const reply = (status: number, body: unknown) =>
    vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(body), { status }));

  it('manda texto al teléfono, citando el entrante, y devuelve el wamid', async () => {
    const fetchMock = reply(200, { messages: [{ id: 'wamid.OUT' }] });
    const client = createWhatsAppClient(config, fetchMock);
    expect(
      await client.send(
        { waId: '549111', bsuid: null },
        { kind: 'text', body: 'hola' },
        'wamid.IN',
      ),
    ).toBe('wamid.OUT');
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('https://graph.facebook.com/v27.0/PNID/messages');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer TOKEN');
    expect(JSON.parse(init?.body as string)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '+549111',
      type: 'text',
      text: { body: 'hola' },
      context: { message_id: 'wamid.IN' },
    });
  });

  it('manda botones al BSUID si no hay teléfono', async () => {
    const fetchMock = reply(200, { messages: [{ id: 'w' }] });
    await createWhatsAppClient(config, fetchMock).send(
      { waId: null, bsuid: 'AR.1' },
      echoReply('text', 'menu'),
    );
    const body = JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string) as Record<
      string,
      unknown
    >;
    expect(body.recipient).toBe('AR.1');
    expect(body.to).toBeUndefined();
    expect(body.interactive).toMatchObject({
      type: 'button',
      action: { buttons: [{ reply: { id: 'si' } }, { reply: { id: 'no' } }] },
    });
  });

  it('marca leído con «escribiendo…»', async () => {
    const fetchMock = reply(200, { success: true });
    await createWhatsAppClient(config, fetchMock).markReadAndTyping('wamid.IN');
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.IN',
      typing_indicator: { type: 'text' },
    });
  });

  it('distingue errores transitorios de los definitivos', async () => {
    const client = (status: number) =>
      createWhatsAppClient(
        config,
        reply(status, { error: { code: 131047, message: 'fuera de ventana' } }),
      );
    const definitive = await client(400)
      .send({ waId: '1', bsuid: null }, { kind: 'text', body: 'x' })
      .catch((e: unknown) => e);
    expect(definitive).toBeInstanceOf(WhatsAppApiError);
    expect((definitive as WhatsAppApiError).transient).toBe(false);
    expect((definitive as WhatsAppApiError).code).toBe(131047);
    const transient = await client(503)
      .send({ waId: '1', bsuid: null }, { kind: 'text', body: 'x' })
      .catch((e: unknown) => e);
    expect((transient as WhatsAppApiError).transient).toBe(true);
  });
});

describe('respuesta de eco', () => {
  it('eco del texto, título del botón y aviso para lo demás', () => {
    expect(echoReply('text', 'hola')).toEqual({ kind: 'text', body: 'Eco: hola' });
    expect(echoReply('button_reply', 'Sí')).toEqual({ kind: 'text', body: 'Elegiste: Sí' });
    expect(echoReply('other', null).kind).toBe('text');
    expect(echoReply('text', ' MENU ').kind).toBe('buttons');
  });
});
