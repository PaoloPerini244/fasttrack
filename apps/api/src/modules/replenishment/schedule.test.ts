import { describe, expect, it } from 'vitest';
import { isDue, lastSlot, nextSlot, type ReplenishmentSchedule } from './schedule.js';

const TZ = 'America/Argentina/Buenos_Aires';
// ART = UTC−3: las 9 locales son las 12 UTC.
const at = (iso: string) => new Date(`${iso}-03:00`);
const base: ReplenishmentSchedule = {
  enabled: true,
  frequency: 'weekly',
  weekday: 1,
  monthday: 1,
  hour: 9,
};

describe('reposición: ¿toca enviar?', () => {
  it('diario: sale a la hora elegida y no se repite en el mismo día', () => {
    const s = { ...base, frequency: 'daily' as const };
    expect(isDue(s, at('2026-12-17T08:59:00'), at('2026-12-16T09:00:30'), TZ)).toBe(false);
    expect(isDue(s, at('2026-12-17T09:00:10'), at('2026-12-16T09:00:30'), TZ)).toBe(true);
    expect(isDue(s, at('2026-12-17T15:00:00'), at('2026-12-17T09:00:10'), TZ)).toBe(false);
  });

  it('semanal: lo de la semana se acumula y sale el día elegido', () => {
    // 2026-12-21 es lunes.
    const lastRun = at('2026-12-14T09:00:05');
    expect(isDue(base, at('2026-12-18T20:00:00'), lastRun, TZ)).toBe(false);
    expect(isDue(base, at('2026-12-21T08:00:00'), lastRun, TZ)).toBe(false);
    expect(isDue(base, at('2026-12-21T09:00:00'), lastRun, TZ)).toBe(true);
    expect(lastSlot(base, at('2026-12-23T10:00:00'), TZ)).toEqual(at('2026-12-21T09:00:00'));
    expect(nextSlot(base, at('2026-12-23T10:00:00'), TZ)).toEqual(at('2026-12-28T09:00:00'));
  });

  it('mensual: el 31 en un mes corto sale el último día', () => {
    const s = { ...base, frequency: 'monthly' as const, monthday: 31, hour: 21 };
    expect(lastSlot(s, at('2027-02-28T21:30:00'), TZ)).toEqual(at('2027-02-28T21:00:00'));
    expect(lastSlot(s, at('2027-02-28T20:00:00'), TZ)).toEqual(at('2027-01-31T21:00:00'));
    expect(nextSlot(s, at('2027-03-01T10:00:00'), TZ)).toEqual(at('2027-03-31T21:00:00'));
    expect(isDue(s, at('2027-03-01T10:00:00'), at('2027-02-28T21:00:02'), TZ)).toBe(false);
  });

  it('mensual: en enero mira diciembre del año anterior', () => {
    const s = { ...base, frequency: 'monthly' as const, monthday: 15 };
    expect(lastSlot(s, at('2027-01-10T12:00:00'), TZ)).toEqual(at('2026-12-15T09:00:00'));
  });

  it('con Render dormido, lo vencido sale una sola vez al despertar', () => {
    const lastRun = at('2026-12-07T09:00:00');
    // Se saltearon el 14 y el 21: sale al despertar y después no se repite.
    expect(isDue(base, at('2026-12-22T13:00:00'), lastRun, TZ)).toBe(true);
    expect(isDue(base, at('2026-12-22T14:00:00'), at('2026-12-22T13:00:01'), TZ)).toBe(false);
  });

  it('apagada no sale nunca; sin corrida previa, sale', () => {
    expect(isDue({ ...base, enabled: false }, at('2026-12-21T10:00:00'), null, TZ)).toBe(false);
    expect(isDue(base, at('2026-12-21T10:00:00'), null, TZ)).toBe(true);
  });
});
