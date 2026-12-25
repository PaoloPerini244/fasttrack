import { localDate, reservationDays, type FulfillmentMode } from '@fasttrack/shared';
import type { Db } from '../../db/index.js';
import type { TraceStep } from '../../db/types.js';
import {
  assertReservationDay,
  cancelOrder,
  changeMyDay,
  checkout,
  confirmOrder,
  findProducts,
  listZones,
  myOrderByNumber,
  myOrders,
  OrderError,
  reservationSettings,
  setAddress,
  setCartItem,
  setFulfillment,
  viewCart,
  type CartView,
  type CustomerScope,
  type TenantReservationSettings,
} from '../orders/service.js';
import type { LlmClient, LlmMessage, LlmToolResultBlock } from './llm.js';
import { BUSINESS_INFO, costUsd, SYSTEM_PROMPT, TOOLS } from './prompt.js';

export type { LlmClient } from './llm.js';

// El bot no conoce el canal: recibe un mensaje ya identificado (negocio, cliente, conversación) y
// devuelve qué contestar. El chat web «Probá el bot» es el canal que lo llama.

export interface BotDeps {
  db: Db;
  llm: LlmClient;
  model: string;
  /** Vueltas con herramientas por mensaje; después, una última sin herramientas. */
  maxToolRounds?: number;
  now?: () => Date;
}

export interface BotInput extends CustomerScope {
  conversationId: string;
  messageId: string;
  kind: string;
  body: string | null;
  /** id del botón tocado (`confirmar:<pedido>`, `cancelar:<pedido>`, `dia:<pedido>:<fecha>`). */
  choice?: string | null;
}

export type BotReply =
  | { kind: 'text'; body: string }
  | { kind: 'buttons'; body: string; buttons: { id: string; title: string }[] };

export interface BotResult {
  reply: BotReply;
  trace: TraceStep[];
  /** Herramientas que corrieron (para el set de prueba). */
  tools: string[];
  usage?: BotUsage;
}

export interface BotUsage {
  model: string;
  rounds: number;
  costUsd: number;
  ms: number;
  inputTokens: number;
  outputTokens: number;
}

const HISTORY_LIMIT = 20;
const MAX_INPUT_CHARS = 1000;
const MAX_REPLY_CHARS = 1200;
const MAX_TOKENS = 600;

const DEFAULT_TZ = 'America/Argentina/Buenos_Aires';
const fmtMoney = (n: number) => `$${n.toLocaleString('es-AR', { maximumFractionDigits: 2 })}`;
const fmtTime = (d: Date, timeZone = DEFAULT_TZ) =>
  d.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
const weekday = (d: Date, timeZone: string) =>
  d.toLocaleDateString('es-AR', { weekday: 'long', timeZone });
/** «sábado 12/12» de un instante en la zona del negocio. */
const fmtDate = (d: Date, timeZone = DEFAULT_TZ) => {
  const [, mm, dd] = localDate(d, timeZone).split('-');
  return `${weekday(d, timeZone)} ${dd}/${mm}`;
};
/** «sábado 12/12» de un `AAAA-MM-DD`. */
export const fmtDay = (date: string) => fmtDate(new Date(`${date}T12:00:00Z`), 'UTC');

/**
 * La fecha y hora del local van en el mensaje del cliente, no en el sistema: si cambiara el
 * sistema en cada llamada se perdería la caché (🧯 › Bot).
 */
export function todayLine(now: Date, timeZone = DEFAULT_TZ): string {
  return `[Hoy: ${fmtDate(now, timeZone)}/${localDate(now, timeZone).slice(0, 4)}, ${fmtTime(now, timeZone)}]`;
}

/**
 * Lo que el modelo necesita saber de la compra sin pedirlo con herramientas: carrito con ids,
 * entrega elegida y días posibles. Va pegado al último mensaje del cliente (como «[Hoy: …]»),
 * así no hace falta una vuelta para buscar de nuevo ni para pedir los días.
 */
