// Cuentas de la caja negra del bot (`pnpm bot:eval`): tiempos por paso a partir de la traza,
// percentiles, resumen de la corrida y comparación con la anterior. Sin base ni red.

export interface TraceLike {
  step: string;
  /** ms acumulados desde que empezó la respuesta. */
  ms: number;
  detail?: string | undefined;
}

/** Un paso con su duración propia (no acumulada). */
export interface StepTime {
  step: string;
  ms: number;
}

export interface TurnReport {
  /** Lo que se mandó (texto o botón). */
  input: string;
  /** Tiempo total de la respuesta: en local, el de `respond()`; en remoto, el de punta a punta. */
  ms: number;
  /** Tiempo dentro del bot según la traza (en remoto, sin la red ni el Worker). */
  serverMs?: number;
  steps: StepTime[];
  rounds?: number | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  costUsd?: number | undefined;
  /** Espera por la cuota de la IA que se descontó del total (429 con reintento). */
  waitedMs?: number;
}

export interface CaseReport {
  name: string;
  ok: boolean;
  fails: string[];
  /** Controles que no se pudieron hacer (en remoto: carrito y estado, que viven en la base). */
  skipped: string[];
  tools: string[];
  turns: TurnReport[];
  lastReply: string;
}

export interface Dist {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

export interface RunSummary {
  cases: number;
  passed: number;
  responses: Dist;
  server?: Dist | undefined;
  history?: Dist | undefined;
  llmRound?: Dist | undefined;
  /** Herramientas y base por respuesta (suma de las herramientas de esa respuesta). */
  tools?: Dist | undefined;
  search?: Dist | undefined;
  rounds?: { avg: number; max: number } | undefined;
  tokens?: { input: number; output: number } | undefined;
  costUsd?: number | undefined;
  slowest: { case: string; input: string; step: string; ms: number }[];
}

export interface RunReport {
  date: string;
  commit: string;
  model: string;
  target: 'local' | 'remote';
  url?: string;
  summary: RunSummary;
  cases: CaseReport[];
}

export const pct = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] ?? 0;
};

export const dist = (values: number[]): Dist => ({
  n: values.length,
  p50: pct(values, 50),
  p95: pct(values, 95),
  max: values.length ? Math.max(...values) : 0,
});

/** De ms acumulados a la duración de cada paso. */
export function stepTimes(trace: TraceLike[]): StepTime[] {
  let prev = 0;
  return trace.map((t) => {
    const ms = t.ms - prev;
    prev = t.ms;
    return { step: t.step, ms };
  });
}

const sum = (steps: StepTime[], test: (step: string) => boolean) =>
  steps.filter((s) => test(s.step)).reduce((acc, s) => acc + s.ms, 0);

export function summarize(cases: CaseReport[]): RunSummary {
  const turns = cases.flatMap((c) => c.turns.map((t) => ({ c, t })));
  const traced = turns.filter(({ t }) => t.steps.length > 0);
  const withLlm = traced.filter(({ t }) => t.steps.some((s) => s.step.startsWith('llm_')));
  const optionalDist = (values: number[]) => (values.length ? dist(values) : undefined);
  const rounds = turns.map(({ t }) => t.rounds).filter((r): r is number => r !== undefined);
  const has = (k: 'inputTokens' | 'outputTokens' | 'costUsd') =>
    turns.some(({ t }) => t[k] !== undefined);
  const total = (k: 'inputTokens' | 'outputTokens' | 'costUsd') =>
    turns.reduce((acc, { t }) => acc + (t[k] ?? 0), 0);

  return {
    cases: cases.length,
    passed: cases.filter((c) => c.ok).length,
    responses: dist(turns.map(({ t }) => t.ms)),
    server: optionalDist(
      turns.map(({ t }) => t.serverMs).filter((ms): ms is number => ms !== undefined),
    ),
    history: optionalDist(
      traced.flatMap(({ t }) => t.steps.filter((s) => s.step === 'bot_history').map((s) => s.ms)),
    ),
    llmRound: optionalDist(
      traced.flatMap(({ t }) => t.steps.filter((s) => s.step.startsWith('llm_')).map((s) => s.ms)),
    ),
    tools: optionalDist(withLlm.map(({ t }) => sum(t.steps, (s) => s.startsWith('tool:')))),
    search: optionalDist(
      traced.flatMap(({ t }) =>
        t.steps.filter((s) => s.step === 'tool:buscar_productos').map((s) => s.ms),
      ),
    ),
    rounds: rounds.length
      ? { avg: rounds.reduce((a, b) => a + b, 0) / rounds.length, max: Math.max(...rounds) }
      : undefined,
    tokens: has('inputTokens')
      ? { input: total('inputTokens'), output: total('outputTokens') }
      : undefined,
    costUsd: has('costUsd') ? total('costUsd') : undefined,
    slowest: traced
      .flatMap(({ c, t }) => t.steps.map((s) => ({ case: c.name, input: t.input, ...s })))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 5),
  };
}

/** Líneas de la comparación con una corrida anterior: aciertos, tiempos y casos que cambiaron. */
export function compareRuns(prev: RunReport, next: RunReport): string[] {
  const delta = (a: number, b: number) => `${b} ms (${b - a >= 0 ? '+' : ''}${b - a})`;
  const lines = [
    `Comparado con ${prev.date} (${prev.commit}, ${prev.model}):`,
    `  aciertos ${prev.summary.passed}/${prev.summary.cases} → ${next.summary.passed}/${next.summary.cases}`,
  ];
  for (const k of ['p50', 'p95', 'max'] as const) {
    lines.push(
      `  respuestas ${k} ${prev.summary.responses[k]} → ${delta(prev.summary.responses[k], next.summary.responses[k])}`,
    );
  }
  const before = new Map(prev.cases.map((c) => [c.name, c.ok]));
  for (const c of next.cases) {
    const was = before.get(c.name);
    if (was === true && !c.ok) lines.push(`  ✗ empeoró: ${c.name} — ${c.fails.join('; ')}`);
    if (was === false && c.ok) lines.push(`  ✓ mejoró: ${c.name}`);
  }
  return lines;
}

/** Espera que pide la IA en un 429 («Please retry in 12.3s»); si no la dice, 30 s. */
export function retryDelayMs(message: string): number {
  const m = /retry in ([\d.]+)\s*s/i.exec(message) ?? /"retryDelay":\s*"([\d.]+)s"/.exec(message);
  return m ? Math.ceil(Number(m[1]) * 1000) : 30_000;
}
