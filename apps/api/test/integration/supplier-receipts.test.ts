// Hito 8.5 · Terminado cuando: un mensaje del número del proveedor con lo de una orden abierta deja
// la recepción registrada sola; uno con una diferencia deja un borrador que se confirma; la misma
// carga por MCP. Claude se simula (solo devuelve la herramienta); la base y el cruce son reales.
import { createHash, randomBytes } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import { createMemoryLimitStore } from '../../src/http/rate-limit.js';
import { hashPassword } from '../../src/modules/auth/passwords.js';
import type { LlmClient } from '../../src/modules/bot/bot.js';
import { createDemoStore, storeMessage, type DemoStore } from '../../src/modules/bot/demo-store.js';
import type { Actor } from '../../src/modules/inventory/service.js';
import { createOrder, orderDetail } from '../../src/modules/purchases/service.js';
import {
  confirmDraft,
  discardDraft,
  registerDelivery,
} from '../../src/modules/supplier-receipts/service.js';
import { routeByContact, supplierFor } from '../../src/modules/supplier-receipts/whatsapp.js';
import type { Responder } from '../../src/modules/whatsapp/worker.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);
let store: DemoStore;
let actor: Actor;
let supplierA: string;
let supplierB: string;

/** Claude simulado: devuelve siempre la herramienta con estas líneas. */
function extracting(input: object): LlmClient & { calls: number } {
  const llm = {
    calls: 0,
    create(params: Anthropic.MessageCreateParamsNonStreaming) {
      llm.calls += 1;
      return Promise.resolve({
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: params.model,
        content: [{ type: 'tool_use', id: 'tu', name: 'registrar_recepcion', input }],
        stop_reason: 'tool_use',
        stop_sequence: null,
        usage: { input_tokens: 400, output_tokens: 80, cache_read_input_tokens: 0 },
      } as unknown as Anthropic.Message);
    },
  };
  return llm;
}

const customerBot: Responder = () =>
  Promise.resolve({ reply: { kind: 'text', body: 'bot de clientes' }, trace: [] });

