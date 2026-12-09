import { describe, expect, it } from 'vitest';
import {
  compareRuns,
  pct,
  retryDelayMs,
  stepTimes,
  summarize,
  type CaseReport,
  type RunReport,
} from './eval-report.js';

const turn = (ms: number, trace: [string, number][]) => ({
  input: 'hola',
  ms,
  steps: stepTimes(trace.map(([step, at]) => ({ step, ms: at }))),
  rounds: trace.filter(([s]) => s.startsWith('llm_')).length,
  costUsd: 0.001,
});

const cases: CaseReport[] = [
  {
    name: 'busca',
    ok: true,
    fails: [],
    skipped: [],
    tools: ['buscar_productos'],
    lastReply: 'hay',
    turns: [
      turn(1500, [
        ['bot_history', 20],
        ['llm_1', 820],
        ['tool:buscar_productos', 860],
        ['tools_1', 860],
        ['llm_2', 1480],
      ]),
    ],
  },
  {
    name: 'saludo',
    ok: false,
    fails: ['no coincide'],
    skipped: [],
    tools: [],
    lastReply: 'chau',
    turns: [
      turn(700, [
        ['bot_history', 10],
        ['llm_1', 690],
      ]),
    ],
  },
];

describe('caja negra del bot', () => {
  it('pasa de ms acumulados a la duración de cada paso', () => {
    expect(
      stepTimes([
        { step: 'a', ms: 10 },
        { step: 'b', ms: 25 },
      ]),
    ).toEqual([
      { step: 'a', ms: 10 },
      { step: 'b', ms: 15 },
    ]);
  });

  it('percentiles por rango más cercano', () => {
    expect(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(pct([1, 2, 3, 4], 50)).toBe(2);
    expect(pct([], 95)).toBe(0);
  });

  it('resume aciertos, tiempos por paso, búsqueda y los pasos más lentos', () => {
    const s = summarize(cases);
    expect(s.passed).toBe(1);
    expect(s.responses).toEqual({ n: 2, p50: 700, p95: 1500, max: 1500 });
    expect(s.search).toEqual({ n: 1, p50: 40, p95: 40, max: 40 });
    expect(s.tools?.max).toBe(40);
    expect(s.llmRound?.max).toBe(800);
    expect(s.rounds).toEqual({ avg: 1.5, max: 2 });
    expect(s.slowest[0]).toMatchObject({ case: 'busca', step: 'llm_1', ms: 800 });
    expect(s.costUsd).toBeCloseTo(0.002);
  });

  it('compara con la corrida anterior y marca los casos que cambiaron', () => {
    const run = (cs: CaseReport[]): RunReport => ({
      date: 'd',
      commit: 'c',
      model: 'm',
      target: 'local',
      summary: summarize(cs),
      cases: cs,
    });
    const flipped = cases.map((c) => ({ ...c, ok: !c.ok }));
    const lines = compareRuns(run(cases), run(flipped)).join('\n');
    expect(lines).toMatch(/✗ empeoró: busca/);
    expect(lines).toMatch(/✓ mejoró: saludo/);
  });

  it('lee la espera del 429 o usa 30 s', () => {
    expect(retryDelayMs('Please retry in 12.3s.')).toBe(12_300);
    expect(retryDelayMs('Quota exceeded')).toBe(30_000);
  });
});
