// Set de conversaciones del bot con la IA de verdad: `pnpm bot:eval [--model gemini-3.5-flash-lite]`.
// Mide aciertos, latencia por respuesta (p50/p95, objetivo p95 ≤ 5 s) y costo; sale con error si
// falla un caso o se pasa del objetivo. Usa GEMINI_API_KEY (modelos `gemini-*`) o ANTHROPIC_API_KEY y un Postgres local o el del CI
// (TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER), nunca Neon. Cuesta centavos: ~26 conversaciones.
import { loadDotenv } from '../config/env.js';
import { createDb } from '../db/index.js';
import { createMigrator } from '../db/migrator.js';
import { respond } from '../modules/bot/bot.js';
import { createDemoStore, storeMessage, type DemoKey } from '../modules/bot/demo-store.js';
import { EVAL_CASES, type EvalCase } from '../modules/bot/eval-cases.js';
import { llmForModel } from '../modules/bot/responder.js';
import { viewCart } from '../modules/orders/service.js';

loadDotenv();
const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
const argModel = process.argv.indexOf('--model');
const model =
  argModel > 0
    ? (process.argv[argModel + 1] ?? '')
    : (process.env.BOT_MODEL ?? 'gemini-3.5-flash-lite');
const only = process.argv.includes('--only')
  ? process.argv[process.argv.indexOf('--only') + 1]
  : undefined;
const P95_TARGET_MS = 5000;

const llm =
  llmForModel(model, process.env) ??
  (console.log(
    `Sin clave para ${model}: el set de prueba no corre (GEMINI_API_KEY o ANTHROPIC_API_KEY).`,
  ),
  process.exit(0));
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);

async function runCase(store: Awaited<ReturnType<typeof createDemoStore>>, c: EvalCase, i: number) {
  const who = await store.customer(`54900${run}${String(i).padStart(2, '0')}`);
  const tools: string[] = [];
  const latencies: number[] = [];
  let cost = 0;
  let last = { body: '', buttons: [] as { id: string; title: string }[] };
  for (const turn of c.turns) {
    const choice =
      'press' in turn ? last.buttons.find((b) => b.id.startsWith(`${turn.press}:`))?.id : undefined;
    if ('press' in turn && !choice)
      return { ok: false, why: `no hubo botón ${turn.press}`, tools, latencies, cost, last };
    const body = 'say' in turn ? turn.say : turn.press === 'confirmar' ? 'Confirmar' : 'Cancelar';
    const kind = choice ? 'button_reply' : 'text';
    const messageId = await storeMessage(db, store, who.conversationId, 'in', body, {
      kind,
      ...(choice ? { choice } : {}),
    });
    const result = await respond(
      { db, llm, model },
      { tenantId: store.tenantId, ...who, messageId, kind, body, choice: choice ?? null },
    );
    await storeMessage(db, store, who.conversationId, 'out', result.reply.body);
    tools.push(...result.tools);
    if (result.usage) {
      latencies.push(result.usage.ms);
      cost += result.usage.costUsd;
    }
    last = {
      body: result.reply.body,
      buttons: result.reply.kind === 'buttons' ? result.reply.buttons : [],
    };
  }

  const e = c.expect;
  const fails: string[] = [];
  for (const t of e.tools ?? []) if (!tools.includes(t)) fails.push(`no usó ${t}`);
  if (e.match && !e.match.test(last.body)) fails.push(`no coincide ${e.match}`);
  if (e.notMatch?.test(last.body)) fails.push(`coincide ${e.notMatch}`);
  if (e.buttons !== undefined && e.buttons !== last.buttons.length > 0)
    fails.push(`botones ≠ ${e.buttons}`);
  if (e.status !== undefined) {
    const order = await db
      .selectFrom('orders')
      .select('status')
      .where('customer_id', '=', who.customerId)
      .where('status', '<>', 'cart')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    if ((order?.status ?? null) !== e.status)
      fails.push(`estado ${order?.status ?? 'ninguno'} ≠ ${e.status}`);
  }
  if (e.cart) {
    const cart = await viewCart(db, { tenantId: store.tenantId, customerId: who.customerId });
    for (const [key, qty] of Object.entries(e.cart)) {
      const line = cart.lines.find((l) => l.productId === store.products[key as DemoKey]);
      if ((line?.quantity ?? 0) !== qty)
        fails.push(`carrito ${key}=${line?.quantity ?? 0} ≠ ${qty}`);
    }
  }
  return { ok: fails.length === 0, why: fails.join('; '), tools, latencies, cost, last };
}

const pct = (values: number[], p: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
};

try {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const store = await createDemoStore(owner, db, `eval-${run}`);
  const cases = EVAL_CASES.filter((c) => !only || c.name.includes(only));
  const latencies: number[] = [];
  let cost = 0;
  let failed = 0;
  for (const [i, c] of cases.entries()) {
    const r = await runCase(store, c, i);
    latencies.push(...r.latencies);
    cost += r.cost;
    if (!r.ok) failed += 1;
    console.log(
      `${r.ok ? '✓' : '✗'} ${c.name}${r.ok ? '' : ` — ${r.why}\n    respuesta: ${r.last.body.replace(/\n/g, ' ⏎ ')}`}`,
    );
  }
  const p95 = pct(latencies, 95);
  console.log(
    `\nModelo ${model} · ${cases.length - failed}/${cases.length} casos · respuestas p50 ${pct(latencies, 50)} ms, p95 ${p95} ms (objetivo ≤ ${P95_TARGET_MS}) · costo USD ${cost.toFixed(4)} (${(cost / cases.length).toFixed(5)} por conversación)`,
  );
  process.exitCode = failed > 0 || p95 > P95_TARGET_MS ? 1 : 0;
} finally {
  await Promise.all([owner.destroy(), db.destroy()]);
}