async function supplier(name: string, phone: string) {
  const row = await db
    .insertInto('suppliers')
    .values({ tenant_id: store.tenantId, name, phone })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function purchase(
  supplierId: string,
  lines: [keyof DemoStore['products'], number, number][],
) {
  return createOrder(db, actor, {
    supplierId,
    locationId: store.locationId,
    lines: lines.map(([key, quantity, unitCost]) => ({
      productId: store.products[key],
      quantity,
      unitCost,
    })),
  });
}

/** Mensaje entrante de un número, como lo deja la ingesta de WhatsApp. */
async function inbound(waId: string, body: string) {
  const { customerId, conversationId } = await store.customer(waId);
  const messageId = await storeMessage(db, store, conversationId, 'in', body);
  return {
    tenantId: store.tenantId,
    customerId,
    conversationId,
    messageId,
    kind: 'text',
    body,
    choice: null,
    media: null,
  };
}

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, `prov-${run}`);
  actor = { tenantId: store.tenantId, userId: null, branchId: null };
  supplierA = await supplier('Distribuidora Norte', '+54 9 11 5555-0001');
  supplierB = await supplier('Mayorista Sur', '+5491155550002');
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('vía WhatsApp', () => {
  it('reconoce al proveedor por teléfono y guarda su BSUID; un cliente va al bot', async () => {
    const msg = await inbound('5491155550001', 'hola');
    await db
      .updateTable('customers')
      .set({ bsuid: `BS.${run}` })
      .where('id', '=', msg.customerId)
      .execute();
    expect((await supplierFor(db, store.tenantId, msg.customerId))?.id).toBe(supplierA);
    const saved = await db
      .selectFrom('suppliers')
      .select('wa_bsuid')
      .where('id', '=', supplierA)
      .executeTakeFirstOrThrow();
    expect(saved.wa_bsuid).toBe(`BS.${run}`);

    const route = routeByContact(
      { db, llm: extracting({ lines: [] }), model: 'claude-haiku-4-5' },
      customerBot,
    );
    const client = await inbound('5491100000000', 'tienen yerba?');
    expect((await route(client)).reply.body).toBe('bot de clientes');
  });

  it('lo que coincide con la orden abierta se registra solo, una sola vez', async () => {
    const orderId = await purchase(supplierA, [
      ['playadito', 10, 3000],
      ['arroz', 20, 1200],
    ]);
    const llm = extracting({
      lines: [
        { product: 'Yerba Playadito 1 kg', quantity: 10, unitCost: 3020 },
        { product: 'arroz gallo', quantity: 12 },
      ],
    });
    const route = routeByContact({ db, llm, model: 'claude-haiku-4-5' }, customerBot);
    const msg = await inbound('5491155550001', 'Te dejé 10 Playadito a 3020 y 12 arroz Gallo');
    const first = await route(msg);
    expect(first.reply.body).toContain('Recepción registrada');
    // El mismo mensaje otra vez (reintento de la cola): no se carga de nuevo.
    await route(msg);

    const detail = await orderDetail(db, actor, orderId);
    expect(detail.status).toBe('partial');
    expect(detail.receipts).toHaveLength(1);
    expect(detail.receipts[0]?.channel).toBe('whatsapp');
    expect(detail.lines.map((l) => Number(l.receivedQuantity)).sort()).toEqual([10, 12]);
    const usage = await db
      .selectFrom('llm_usage')
      .select('id')
      .where('message_id', '=', msg.messageId)
      .execute();
    expect(usage).toHaveLength(1);
  });

  it('con una diferencia queda un borrador; se confirma corregido', async () => {
    const orderId = await purchase(supplierA, [['coca', 24, 1500]]);
    const llm = extracting({
      orderNumber: (await orderDetail(db, actor, orderId)).number,
      lines: [{ product: 'Coca-Cola 2,25 l', quantity: 24, unitCost: 1800 }],
    });
    const route = routeByContact({ db, llm, model: 'claude-haiku-4-5' }, customerBot);
    const msg = await inbound('5491155550001', '24 coca a 1800, aumentó');
    expect((await route(msg)).reply.body).toContain('borrador');

    const draft = await db
      .selectFrom('supplier_receipts')
      .select(['id', 'status', 'issues', 'order_id'])
      .where('source_ref', '=', msg.messageId)
      .executeTakeFirstOrThrow();
    expect(draft).toMatchObject({ status: 'draft', issues: ['price_mismatch'], order_id: orderId });
    expect((await orderDetail(db, actor, orderId)).receipts).toHaveLength(0);

    const line = (await orderDetail(db, actor, orderId)).lines[0];
    const confirm = () =>
      confirmDraft(db, actor, draft.id, {
        orderId,
        lines: [
          {
            orderLineId: line?.id,
            productId: store.products.coca,
            quantity: 24,
            damaged: 0,
            unitCost: 1800,
          },
        ],
      });
    await confirm();
    await expect(confirm()).rejects.toMatchObject({ status: 409 });
    const after = await orderDetail(db, actor, orderId);
    expect(after.status).toBe('received');
    expect(Number(after.receipts[0]?.lines[0]?.unitCost)).toBe(1800);
    await expect(discardDraft(db, actor, draft.id)).rejects.toMatchObject({ status: 409 });
  });

  it('un proveedor no alcanza órdenes de otro: queda sin orden y no mueve nada', async () => {
    const orderA = await purchase(supplierA, [['fideos', 30, 900]]);
    const result = await registerDelivery(db, {
      tenantId: store.tenantId,
      supplierId: supplierB,
      channel: 'whatsapp',
      sourceRef: `b-${run}`,
      text: 'van 30 fideos Matarazzo',
      userId: null,
      orderNumber: (await orderDetail(db, actor, orderA)).number,
      lines: [{ product: 'Fideos spaghetti Matarazzo 500 g', quantity: 30 }],
    });
    expect(result).toMatchObject({ status: 'draft', issues: ['no_open_order'], orderNumber: null });
    expect((await orderDetail(db, actor, orderA)).receipts).toHaveLength(0);
  });
});

