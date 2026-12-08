import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WEEK_HOURS,
  localDate,
  pickupDeadline,
  reservationDays,
  zonedTime,
  type ReservationRules,
} from './reservations.ts';

const AR = 'America/Argentina/Buenos_Aires';
const rules: ReservationRules = {
  timeZone: AR,
  maxDays: 3,
  graceMinutes: 30,
  hours: DEFAULT_WEEK_HOURS,
};

describe('zona horaria del negocio', () => {
  it('el día local no es el de UTC cerca de medianoche', () => {
    // 2026-12-10 01:30 UTC = 2026-12-09 22:30 en Buenos Aires (UTC−3).
    expect(localDate(new Date('2026-12-10T01:30:00Z'), AR)).toBe('2026-12-09');
  });

  it('convierte una hora local a UTC', () => {
    expect(zonedTime('2026-12-10', '21:00', AR).toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it('respeta el horario de verano donde lo hay', () => {
    const tz = 'America/New_York';
    expect(zonedTime('2026-01-15', '12:00', tz).toISOString()).toBe('2026-01-15T17:00:00.000Z');
    expect(zonedTime('2026-07-15', '12:00', tz).toISOString()).toBe('2026-07-15T16:00:00.000Z');
  });
});

describe('vencimiento del retiro', () => {
  it('es el cierre del día elegido más el margen', () => {
    // Jueves 10/12: cierra 21:00 ART → 00:00 UTC del 11, más 30 minutos.
    expect(pickupDeadline('2026-12-10', rules)?.toISOString()).toBe('2026-12-11T00:30:00.000Z');
  });

  it('un día cerrado no tiene vencimiento', () => {
    expect(pickupDeadline('2026-12-13', rules)).toBeNull(); // domingo
  });
});

describe('días válidos para reservar', () => {
  it('de hoy a hoy + 3, sin los días cerrados, con etiqueta', () => {
    // Jueves 10/12 a las 10:00 ART.
    const days = reservationDays(new Date('2026-12-10T13:00:00Z'), rules);
    expect(days.map((d) => d.date)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12']);
    expect(days[0]?.label).toBe('hoy jueves 10/12');
    expect(days[1]?.label).toBe('mañana viernes 11/12');
    expect(days[2]?.label).toBe('sábado 12/12');
  });

  it('hoy no vale si el local ya cerró', () => {
    // Jueves 10/12 a las 21:15 ART (00:15 UTC del 11).
    const days = reservationDays(new Date('2026-12-11T00:15:00Z'), rules);
    expect(days[0]?.date).toBe('2026-12-11');
    expect(days[0]?.label).toBe('mañana viernes 11/12');
  });

  it('sigue el horario cargado y el plazo del negocio', () => {
    const hours = Array.from({ length: 7 }, (_, d) =>
      d === 1 ? { opensAt: '08:00', closesAt: '12:00' } : null,
    );
    const days = reservationDays(new Date('2026-12-10T13:00:00Z'), {
      ...rules,
      maxDays: 7,
      hours,
    });
    expect(days.map((d) => d.date)).toEqual(['2026-12-14']); // solo el lunes
  });
});
