// Caja negra del bot: le manda las conversaciones de `eval-cases.ts` y por cada respuesta mide el
// tiempo total y por paso (historial, cada vuelta de la IA, herramientas y búsqueda en la base) y
// comprueba la calidad (herramientas, texto, botones, carrito y estado del pedido).
//
//   pnpm bot:eval [--target local|remote] [--url https://…] [--model gemini-…] [--only texto]
//                 [--gap ms] [--compare [informe.json]]
//
// local: `respond()` con la IA real (GEMINI_API_KEY) y un Postgres local o el del CI
//        (TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER), nunca Neon.
// remote: HTTP a `/api/v1/demo/chat` de la demo publicada, de punta a punta (Worker, Render, base e
//        IA). Carrito y estado no se comprueban (viven en la base de la demo) y el catálogo es otro.
//        Exige DEMO_CODE: un código de invitación vigente (`pnpm demo:invite`), con mensajes de sobra.
// Deja el informe en `eval-results/` y, con --compare, lo compara con el anterior del mismo destino.
// Sale con error si falla un caso o si el p95 pasa los 5 s.
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEMO_CHAT_PATH, DEMO_CODE_HEADER, type DemoChatResponse } from '@fasttrack/shared';
import { loadDotenv } from '../config/env.js';
import { createDb, type Db } from '../db/index.js';
import { createMigrator } from '../db/migrator.js';
import { respond, type LlmClient } from '../modules/bot/bot.js';
import { createDemoStore, storeMessage, type DemoKey } from '../modules/bot/demo-store.js';
import { EVAL_CASES, remoteCase, type EvalCase } from '../modules/bot/eval-cases.js';
import {
  compareRuns,
  retryDelayMs,
  stepTimes,
  summarize,
  type CaseReport,
  type Dist,
  type RunReport,
  type TurnReport,
} from '../modules/bot/eval-report.js';
import { createGeminiLlm, GeminiError } from '../modules/bot/gemini-llm.js';
import { LLM_DOWN_REPLY } from '../modules/demo-chat/service.js';
import { viewCart } from '../modules/orders/service.js';

loadDotenv();
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const target = arg('target') === 'remote' ? 'remote' : 'local';
if (target === 'remote' && !process.env.DEMO_CODE) {
  throw new Error(
    'Falta DEMO_CODE: la demo publicada pide un código de invitación (pnpm demo:invite)',
  );
}
const url = (arg('url') ?? 'https://fasttrack.paoloperini.dev').replace(/\/$/, '');
const only = arg('only');
const compareArg = process.argv.includes('--compare') ? (arg('compare') ?? '') : undefined;
// En remoto, el tope por IP de la demo es 10 mensajes por minuto y la cuota gratis de Gemini, 15
// pedidos por minuto (hasta 3 por mensaje): 12 s entre mensajes no choca con ninguno.
const gapMs = Number(arg('gap') ?? (target === 'remote' ? 12_000 : 0));
const P95_TARGET_MS = 5000;
const RESULTS_DIR = new URL('../../eval-results/', import.meta.url);

type Reply = { body: string; buttons: { id: string; title: string }[] };
interface Sent {
  reply: Reply;
  turn: Omit<TurnReport, 'input'>;
  tools: string[];
}
interface Target {
  model: string;
  /** Una conversación nueva: devuelve cómo mandarle cada mensaje y cómo leer su carrito y pedido. */
  session(i: number): Promise<{
    send(text: string | null, choice: string | null): Promise<Sent>;
    cart?(): Promise<Map<DemoKey, number>>;
    lastStatus?(): Promise<string | null>;
  }>;
  close(): Promise<void>;
}

