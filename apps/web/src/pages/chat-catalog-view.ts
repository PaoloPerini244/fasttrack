import type { DemoCatalogItem } from '@fasttrack/shared';

// Cálculos del catálogo del chat sin React, para probarlos solos.

/** Por unidad se pide de a 1; por kilo o litro, de a medio. */
export const isWeighed = (unit: string) => unit === 'kg' || unit === 'l';

export const qtyStep = (unit: string) => (isWeighed(unit) ? 0.5 : 1);

/** Lo que se ve en la etiqueta: «Unidad», «Kilo», «Litro». */
export const UNIT_LABELS: Record<string, string> = { unit: 'Unidad', kg: 'Kilo', l: 'Litro' };

/** El nombre con la marca, salvo que el nombre ya la diga. */
export function fullName(item: Pick<DemoCatalogItem, 'name' | 'brand'>): string {
  if (!item.brand || item.name.toLowerCase().includes(item.brand.toLowerCase())) return item.name;
  return `${item.name} ${item.brand}`;
}

/** Cantidad válida para pedir: positiva y con el paso de la unidad; si no, null. */
export function validQty(unit: string, qty: number | null | undefined): number | null {
  if (qty === null || qty === undefined || !Number.isFinite(qty) || qty <= 0) return null;
  const step = qtyStep(unit);
  return Math.abs(qty / step - Math.round(qty / step)) < 1e-9 ? qty : null;
}

/** El mensaje que «Pedir» le escribe al bot: «quiero 2 Yerba Playadito» o «quiero 1,5 kg de Pan». */
export function orderText(item: Pick<DemoCatalogItem, 'name' | 'brand' | 'unit'>, qty: number) {
  const n = qty.toLocaleString('es-AR', { maximumFractionDigits: 2 });
  const name = fullName(item);
  return isWeighed(item.unit) ? `quiero ${n} ${item.unit} de ${name}` : `quiero ${n} ${name}`;
}