describe('vía MCP con OAuth', () => {
  const app = createApp({
    db,
    logger: pino({ level: 'silent' }),
    limitStore: createMemoryLimitStore(),
  });
  const redirectUri = 'https://claude.ai/api/mcp/auth_callback';

  async function staff(role: 'owner' | 'viewer') {
    const email = `${role}-${run}@fasttrack.test`;
    const user = await owner
      .insertInto('users')
      .values({ email, name: role, password_hash: await hashPassword('clave-segura-123') })
      .returning('id')
      .executeTakeFirstOrThrow();
    await owner
      .insertInto('memberships')
      .values({ tenant_id: store.tenantId, user_id: user.id, role })
      .execute();
    return email;
  }

  /** Registro dinámico, authorize con PKCE, login de Fasttrack y canje del código. */
  async function connect(email: string) {
    const reg = await request(app)
      .post('/register')
      .send({
        client_name: 'Claude',
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: 'none',
      });
    expect(reg.status).toBe(201);
    const clientId = (reg.body as { client_id: string }).client_id;
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const page = await request(app).get('/authorize').query({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state: 'xyz',
    });
    expect(page.status).toBe(200);
    const requestId = /name="request" value="([^"]+)"/.exec(page.text)?.[1] ?? '';
    const login = await request(app)
      .post('/oauth/login')
      .type('form')
      .send({ request: requestId, email, password: 'clave-segura-123' });
    return { login, clientId, verifier };
  }

  async function callTool(token: string, name: string, args: object) {
    const res = await request(app)
      .post('/mcp')
      .set('Authorization', `Bearer ${token}`)
      .set('Accept', 'application/json, text/event-stream')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    expect(res.status).toBe(200);
    const raw = res.text.startsWith('{') ? res.text : (/^data: (.*)$/m.exec(res.text)?.[1] ?? '');
    const body = JSON.parse(raw) as { result: { content: { text: string }[]; isError?: boolean } };
    return body.result;
  }

  it('Claude conectado con el usuario carga la recepción una sola vez', async () => {
    const { login, clientId, verifier } = await connect(await staff('owner'));
    expect(login.status).toBe(302);
    const back = new URL(login.headers.location as string);
    expect(back.searchParams.get('state')).toBe('xyz');
    const token = await request(app)
      .post('/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code'),
        code_verifier: verifier,
        client_id: clientId,
        redirect_uri: redirectUri,
      });
    expect(token.status).toBe(200);
    const access = (token.body as { access_token: string }).access_token;

    const orderId = await purchase(supplierB, [['cafe', 12, 4000]]);
    const args = {
      proveedor: 'mayorista sur',
      texto: 'Entregamos 12 café La Virginia',
      lineas: [{ product: 'Café molido La Virginia 250 g', quantity: 12 }],
    };
    const first = await callTool(access, 'registrar_recepcion', args);
    expect(JSON.parse(first.content[0]?.text ?? '{}')).toMatchObject({
      estado: 'registered',
      yaCargado: false,
    });
    const again = await callTool(access, 'registrar_recepcion', args);
    expect(JSON.parse(again.content[0]?.text ?? '{}')).toMatchObject({ yaCargado: true });
    const detail = await orderDetail(db, actor, orderId);
    expect(detail.receipts).toHaveLength(1);
    expect(detail.receipts[0]?.channel).toBe('mcp');
    // El código no se puede canjear dos veces.
    const reuse = await request(app)
      .post('/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code'),
        code_verifier: verifier,
        client_id: clientId,
      });
    expect(reuse.status).toBe(400);
  });

  it('un rol sin stock.receive no conecta', async () => {
    const { login } = await connect(await staff('viewer'));
    expect(login.status).toBe(401);
    expect(login.text).toContain('Tu rol no puede cargar recepciones');
  });
});