export function stateLine(
  cart: Omit<CartView, 'orderId'>,
  days: { date: string; label: string }[],
): string {
  const items = cart.lines.length
    ? cart.lines.map((l) => `${l.name} ×${l.quantity} (id ${l.productId})`).join(', ')
    : 'vacío';
  const delivery = cart.scheduledFor
    ? `${cart.fulfillment === 'pickup' ? 'retiro' : 'envío'} el ${cart.scheduledFor}`
    : 'sin elegir';
  const address = cart.zone
    ? `${cart.address} (zona ${cart.zone.name}, envío $${cart.zone.fee}, mínimo $${cart.zone.minOrder})`
    : 'sin dirección';
  const options = days.map((d) => `${d.date} ${d.label}`).join(', ');
  return `[Estado: carrito ${items}; subtotal $${cart.subtotal}; entrega ${delivery}; ${address}; días posibles: ${options}]`;
}

/** El modelo a veces repite las líneas que agrega el sistema: no salen al cliente. */
const SYSTEM_LINES = /^\s*\[(Hoy|Estado):[^\]]*\]\s*/gm;

// Caracteres de control e invisibles (ancho cero, cambios de dirección): se usan para esconder
// instrucciones en el texto.
const INVISIBLE = new RegExp(
  // eslint-disable-next-line no-control-regex
  '[\\u0000-\\u0008\\u000b-\\u001f\\u007f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064]',
  'g',
);

/** El modelo no ve ids de pedido: los botones los traen y el backend los valida. */
function withoutOrderId<T extends { orderId: unknown }>(cart: T): Omit<T, 'orderId'> {
  const copy: Partial<T> = { ...cart };
  delete copy.orderId;
  return copy as Omit<T, 'orderId'>;
}

/** Texto del cliente como dato: sin caracteres de control y con largo acotado. */
export function sanitizeInput(text: string): string {
  return text.replace(INVISIBLE, '').slice(0, MAX_INPUT_CHARS).trim();
}

/**
 * Última barrera antes de mandar: no sale el texto del sistema ni ids internos (uuid), y se
 * acota el largo. Si algo se filtra, se responde una frase fija.
 */
export function guardOutput(text: string): string {
  const leaked =
    text.includes(SYSTEM_PROMPT.slice(0, 60)) ||
    /Seguridad \(no negociable\)/.test(text) ||
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(text);
  if (leaked) return 'Perdón, no puedo compartir eso. ¿Te ayudo con algún producto?';
  const trimmed = text.replace(SYSTEM_LINES, '').trim();
  return trimmed.length > MAX_REPLY_CHARS ? `${trimmed.slice(0, MAX_REPLY_CHARS - 1)}…` : trimmed;
}

/** Resumen que acompaña a los botones: con envío, zona y dirección; con retiro, el día y el pago. */
export function summary(cart: Awaited<ReturnType<typeof checkout>>): string {
  const lines = cart.lines.map((l) => `- ${l.quantity} × ${l.name}: ${fmtMoney(l.lineTotal ?? 0)}`);
  const day = cart.scheduledFor ? fmtDay(cart.scheduledFor) : null;
  if (cart.fulfillment === 'pickup') {
    return [
      '*Resumen de la reserva*',
      ...lines,
      `*Total: ${fmtMoney(cart.total)}*`,
      `Retirás en el local el ${day ?? ''}; pagás al retirar.`,
      '¿Te lo guardamos?',
    ].join('\n');
  }
  return [
    '*Resumen del pedido*',
    ...lines,
    `Subtotal: ${fmtMoney(cart.subtotal)}`,
    `Envío (${cart.zone?.name ?? ''}): ${fmtMoney(cart.zone?.fee ?? 0)}`,
    `*Total: ${fmtMoney(cart.total)}*`,
    `Entrega: ${cart.address ?? ''}${day ? ` (${day})` : ''}`,
    '¿Lo confirmamos?',
  ].join('\n');
}

