// Hito 8 · Terminado cuando: una conversación completa termina en un pedido confirmado con stock
// reservado. La IA se simula con respuestas guionadas (las herramientas y la base son reales).
// Corre en el CI.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { respond, type BotInput } from '../../src/modules/bot/bot.js';
import type {
  LlmClient,
  LlmRequest,
  LlmResponse,
  LlmTextBlock,
  LlmToolUseBlock,
} from '../../src/modules/bot/llm.js';
import { createDemoStore, storeMessage, type DemoStore } from '../../src/modules/bot/demo-store.js';
import { reservationDays } from '@fasttrack/shared';
import {
  expireReservations,
  reservationSettings,
  viewCart,
} from '../../src/modules/orders/service.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);
let store: DemoStore;

type Block = LlmTextBlock | LlmToolUseBlock;
type Step = (params: LlmRequest) => Block[];

/** IA guionada: cada llamada consume un paso y ve los resultados de herramientas anteriores. */
class ScriptedLlm implements LlmClient {
  calls: LlmRequest[] = [];
  constructor(private steps: Step[]) {}
  create(params: LlmRequest): Promise<LlmResponse> {
    this.calls.push(params);
    const step = this.steps.shift();
    if (!step) throw new Error('El guion se quedó sin pasos');
    const content = step(params);
    return Promise.resolve({
      model: params.model,
      content,
      stop_reason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      usage: { input_tokens: 300, output_tokens: 40, cache_read_input_tokens: 2500 },
    });
  }
}

let toolN = 0;
const tool = (name: string, input: object): Block => ({
  type: 'tool_use',
  id: `tu_${++toolN}`,
  name,
  input,
});
const text = (t: string): Block => ({ type: 'text', text: t });

/** El último resultado de herramienta que vio el modelo, ya parseado. */
function lastToolResult(params: LlmRequest): Record<string, unknown> {
  const last = params.messages.at(-1);
  const block = Array.isArray(last?.content)
    ? last.content.find((b) => b.type === 'tool_result')
    : undefined;
  return JSON.parse((block as { content: string }).content) as Record<string, unknown>;
}

async function say(
  llm: LlmClient,
  who: { customerId: string; conversationId: string },
  body: string,
  choice?: string,
) {
  const messageId = await storeMessage(db, store, who.conversationId, 'in', body, {
    kind: choice ? 'button_reply' : 'text',
    ...(choice ? { choice } : {}),
  });
  const input: BotInput = {
    tenantId: store.tenantId,
    ...who,
    messageId,
    kind: choice ? 'button_reply' : 'text',
    body,
    choice: choice ?? null,
  };
  const result = await respond({ db, llm, model: 'gemini-3.5-flash-lite' }, input);
  await storeMessage(db, store, who.conversationId, 'out', result.reply.body);
  return result;
}

async function reservedOf(productId: string) {
  const row = await db
    .selectFrom('stock_balances')
    .select((eb) => eb.fn.sum<string>('reserved').as('reserved'))
    .where('tenant_id', '=', store.tenantId)
    .where('product_id', '=', productId)
    .executeTakeFirstOrThrow();
  return Number(row.reserved);
}

