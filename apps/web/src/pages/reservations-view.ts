import type { Reservation, ReservationsSummary } from '@fasttrack/shared';

// Cálculos de la página Reservados sin React, para probarlos solos.

/** «vence en 2 h 15 min», «vence en 40 min», «vence en 1 día 3 h» o «vencida». */
export function expiresIn(until: Date | null, now: Date): string | null {
  if (!until) return null;
  const minutes = Math.ceil((until.getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return 'vencida';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0)
    return `vence en ${days} ${days === 1 ? 'día' : 'días'}${hours ? ` ${hours} h` : ''}`;
  if (hours > 0) return `vence en ${hours} h${mins ? ` ${mins} min` : ''}`;
  return `vence en ${mins} min`;
}

/** Menos de una hora para vencer: se marca en otro color. */
export const isUrgent = (until: Date | null, now: Date) =>
  until !== null && until.getTime() - now.getTime() < 3_600_000;

/** Las reservas que tienen ese producto (desde «Reservado» en Stock); sin producto, todas. */
export function withProduct(list: Reservation[], productId: string | null): Reservation[] {
  if (!productId) return list;
  return list.filter((r) => r.lines.some((l) => l.productId === productId));
}

export const productName = (list: Reservation[], productId: string) =>
  list.flatMap((r) => r.lines).find((l) => l.productId === productId)?.product ?? null;

/** Reservas abiertas: lo que muestra la insignia del menú. */
export const openCount = (s: ReservationsSummary | undefined) => (s ? s.pickup + s.delivery : 0);

/**
 * Llegó una reserva nueva si cambió la última confirmación desde la consulta anterior. La primera
 * consulta (`previous` undefined) no avisa: es lo que ya estaba al abrir el panel.
 */
export function isNewReservation(previous: Date | null | undefined, current: Date | null): boolean {
  if (previous === undefined || current === null) return false;
  return previous === null || current.getTime() > previous.getTime();
}

/** Retirado parcial: solo lo que cambió respecto de lo reservado; `null` si se lleva todo. */
export function partialLines(
  reservation: Reservation,
  taken: Record<string, number>,
): { productId: string; quantity: number }[] | null {
  const lines = reservation.lines.map((l) => ({
    productId: l.productId,
    quantity: Math.min(taken[l.productId] ?? l.quantity, l.quantity),
  }));
  const all = lines.every((l, i) => l.quantity === reservation.lines[i]?.quantity);
  return all ? null : lines;
}