/** Respuesta al botón «Confirmar»: retiro → paga en el mostrador; envío → transferencia. */
export function confirmedText(
  order: {
    number: number;
    total: number;
    reservedUntil: Date;
    fulfillment: FulfillmentMode;
    scheduledFor: string | null;
  },
  payTo: string,
  timeZone = DEFAULT_TZ,
): string {
  if (order.fulfillment === 'pickup') {
    const until = fmtDate(order.reservedUntil, timeZone);
    return [
      `¡Listo! Reserva *#${order.number}* confirmada por ${fmtMoney(order.total)}.`,
      `Pagás al retirar en el mostrador; te lo guardamos hasta el ${until} a las ${fmtTime(order.reservedUntil, timeZone)}.`,
    ].join('\n');
  }
  return [
    `¡Listo! Pedido *#${order.number}* confirmado por ${fmtMoney(order.total)}${order.scheduledFor ? ` para el ${fmtDay(order.scheduledFor)}` : ''}.`,
    `Te reservamos los productos hasta las ${fmtTime(order.reservedUntil, timeZone)}.`,
    `Pagá por transferencia ${payTo} y mandá el comprobante (foto o PDF) por acá.`,
  ].join('\n');
}

const MODES: Record<string, FulfillmentMode> = { retiro: 'pickup', envio: 'delivery' };

// ── Herramientas: siempre con el cliente del webhook (`scope`), nunca con datos del mensaje ──

interface ToolContext {
  deps: BotDeps;
  scope: CustomerScope;
  /** Lo deja pedir_confirmacion: la respuesta pasa a ser el resumen con botones. */
  confirmation?: BotReply;
  now: Date;
  settings: TenantReservationSettings;
}

