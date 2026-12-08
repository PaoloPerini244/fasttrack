import { z } from 'zod';

// Reservas con retiro o envío (Hito 11): días válidos y vencimiento en la zona horaria del
// negocio, y los contratos de la página Reservados. Las fechas de día van como 'YYYY-MM-DD'.

export const FULFILLMENTS = ['pickup', 'delivery'] as const;
export type FulfillmentMode = (typeof FULFILLMENTS)[number];
export const FULFILLMENT_LABELS: Record<FulfillmentMode, string> = {
  pickup: 'Retiro en el local',
  delivery: 'Envío',
};

/** Horario de un día ('HH:MM'); `null` = cerrado. Índice 0 = domingo. */
export type DayHours = { opensAt: string; closesAt: string } | null;
export type WeekHours = readonly DayHours[];

/** Sin horario cargado: lunes a sábado de 9 a 21, domingo cerrado. */
export const DEFAULT_WEEK_HOURS: WeekHours = [
  null,
  ...Array.from({ length: 6 }, () => ({ opensAt: '09:00', closesAt: '21:00' })),
];

const WEEKDAYS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

function zonedParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** El día local del negocio en ese instante. */
export function localDate(at: Date, timeZone: string): string {
  const p = zonedParts(at, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/** Diferencia (ms) entre la hora local de la zona y UTC en ese instante. */
function offsetMs(at: Date, timeZone: string): number {
  const p = zonedParts(at, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** El instante en que es `date` a las `time` ('HH:MM') en la zona del negocio. */
export function zonedTime(date: string, time: string, timeZone: string): Date {
  const [h, m] = time.split(':').map(Number);
  const guess = Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
    h,
    m,
  );
  const first = guess - offsetMs(new Date(guess), timeZone);
  // Si el cambio de hora cae justo entre medio, el segundo cálculo corrige.
  return new Date(guess - offsetMs(new Date(first), timeZone));
}

export interface ReservationRules {
  timeZone: string;
  maxDays: number;
  graceMinutes: number;
  hours: WeekHours;
}

export interface ReservationDay {
  date: string;
  /** «hoy jueves 10/12», «mañana viernes 11/12», «sábado 12/12». */
  label: string;
  opensAt: string;
  closesAt: string;
}

/** Vencimiento de una reserva de retiro: cierre del día elegido más el margen. */
export function pickupDeadline(date: string, rules: ReservationRules): Date | null {
  const hours = rules.hours[weekdayOf(date)];
  if (!hours) return null;
  const close = zonedTime(date, hours.closesAt, rules.timeZone);
  return new Date(close.getTime() + rules.graceMinutes * 60_000);
}

/** Días en que se puede retirar o recibir: de hoy a hoy + `maxDays`, con el local abierto. */
export function reservationDays(now: Date, rules: ReservationRules): ReservationDay[] {
  const today = localDate(now, rules.timeZone);
  const days: ReservationDay[] = [];
  for (let i = 0; i <= rules.maxDays; i++) {
    const date = addDays(today, i);
    const hours = rules.hours[weekdayOf(date)];
    if (!hours) continue;
    // Hoy vale solo si el local todavía no cerró.
    if (i === 0 && zonedTime(date, hours.closesAt, rules.timeZone) <= now) continue;
    const dm = `${date.slice(8, 10)}/${date.slice(5, 7)}`;
    const name = WEEKDAYS[weekdayOf(date)];
    const prefix = i === 0 ? 'hoy ' : i === 1 ? 'mañana ' : '';
    days.push({ date, label: `${prefix}${name} ${dm}`, ...hours });
  }
  return days;
}

// ── Contratos de la página Reservados ──────────────────────────────────────────

export const RESERVATION_VIEWS = ['pickup', 'delivery', 'expired'] as const;
export type ReservationView = (typeof RESERVATION_VIEWS)[number];

const dateString = z.iso.date();

export const reservationListQuerySchema = z.object({
  view: z.enum(RESERVATION_VIEWS).default('pickup'),
  date: dateString.optional(),
});

export const reservationSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  status: z.string(),
  fulfillment: z.enum(FULFILLMENTS),
  scheduledFor: z.string().nullable(),
  reservedUntil: z.coerce.date().nullable(),
  total: z.number(),
  customerName: z.string().nullable(),
  customerPhone: z.string().nullable(),
  zone: z.string().nullable(),
  confirmedAt: z.coerce.date().nullable(),
  closedAt: z.coerce.date().nullable(),
  lines: z.array(
    z.object({
      productId: z.uuid(),
      product: z.string(),
      quantity: z.number(),
      deliveredQuantity: z.number().nullable(),
      unitPrice: z.number().nullable(),
    }),
  ),
});
export type Reservation = z.infer<typeof reservationSchema>;

export const reservationsSummarySchema = z.object({
  pickup: z.number().int(),
  delivery: z.number().int(),
  expiredToday: z.number().int(),
  /** La última confirmación: el panel avisa cuando cambia. */
  lastConfirmedAt: z.coerce.date().nullable(),
});
export type ReservationsSummary = z.infer<typeof reservationsSummarySchema>;

export const reservationDaySchema = z.object({
  date: z.string(),
  label: z.string(),
  opensAt: z.string(),
  closesAt: z.string(),
});

/** Retirado: sin `lines`, todo; con `lines`, lo que se llevó de cada producto (el resto se libera). */
export const pickupBodySchema = z.object({
  lines: z
    .array(z.object({ productId: z.uuid(), quantity: z.number().min(0).max(1000) }))
    .min(1)
    .max(100)
    .optional(),
});
export type PickupBody = z.infer<typeof pickupBodySchema>;

/** Extender o reactivar: el nuevo día (tiene que ser un día válido). */
export const scheduleBodySchema = z.object({ scheduledFor: dateString });
export type ScheduleBody = z.infer<typeof scheduleBodySchema>;
