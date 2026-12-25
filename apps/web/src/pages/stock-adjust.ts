import { fromMilli, toMilli } from '@fasttrack/shared';

/**
 * Diferencia que registra «Ajustar stock»: lo que hay contado menos el físico del sistema, en
 * milésimas exactas. `null` si no cambia nada (un ajuste de 0 no se registra).
 */
export function adjustmentDelta(onHand: string, counted: number): number | null {
  const milli = toMilli(counted) - toMilli(onHand);
  return milli === 0 ? null : Number(fromMilli(milli));
}

/** Texto de la diferencia con signo: «+3», «−1,5». */
export function formatDelta(delta: number): string {
  const abs = Math.abs(delta).toLocaleString('es-AR', { maximumFractionDigits: 3 });
  return `${delta > 0 ? '+' : '−'}${abs}`;
}