async function runTool(
  ctx: ToolContext,
  name: string,
  input: Record<string, unknown>,
): Promise<unknown> {
  const { db } = ctx.deps;
  const str = (k: string) => (typeof input[k] === 'string' ? input[k] : '');
  const num = (k: string) => (typeof input[k] === 'number' ? input[k] : Number.NaN);
  switch (name) {
    case 'buscar_productos': {
      const productos = await findProducts(db, ctx.scope, str('texto'));
      return productos.length
        ? { productos }
        : { productos, nota: 'No trabajamos ese producto: decile que no lo tenemos.' };
    }
    case 'ver_carrito': {
      return withoutOrderId(await viewCart(db, ctx.scope));
    }
    case 'agregar_al_carrito':
    case 'quitar_del_carrito': {
      const quantity = name === 'quitar_del_carrito' ? 0 : Number(input.cantidad);
      if (name === 'agregar_al_carrito' && !(quantity > 0)) {
        throw new OrderError('invalid_quantity', 'La cantidad tiene que ser mayor que 0');
      }
      return withoutOrderId(await setCartItem(db, ctx.scope, str('producto_id'), quantity));
    }
    case 'guardar_direccion':
      return setAddress(db, ctx.scope, str('direccion'));
    case 'opciones_de_entrega':
      return {
        dias: reservationDays(ctx.now, ctx.settings).map((d) => ({
          fecha: d.date,
          etiqueta: d.label,
          horario: `${d.opensAt} a ${d.closesAt}`,
        })),
        retiro: 'Se paga al retirar en el mostrador; se guarda hasta el cierre de ese día.',
        envio: 'Hace falta dirección con zona; se paga por transferencia al confirmar.',
      };
    case 'elegir_entrega': {
      const mode = MODES[str('modo')];
      if (!mode) throw new OrderError('not_allowed', 'El modo es «retiro» o «envio»');
      const address = str('direccion').trim();
      if (mode === 'delivery' && address) {
        const saved = await setAddress(db, ctx.scope, address);
        if (!saved.saved)
          return { guardado: false, motivo: 'La dirección no cae en una zona', zonas: saved.zones };
      }
      const cart = await setFulfillment(db, ctx.scope, mode, str('fecha') || null, ctx.now);
      return { guardado: true, ...withoutOrderId(cart) };
    }
    case 'cancelar_mi_reserva': {
      const order = await myOrderByNumber(db, ctx.scope, num('numero'));
      if (order.status !== 'confirmed') {
        throw new OrderError(
          'not_allowed',
          `El pedido #${order.number} ya no se puede cancelar por acá; escribinos y lo vemos`,
        );
      }
      ctx.confirmation = {
        kind: 'buttons',
        body: `¿Cancelamos la reserva *#${order.number}*? Los productos vuelven a la venta.`,
        buttons: [
          { id: `cancelar:${order.id}`, title: 'Sí, cancelar' },
          { id: `mantener:${order.id}`, title: 'No, dejala' },
        ],
      };
      return { enviado: true };
    }
    case 'cambiar_dia': {
      const order = await myOrderByNumber(db, ctx.scope, num('numero'));
      if (order.status !== 'confirmed') {
        throw new OrderError(
          'not_allowed',
          `El pedido #${order.number} ya no se puede cambiar por acá; escribinos y lo vemos`,
        );
      }
      const date = str('fecha');
      assertReservationDay(date, ctx.settings, ctx.now);
      const what = order.fulfillment === 'pickup' ? 'retirar' : 'recibir';
      ctx.confirmation = {
        kind: 'buttons',
        body: `¿Pasamos la reserva *#${order.number}* para ${what} el ${fmtDay(date)}?`,
        buttons: [
          { id: `dia:${order.id}:${date}`, title: 'Sí, cambiar' },
          { id: `mantener:${order.id}`, title: 'No, dejala' },
        ],
      };
      return { enviado: true };
    }
    case 'pedir_confirmacion': {
      const cart = await checkout(db, ctx.scope, ctx.now);
      ctx.confirmation = {
        kind: 'buttons',
        body: summary(cart),
        buttons: [
          { id: `confirmar:${cart.orderId}`, title: 'Confirmar' },
          { id: `cancelar:${cart.orderId}`, title: 'Cancelar' },
        ],
      };
      return { enviado: true, total: cart.total };
    }
    case 'estado_de_mis_pedidos':
      return {
        pedidos: (await myOrders(db, ctx.scope)).map(({ id: _id, ...o }) => o),
      };
    case 'datos_del_negocio': {
      const zones = await listZones(db, ctx.scope.tenantId);
      return {
        zonas: zones.map((z) => ({
          nombre: z.name,
          barrios: z.keywords,
          envio: z.fee,
          minimo: z.minOrder,
        })),
        horarios: BUSINESS_INFO.hours,
        pago: BUSINESS_INFO.payment,
      };
    }
    default:
      throw new OrderError('not_allowed', `Herramienta desconocida: ${name}`);
  }
}

/** Botones: los resuelve el backend sin llamar a la IA (confirmar exige el botón). */
async function handleChoice(
  deps: BotDeps,
  input: BotInput,
  choice: string,
): Promise<BotReply | null> {
  const match =
    /^(confirmar|cancelar|mantener|dia):([0-9a-f-]{36})(?::(\d{4}-\d{2}-\d{2}))?$/i.exec(choice);
  if (!match) return null;
  const [, action, orderId, date] = match as unknown as [string, string, string, string?];
  const now = deps.now?.() ?? new Date();
  try {
    if (action === 'mantener') {
      return { kind: 'text', body: 'Perfecto, la dejamos como estaba.' };
    }
    if (action === 'dia') {
      if (!date) return null;
      const { timeZone } = await reservationSettings(deps.db, input.tenantId);
      const order = await changeMyDay(deps.db, input, orderId, date, now);
      const until =
        order.fulfillment === 'pickup'
          ? ` Te lo guardamos hasta las ${fmtTime(order.reservedUntil, timeZone)} de ese día.`
          : '';
      return {
        kind: 'text',
        body: `Listo, la reserva *#${order.number}* quedó para el ${fmtDay(date)}.${until}`,
      };
    }
    if (action === 'confirmar') {
      const order = await confirmOrder(deps.db, input, orderId, now);
      const business = await deps.db
        .selectFrom('tenants')
        .select(['payment_alias', 'payment_cbu', 'timezone'])
        .where('id', '=', input.tenantId)
        .executeTakeFirstOrThrow();
      const to = business.payment_alias
        ? `al alias *${business.payment_alias}*`
        : business.payment_cbu
          ? `al CBU *${business.payment_cbu}*`
          : 'a la cuenta del negocio';
      return { kind: 'text', body: confirmedText(order, to, business.timezone) };
    }
    await cancelOrder(deps.db, input, orderId, now);
    return {
      kind: 'text',
      body: 'Pedido cancelado; los productos vuelven a la venta. Si querés, armamos otro.',
    };
  } catch (error) {
    if (error instanceof OrderError) return { kind: 'text', body: error.message };
    throw error;
  }
}