// Local: `respond()` con la IA real. La cuota gratis (15 pedidos por minuto) se respeta antes de
// cada llamada y los 429 se reintentan; esa espera se descuenta del tiempo medido.
async function localTarget(): Promise<Target> {
  const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
  const appUrl = process.env.TEST_DATABASE_URL;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    console.log('Sin GEMINI_API_KEY: la caja negra local no corre.');
    process.exit(0);
  }
  if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
    throw new Error(
      'TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local',
    );
  }
  const model = arg('model') ?? process.env.BOT_MODEL ?? 'gemini-3.5-flash-lite';
  const owner = createDb(ownerUrl, 1);
  const db: Db = createDb(appUrl, 4);
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const run = Date.now().toString(36);
  const store = await createDemoStore(owner, db, `eval-${run}`);

  const gemini = createGeminiLlm(apiKey);
  const calls: number[] = [];
  let waits: number[] = [];
  const llm: LlmClient = {
    async create(params) {
      let waited = 0;
      let limited = 0;
      let overloaded = 0;
      for (;;) {
        const recent = calls.filter((t) => t > Date.now() - 60_000);
        if (recent.length >= 15) {
          const ms = (recent[0] ?? 0) + 60_000 - Date.now() + 50;
          await sleep(ms);
          waited += ms;
        }
        calls.push(Date.now());
        try {
          const response = await gemini.create(params);
          waits.push(waited);
          return response;
        } catch (error) {
          if (!(error instanceof GeminiError)) throw error;
          // 503 «high demand»: la saturación es de Google, no del bot; se espera y se reintenta
          // (el cliente ya hizo su reintento inmediato).
          if (error.status === 503 && ++overloaded <= 4) {
            console.log(`  503 de la IA (saturada): espero 20 s`);
            await sleep(20_000);
            waited += 20_000;
            continue;
          }
          if (error.status !== 429) throw error;
          const ms = retryDelayMs(error.message);
          // Sin «retryDelay» no es la cuota por minuto (tope diario o saturación): no se espera
          // para siempre.
          if (++limited > 4)
            throw new Error(`429 repetido de la IA: ${error.message.slice(0, 300)}`, {
              cause: error,
            });
          const quota = /"quotaId":\s*"([^"]+)"/.exec(error.message)?.[1] ?? 'sin cuota';
          console.log(`  429 de la IA (${quota}): espero ${Math.round(ms / 1000)} s`);
          await sleep(ms);
          waited += ms;
        }
      }
    },
  };

  return {
    model,
    async session(i) {
      const who = await store.customer(`54900${run}${String(i).padStart(2, '0')}`);
      return {
        async send(text, choice) {
          const kind = choice ? 'button_reply' : 'text';
          const body = text ?? (choice?.startsWith('confirmar:') ? 'Confirmar' : 'Cancelar');
          const messageId = await storeMessage(db, store, who.conversationId, 'in', body, {
            kind,
            ...(choice ? { choice } : {}),
          });
          waits = [];
          const started = Date.now();
          const result = await respond(
            { db, llm, model },
            { tenantId: store.tenantId, ...who, messageId, kind, body, choice },
          );
          const waited = waits.reduce((a, b) => a + b, 0);
          const ms = Date.now() - started - waited;
          await storeMessage(db, store, who.conversationId, 'out', result.reply.body);
          let call = 0;
          const steps = stepTimes(result.trace).map((s) =>
            s.step.startsWith('llm_') ? { ...s, ms: s.ms - (waits[call++] ?? 0) } : s,
          );
          return {
            reply: {
              body: result.reply.body,
              buttons: result.reply.kind === 'buttons' ? result.reply.buttons : [],
            },
            tools: result.tools,
            turn: {
              ms,
              steps,
              rounds: result.usage?.rounds,
              inputTokens: result.usage?.inputTokens,
              outputTokens: result.usage?.outputTokens,
              costUsd: result.usage?.costUsd,
              ...(waited ? { waitedMs: waited } : {}),
            },
          };
        },
        async cart() {
          const cart = await viewCart(db, { tenantId: store.tenantId, customerId: who.customerId });
          const byKey = new Map<DemoKey, number>();
          for (const [key, id] of Object.entries(store.products)) {
            const line = cart.lines.find((l) => l.productId === id);
            byKey.set(key as DemoKey, line?.quantity ?? 0);
          }
          return byKey;
        },
        async lastStatus() {
          const order = await db
            .selectFrom('orders')
            .select('status')
            .where('customer_id', '=', who.customerId)
            .where('status', '<>', 'cart')
            .orderBy('created_at', 'desc')
            .executeTakeFirst();
          return order?.status ?? null;
        },
      };
    },
    close: () => Promise.all([owner.destroy(), db.destroy()]).then(() => undefined),
  };
}