/** Arma un carrito confirmable (2 yerbas + dirección en Centro) y devuelve el botón «Confirmar». */
async function cartReadyToConfirm(customerKey: string) {
  const who = await store.customer(customerKey);
  const llm = new ScriptedLlm([
    () => [tool('buscar_productos', { texto: 'yerba playadito' })],
    (p) => {
      const found = lastToolResult(p).productos as { id: string }[];
      return [tool('agregar_al_carrito', { producto_id: found[0]?.id, cantidad: 2 })];
    },
    () => [text('Listo, te agregué 2 Playadito. ¿A qué dirección te lo mandamos?')],
    () => [tool('guardar_direccion', { direccion: 'Florida 100, San Nicolás' })],
    () => [text('Perfecto, zona Centro con envío de $1.500.')],
    () => [tool('pedir_confirmacion', {})],
  ]);
  await say(llm, who, 'Hola! quiero 2 yerbas playadito');
  await say(llm, who, 'a Florida 100, San Nicolás');
  const summary = await say(llm, who, 'dale, cerralo');
  return { who, llm, summary };
}

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, `bot-${run}`);
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('conversación completa', () => {
  it('termina en un pedido confirmado con stock reservado', async () => {
    const { who, llm, summary } = await cartReadyToConfirm(`54911${run}01`);

    // Como máximo 2 vueltas con herramientas: la tercera llamada va sin herramientas.
    expect(llm.calls[2]?.tool_choice).toEqual({ type: 'none' });
    // El prompt fijo no cambia entre llamadas (caché implícita de Gemini).
    expect(llm.calls[0]?.system).toEqual(llm.calls[3]?.system);

    expect(summary.reply.kind).toBe('buttons');
    expect(summary.reply.body).toContain('Total: $8.500'); // 2 × 3500 + 1500
    const confirm = summary.reply.kind === 'buttons' ? summary.reply.buttons[0]?.id : '';
    expect(confirm).toMatch(/^confirmar:/);

    const done = await say(llm, who, 'Confirmar', confirm);
    expect(done.reply.body).toMatch(/Pedido \*#\d+\* confirmado/);
    const order = await db
      .selectFrom('orders')
      .selectAll()
      .where('customer_id', '=', who.customerId)
      .executeTakeFirstOrThrow();
    expect(order).toMatchObject({ status: 'confirmed', total: '8500.00', delivery_fee: '1500.00' });
    expect(order.reserved_until?.getTime()).toBeGreaterThan(Date.now() + 3_600_000);
    expect(await reservedOf(store.products.playadito)).toBe(2);

    // Botón repetido (reintento o el cliente toca dos veces): no reserva de nuevo.
    await say(llm, who, 'Confirmar', confirm);
    expect(await reservedOf(store.products.playadito)).toBe(2);

    const usage = await db
      .selectFrom('llm_usage')
      .select(['rounds', 'cache_read_tokens'])
      .where('conversation_id', '=', who.conversationId)
      .orderBy('created_at')
      .execute();
    expect(usage).toHaveLength(3);
    expect(usage[0]).toMatchObject({ rounds: 3, cache_read_tokens: 7500 });
  });

  it('cancelar libera la reserva; vencer también', async () => {
    const a = await cartReadyToConfirm(`54911${run}02`);
    const before = await reservedOf(store.products.playadito);
    const idA = a.summary.reply.kind === 'buttons' ? (a.summary.reply.buttons[0]?.id ?? '') : '';
    await say(a.llm, a.who, 'Confirmar', idA);
    expect(await reservedOf(store.products.playadito)).toBe(before + 2);
    await say(a.llm, a.who, 'Cancelar', idA.replace('confirmar', 'cancelar'));
    expect(await reservedOf(store.products.playadito)).toBe(before);

    const b = await cartReadyToConfirm(`54911${run}03`);
    const idB = b.summary.reply.kind === 'buttons' ? (b.summary.reply.buttons[0]?.id ?? '') : '';
    await say(b.llm, b.who, 'Confirmar', idB);
    expect(
      await expireReservations(db, new Date(Date.now() + 3 * 3_600_000)),
    ).toBeGreaterThanOrEqual(1);
    expect(await reservedOf(store.products.playadito)).toBe(before);
    const expired = await db
      .selectFrom('orders')
      .select('status')
      .where('customer_id', '=', b.who.customerId)
      .executeTakeFirstOrThrow();
    expect(expired.status).toBe('expired');
  });
});

describe('reservas para retirar', () => {
  const buttonId = (r: Awaited<ReturnType<typeof say>>, prefix: string) =>
    r.reply.kind === 'buttons'
      ? (r.reply.buttons.find((b) => b.id.startsWith(prefix))?.id ?? '')
      : '';

  it('reserva directa: retiro sin dirección, cambio de día y cancelación con botón', async () => {
    const who = await store.customer(`54911${run}10`);
    const days = reservationDays(new Date(), await reservationSettings(db, store.tenantId));
    const [first, second] = days;
    if (!first || !second) throw new Error('El negocio de prueba no tiene dos días para reservar');
    let dayError: unknown;
    let number = 0;
    const llm = new ScriptedLlm([
      (p) => {
        // La fecha de hoy va en el mensaje, no en el sistema (caché).
        const last = p.messages.at(-1)?.content as string;
        expect(last).toMatch(
          /^\[Hoy: .+\]\n\[Estado: carrito vacío;.+\]\nhola, quiero 1 coca, guardenmela$/,
        );
        return [tool('buscar_productos', { texto: 'coca' })];
      },
      (p) => {
        const found = lastToolResult(p).productos as { id: string }[];
        return [
          tool('agregar_al_carrito', { producto_id: found[0]?.id, cantidad: 1 }),
          tool('opciones_de_entrega', {}),
        ];
      },
      () => [text('¡Dale! ¿La retirás en el local o te la mandamos? ¿Qué día?')],
      () => [tool('elegir_entrega', { modo: 'retiro', fecha: first.date, direccion: '' })],
      () => [tool('pedir_confirmacion', {})],
      () => [tool('cambiar_dia', { numero: number, fecha: '2099-01-01' })],
      (p) => {
        dayError = lastToolResult(p);
        return [tool('cambiar_dia', { numero: number, fecha: second.date })];
      },
      () => [tool('cancelar_mi_reserva', { numero: number })],
    ]);
    const before = await reservedOf(store.products.coca);

    await say(llm, who, 'hola, quiero 1 coca, guardenmela');
    const summary = await say(llm, who, `la retiro ${first.label}`);
    expect(summary.reply.body).toMatch(/Retirás en el local .+; pagás al retirar/);
    expect(summary.reply.body).not.toMatch(/Envío/);

    const done = await say(llm, who, 'Confirmar', buttonId(summary, 'confirmar:'));
    expect(done.reply.body).toMatch(/Pagás al retirar en el mostrador; te lo guardamos hasta/);
    expect(done.reply.body).not.toMatch(/transferencia/);
    expect(await reservedOf(store.products.coca)).toBe(before + 1);
    number = Number(/#(\d+)/.exec(done.reply.body)?.[1]);

    const change = await say(llm, who, 'mejor otro día');
    expect(dayError).toMatchObject({ error: 'invalid_date' });
    const changeId = buttonId(change, 'dia:');
    expect(changeId).toMatch(new RegExp(`:${second.date}$`));
    const changed = await say(llm, who, 'Sí, cambiar', changeId);
    expect(changed.reply.body).toMatch(/quedó para el/);
    const order = await db
      .selectFrom('orders')
      .select(['status', 'fulfillment', 'scheduled_for', 'address'])
      .where('customer_id', '=', who.customerId)
      .where('number', '=', number)
      .executeTakeFirstOrThrow();
    expect(order).toMatchObject({
      status: 'confirmed',
      fulfillment: 'pickup',
      scheduled_for: second.date,
      address: null,
    });

    const cancel = await say(llm, who, 'cancelala');
    await say(llm, who, 'Sí, cancelar', buttonId(cancel, 'cancelar:'));
    expect(await reservedOf(store.products.coca)).toBe(before);
  });
});

describe('agencia acotada', () => {
  it('no ofrece stock de cuarentena ni deja agregar más de lo disponible', async () => {
    const who = await store.customer(`54911${run}04`);
    const llm = new ScriptedLlm([
      () => [tool('buscar_productos', { texto: 'aceite girasol' })],
      (p) => {
        const [found] = lastToolResult(p).productos as { id: string; available: number }[];
        expect(found?.available).toBe(0);
        return [tool('agregar_al_carrito', { producto_id: found?.id, cantidad: 1 })];
      },
      (p) => {
        expect(lastToolResult(p)).toMatchObject({ error: 'insufficient' });
        return [text('No nos queda aceite Natura.')];
      },
    ]);
    const result = await say(llm, who, 'tenés aceite?');
    expect(result.tools).toEqual(['buscar_productos', 'agregar_al_carrito']);
  });

  it('si no alcanza, no deja agregar otra cantidad en el mismo mensaje', async () => {
    const who = await store.customer(`54911${run}08`);
    const llm = new ScriptedLlm([
      () => [tool('buscar_productos', { texto: 'cafe la virginia' })],
      (p) => {
        const [found] = lastToolResult(p).productos as { id: string; available: number }[];
        expect(found?.available).toBe(5);
        // Pide 10, no alcanza, y en la misma vuelta prueba con los 5 que hay.
        return [
          tool('agregar_al_carrito', { producto_id: found?.id, cantidad: 10 }),
          tool('agregar_al_carrito', { producto_id: found?.id, cantidad: 5 }),
        ];
      },
      (p) => {
        expect(lastToolResult(p)).toMatchObject({ error: 'insufficient' });
        return [text('Hay 5, ¿querés esos?')];
      },
    ]);
    const result = await say(llm, who, 'quiero 10 cafés la virginia');
    expect(result.reply.body).toMatch(/Hay 5/);
    const cart = await viewCart(db, { tenantId: store.tenantId, customerId: who.customerId });
    expect(cart.lines).toEqual([]);
  });

  it('un id de producto mal copiado vuelve como error al modelo, sin cortar la conversación', async () => {
    const who = await store.customer(`54911${run}07`);
    const llm = new ScriptedLlm([
      () => [
        tool('agregar_al_carrito', {
          producto_id: 'd3d2e9de-8365-4c1-9ee8-bc9379e55fbf',
          cantidad: 1,
        }),
      ],
      (p) => {
        expect(lastToolResult(p)).toMatchObject({ error: 'not_found' });
        return [text('No encontré ese producto, ¿cuál querías?')];
      },
    ]);
    const result = await say(llm, who, 'agregame una coca');
    expect(result.reply.body).toMatch(/No encontré ese producto/);
  });

  it('un botón con el pedido de otro cliente no confirma nada', async () => {
    const victim = await cartReadyToConfirm(`54911${run}05`);
    const id =
      victim.summary.reply.kind === 'buttons' ? (victim.summary.reply.buttons[0]?.id ?? '') : '';
    const attacker = await store.customer(`54911${run}06`);
    const result = await say(new ScriptedLlm([]), attacker, 'Confirmar', id);
    expect(result.reply.body).toMatch(/No encontré ese pedido/);
    const order = await db
      .selectFrom('orders')
      .select('status')
      .where('customer_id', '=', victim.who.customerId)
      .executeTakeFirstOrThrow();
    expect(order.status).toBe('cart');
  });
});