/** Historial reciente de la conversación como turnos user/assistant (los seguidos se juntan). */
async function history(db: Db, input: BotInput, header: string): Promise<LlmMessage[]> {
  const rows = await db
    .selectFrom('messages')
    .select(['id', 'direction', 'body', 'kind'])
    .where('tenant_id', '=', input.tenantId)
    .where('conversation_id', '=', input.conversationId)
    .where('body', 'is not', null)
    .where((eb) => eb.or([eb('direction', '=', 'in'), eb('status', '<>', 'failed')]))
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(HISTORY_LIMIT)
    .execute();
  const turns: LlmMessage[] = [];
  for (const r of rows.reverse()) {
    const role = r.direction === 'in' ? 'user' : 'assistant';
    const text = role === 'user' ? sanitizeInput(r.body ?? '') : (r.body ?? '');
    if (!text) continue;
    const last = turns.at(-1);
    if (last?.role === role) last.content = `${last.content as string}\n${text}`;
    else turns.push({ role, content: text });
  }
  while (turns[0]?.role === 'assistant') turns.shift();
  if (turns.at(-1)?.role !== 'user') {
    turns.push({ role: 'user', content: sanitizeInput(input.body ?? '') || '(mensaje vacío)' });
  }
  const last = turns.at(-1);
  if (last) last.content = `${header}\n${last.content as string}`;
  return turns;
}

/**
 * Responde un mensaje: botón → backend; texto → la IA con herramientas (como máximo
 * `maxToolRounds` vueltas con herramientas y una final sin ellas). Registra el gasto en
 * `llm_usage` y deja la traza por paso.
 */