// Remoto: la demo publicada de punta a punta. Si la IA está sin cuota (la demo contesta que no está
// disponible) o el tope por IP corta, espera un minuto y repite el mensaje; esa espera no se mide.
function remoteTarget(): Target {
  let model = 'remoto';
  return {
    get model() {
      return model;
    },
    session() {
      const sessionId = randomUUID();
      return Promise.resolve({
        async send(text, choice) {
          const body = JSON.stringify({
            sessionId,
            ...(choice ? { choice } : { text }),
            trace: true,
          });
          for (let attempt = 0; ; attempt += 1) {
            const started = Date.now();
            const res = await fetch(`${url}/api${DEMO_CHAT_PATH}`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                [DEMO_CODE_HEADER]: process.env.DEMO_CODE ?? '',
              },
              body,
              signal: AbortSignal.timeout(60_000),
            });
            const ms = Date.now() - started;
            const retryable = res.status === 429 || res.status >= 500;
            const data = res.ok ? ((await res.json()) as DemoChatResponse) : undefined;
            if ((retryable || data?.reply.body === LLM_DOWN_REPLY) && attempt < 2) {
              console.log(`  la demo no respondió (${res.status}): espero 60 s y repito`);
              await sleep(60_000);
              continue;
            }
            if (!data) throw new Error(`La demo respondió ${res.status}: ${await res.text()}`);
            if (data.usage) model = data.usage.model;
            const steps = stepTimes(data.trace ?? []);
            const serverMs = data.usage?.ms ?? data.trace?.at(-1)?.ms;
            return {
              reply: { body: data.reply.body, buttons: data.reply.buttons ?? [] },
              tools: steps.filter((s) => s.step.startsWith('tool:')).map((s) => s.step.slice(5)),
              turn: {
                ms,
                ...(serverMs !== undefined ? { serverMs } : {}),
                steps,
                rounds: data.usage?.rounds,
                inputTokens: data.usage?.inputTokens,
                outputTokens: data.usage?.outputTokens,
                costUsd: data.usage?.costUsd,
              },
            };
          }
        },
      });
    },
    close: () => Promise.resolve(),
  };
}

async function runCase(t: Target, c: EvalCase, i: number, first: boolean): Promise<CaseReport> {
  const session = await t.session(i);
  const tools: string[] = [];
  const turns: TurnReport[] = [];
  let last: Reply = { body: '', buttons: [] };
  const report = (fails: string[], skipped: string[] = []): CaseReport => ({
    name: c.name,
    ok: fails.length === 0,
    fails,
    skipped,
    tools,
    turns,
    lastReply: last.body,
  });

  for (const [n, turn] of c.turns.entries()) {
    if (gapMs && !(first && n === 0)) await sleep(gapMs);
    const choice =
      'press' in turn ? last.buttons.find((b) => b.id.startsWith(`${turn.press}:`))?.id : undefined;
    if ('press' in turn && !choice) return report([`no hubo botón ${turn.press}`]);
    const sent = await session.send('say' in turn ? turn.say : null, choice ?? null);
    turns.push({ input: 'say' in turn ? turn.say : `[${turn.press}]`, ...sent.turn });
    tools.push(...sent.tools);
    last = sent.reply;
  }

  const e = c.expect;
  const fails: string[] = [];
  const skipped: string[] = [];
  const traced = turns.some((tr) => tr.steps.length > 0);
  if (traced)
    // «a|b»: alcanza con cualquiera de las dos (p. ej. la dirección se guarda con las dos).
    for (const name of e.tools ?? [])
      if (!name.split('|').some((n) => tools.includes(n))) fails.push(`no usó ${name}`);
  if (!traced && e.tools) skipped.push('herramientas (sin traza)');
  if (e.match && !e.match.test(last.body)) fails.push(`no coincide ${e.match}`);
  if (e.notMatch?.test(last.body)) fails.push(`coincide ${e.notMatch}`);
  if (e.buttons !== undefined && e.buttons !== last.buttons.length > 0)
    fails.push(`botones ≠ ${e.buttons}`);
  if (e.status !== undefined) {
    if (session.lastStatus) {
      const status = await session.lastStatus();
      if (status !== e.status) fails.push(`estado ${status ?? 'ninguno'} ≠ ${e.status}`);
    } else skipped.push('estado');
  }
  if (e.cart) {
    if (session.cart) {
      const cart = await session.cart();
      for (const [key, qty] of Object.entries(e.cart)) {
        const got = cart.get(key as DemoKey) ?? 0;
        if (got !== qty) fails.push(`carrito ${key}=${got} ≠ ${qty}`);
      }
    } else skipped.push('carrito');
  }
  return report(fails, skipped);
}

