import type { ReplenishmentFrequency } from '@fasttrack/shared';

export interface ReplenishmentSchedule {
  enabled: boolean;
  frequency: ReplenishmentFrequency;
  /** 1 = lunes … 7 = domingo. */
  weekday: number;
  /** 1 a 31; en un mes más corto, el último día. */
  monthday: number;
  /** Hora local (8 a 21). */
  hour: number;
}

const DAY = 86_400_000;

/** Diferencia entre la hora local de `tz` y UTC en ese instante, en ms. */
function offsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const local = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return local - Math.floor(at.getTime() / 1000) * 1000;
}

const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/**
 * Último momento de envío que ya llegó (≤ `now`). Se calcula en «hora de pared» de `tz` (un Date
 * cuyos campos UTC son los locales) y se vuelve al instante real con el desfasaje de `now`: la
 * zona del negocio (Argentina) no tiene horario de verano.
 */
export function lastSlot(s: ReplenishmentSchedule, now: Date, tz: string): Date {
  const offset = offsetMs(now, tz);
  const local = new Date(now.getTime() + offset);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth();
  const d = local.getUTCDate();
  let slot: number;
  if (s.frequency === 'daily') {
    slot = Date.UTC(y, m, d, s.hour);
    if (slot > local.getTime()) slot -= DAY;
  } else if (s.frequency === 'weekly') {
    const isoToday = local.getUTCDay() || 7;
    slot = Date.UTC(y, m, d - ((isoToday - s.weekday + 7) % 7), s.hour);
    if (slot > local.getTime()) slot -= 7 * DAY;
  } else {
    slot = Date.UTC(y, m, Math.min(s.monthday, daysIn(y, m)), s.hour);
    if (slot > local.getTime()) {
      const py = m === 0 ? y - 1 : y;
      const pm = m === 0 ? 11 : m - 1;
      slot = Date.UTC(py, pm, Math.min(s.monthday, daysIn(py, pm)), s.hour);
    }
  }
  return new Date(slot - offset);
}

/** Próximo momento de envío estrictamente después de `now`. */
export function nextSlot(s: ReplenishmentSchedule, now: Date, tz: string): Date {
  const last = lastSlot(s, now, tz);
  if (s.frequency === 'daily') return new Date(last.getTime() + DAY);
  if (s.frequency === 'weekly') return new Date(last.getTime() + 7 * DAY);
  // Mensual: el del mes siguiente (40 días después del último cae siempre en ese mes o el próximo).
  const probe = new Date(last.getTime() + 40 * DAY);
  const candidate = lastSlot(s, probe, tz);
  return candidate.getTime() > last.getTime() ? candidate : nextSlot(s, probe, tz);
}

/**
 * ¿Toca enviar? Sí si hubo un momento de envío después de la última corrida. Si Render estuvo
 * dormido y se saltearon varios, sale uno solo con todo lo acumulado.
 */
export function isDue(s: ReplenishmentSchedule, now: Date, lastRunAt: Date | null, tz: string) {
  if (!s.enabled) return false;
  if (!lastRunAt) return true;
  return lastSlot(s, now, tz).getTime() > lastRunAt.getTime();
}