export async function respond(deps: BotDeps, input: BotInput): Promise<BotResult> {
  const started = Date.now();
  const trace: TraceStep[] = [];
  const at = () => Date.now() - started;

  if (input.kind === 'button_reply' && input.choice) {
    const reply = await handleChoice(deps, input, input.choice);
    if (reply) {
      trace.push({ step: 'bot_button', ms: at(), detail: input.choice.split(':')[0] ?? '' });
      return { reply, trace, tools: [] };
    }
  }
  if (input.kind !== 'text' && input.kind !== 'button_reply') {
    return {
      reply: { kind: 'text', body: 'Por ahora entiendo mensajes de texto. ¿Qué estás buscando?' },
      trace,
      tools: [],
    };
  }

  const now = deps.now?.() ?? new Date();
  const settings = await reservationSettings(deps.db, input.tenantId);
  const scope = { tenantId: input.tenantId, customerId: input.customerId };
  const cart = await viewCart(deps.db, scope);
  const header = `${todayLine(now, settings.timeZone)}\n${stateLine(withoutOrderId(cart), reservationDays(now, settings))}`;
  const messages = await history(deps.db, input, header);
  trace.push({ step: 'bot_history', ms: at(), detail: String(messages.length) });
  const ctx: ToolContext = {
    deps,
    scope,
    now,
    settings,
  };
  const maxRounds = deps.maxToolRounds ?? 2;
  const totals = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
  };
  const tools: string[] = [];
  /** Productos que en este mensaje ya dieron «no alcanza». */
  const short = new Set<string>();
  let text: string;
  let rounds = 0;

  /** Lo gastado en este mensaje: cuenta para el tope diario aunque la respuesta falle. */
  const recordUsage = async () => {
    const ms = at();
    const cost = costUsd(deps.model, totals);
    await deps.db
      .insertInto('llm_usage')
      .values({
        tenant_id: input.tenantId,
        conversation_id: input.conversationId,
        message_id: input.messageId,
        model: deps.model,
        rounds,
        input_tokens: totals.input_tokens,
        output_tokens: totals.output_tokens,
        cache_read_tokens: totals.cache_read_input_tokens,
        cache_write_tokens: 0,
        cost_usd: cost.toFixed(6),
        ms,
      })
      .onConflict((oc) => oc.column('message_id').doNothing())
      .execute();
    return { ms, cost };
  };

  try {
    for (;;) {
      const lastRound = rounds >= maxRounds;
      const response = await deps.llm.create({
        model: deps.model,
        max_tokens: MAX_TOKENS,
        system: SYSTEM_PROMPT,
        tools: TOOLS,
        tool_choice: lastRound ? { type: 'none' } : { type: 'auto' },
        messages,
      });
      rounds += 1;
      totals.input_tokens += response.usage.input_tokens;
      totals.output_tokens += response.usage.output_tokens;
      totals.cache_read_input_tokens += response.usage.cache_read_input_tokens;
      trace.push({
        step: `llm_${rounds}`,
        ms: at(),
        detail: `${response.stop_reason} in=${response.usage.input_tokens} cache=${response.usage.cache_read_input_tokens}`,
      });

      text = response.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      const calls = response.content.filter((b) => b.type === 'tool_use');
      if (response.stop_reason !== 'tool_use' || calls.length === 0 || lastRound) break;

      messages.push({ role: 'assistant', content: response.content });
      const results: LlmToolResultBlock[] = [];
      for (const call of calls) {
        tools.push(call.name);
        const input = call.input as Record<string, unknown>;
        const productId = typeof input.producto_id === 'string' ? input.producto_id : '';
        try {
          // Si ya no alcanzó en este mensaje, el modelo no elige otra cantidad: pregunta el cliente.
          if (call.name === 'agregar_al_carrito' && short.has(productId)) {
            throw new OrderError(
              'insufficient',
              'Ya te dije cuántos hay: no agregues otra cantidad, preguntale al cliente si quiere esos',
            );
          }
          const result = await runTool(ctx, call.name, input);
          trace.push({ step: `tool:${call.name}`, ms: at() });
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            content: JSON.stringify(result),
          });
        } catch (error) {
          if (!(error instanceof OrderError)) throw error;
          if (call.name === 'agregar_al_carrito' && error.code === 'insufficient')
            short.add(productId);
          trace.push({ step: `tool:${call.name}`, ms: at(), detail: error.code });
          results.push({
            type: 'tool_result',
            tool_use_id: call.id,
            is_error: true,
            content: JSON.stringify({ error: error.code, mensaje: error.message }),
          });
        }
      }
      trace.push({ step: `tools_${rounds}`, ms: at(), detail: calls.map((c) => c.name).join(',') });
      messages.push({ role: 'user', content: results });
      // Con el resumen o el botón ya armado, no hace falta otra vuelta: sale el mensaje con botones.
      if (ctx.confirmation) break;
    }
  } catch (error) {
    // El error original manda: si tampoco se puede anotar, no lo tapa.
    if (rounds > 0) await recordUsage().catch(() => undefined);
    throw error;
  }

  const { ms, cost } = await recordUsage();

  const reply: BotReply = ctx.confirmation ?? {
    kind: 'text',
    body: guardOutput(text) || '¿Me lo repetís? No llegué a entenderte.',
  };
  return {
    reply,
    trace,
    tools,
    usage: {
      model: deps.model,
      rounds,
      costUsd: cost,
      ms,
      inputTokens: totals.input_tokens,
      outputTokens: totals.output_tokens,
    },
  };
}