const fmt = (d: Dist | undefined) => (d ? `p50 ${d.p50} · p95 ${d.p95} · máx ${d.max} ms` : '—');

function commit(): string {
  try {
    const sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim() !== '';
    return dirty ? `${sha}-cambios` : sha;
  } catch {
    return process.env.GITHUB_SHA?.slice(0, 7) ?? 'sin-git';
  }
}

function previousReport(file: string): RunReport | undefined {
  if (compareArg) return JSON.parse(readFileSync(compareArg, 'utf8')) as RunReport;
  const names = readdirSync(RESULTS_DIR)
    .filter((n) => n.endsWith(`-${target}.json`) && n !== file)
    .sort();
  const name = names.at(-1);
  return name
    ? (JSON.parse(readFileSync(new URL(name, RESULTS_DIR), 'utf8')) as RunReport)
    : undefined;
}

const t = target === 'remote' ? remoteTarget() : await localTarget();
try {
  const cases = EVAL_CASES.filter((c) => !only || c.name.includes(only)).map((c) =>
    target === 'remote' ? remoteCase(c) : c,
  );
  const reports: CaseReport[] = [];
  console.log(
    `Caja negra · ${target}${target === 'remote' ? ` (${url})` : ''} · ${cases.length} casos`,
  );
  for (const [i, c] of cases.entries()) {
    const r = await runCase(t, c, i, i === 0);
    reports.push(r);
    const worst = Math.max(0, ...r.turns.map((tr) => tr.ms));
    console.log(
      `${r.ok ? '✓' : '✗'} ${c.name} · ${worst} ms${r.skipped.length ? ` · sin comprobar: ${r.skipped.join(', ')}` : ''}${r.ok ? '' : ` — ${r.fails.join('; ')}\n    respuesta: ${r.lastReply.replace(/\n/g, ' ⏎ ')}`}`,
    );
  }

  const summary = summarize(reports);
  const date = new Date().toISOString();
  const run: RunReport = {
    date,
    commit: commit(),
    model: t.model,
    target,
    ...(target === 'remote' ? { url } : {}),
    summary,
    cases: reports,
  };
  mkdirSync(RESULTS_DIR, { recursive: true });
  const file = `${date.replace(/[:.]/g, '-')}-${target}.json`;
  writeFileSync(new URL(file, RESULTS_DIR), `${JSON.stringify(run, null, 2)}\n`);

  const s = summary;
  console.log(
    [
      '',
      `Modelo ${t.model} · ${s.passed}/${s.cases} casos · commit ${run.commit}`,
      `Respuestas (${s.responses.n}): ${fmt(s.responses)} (objetivo p95 ≤ ${P95_TARGET_MS})`,
      ...(s.server ? [`  dentro del bot: ${fmt(s.server)}`] : []),
      `  historial: ${fmt(s.history)}`,
      `  vuelta de la IA: ${fmt(s.llmRound)} · vueltas por respuesta ${s.rounds ? `${s.rounds.avg.toFixed(2)} (máx ${s.rounds.max})` : '—'}`,
      `  herramientas y base por respuesta: ${fmt(s.tools)}`,
      `  búsqueda de productos: ${fmt(s.search)}`,
      `Tokens ${s.tokens ? `${s.tokens.input} entrada · ${s.tokens.output} salida` : '—'} · costo USD ${s.costUsd?.toFixed(4) ?? '—'}`,
      'Pasos más lentos:',
      ...s.slowest.map((x) => `  ${x.ms} ms ${x.step} — ${x.case} («${x.input}»)`),
      `Informe: eval-results/${file}`,
    ].join('\n'),
  );
  if (compareArg !== undefined) {
    const prev = previousReport(file);
    console.log(prev ? compareRuns(prev, run).join('\n') : 'Sin corrida anterior para comparar.');
  }
  process.exitCode = s.passed < s.cases || s.responses.p95 > P95_TARGET_MS ? 1 : 0;
} finally {
  await t.close();
}
