import { gs1CheckDigit } from './catalog.ts';

// Lectura de códigos al escanear (📦 Reglas de negocio de stock › 4. Códigos de barras y escaneo).
// El lector USB escribe como un teclado; la cámara devuelve el texto del código. En los dos casos
// puede llegar un GS1-128 / DataMatrix con identificadores de aplicación: (01) GTIN, (10) lote y
// (17) vencimiento.

/** Separador de campos variables de GS1 (FNC1 en el código impreso). */
export const GS = '\u001d';

export interface Gs1Data {
  /** GTIN-14 tal como viene en el (01). */
  gtin: string;
  lotCode?: string;
  /** YYYY-MM-DD. */
  expiresOn?: string;
  serial?: string;
}

/** Largo fijo de los identificadores que se usan; los que no están acá son variables (hasta GS). */
const FIXED: Record<string, number> = {
  '00': 18,
  '01': 14,
  '02': 14,
  '11': 6,
  '13': 6,
  '15': 6,
  '16': 6,
  '17': 6,
};
const VARIABLE = new Set(['10', '21', '22', '30', '37']);

/** Fecha GS1 AAMMDD → YYYY-MM-DD; el día 00 es el último del mes. */
export function gs1Date(value: string): string | null {
  if (!/^\d{6}$/.test(value)) return null;
  const year = 2000 + Number(value.slice(0, 2));
  const month = Number(value.slice(2, 4));
  let day = Number(value.slice(4, 6));
  if (month < 1 || month > 12) return null;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day === 0) day = lastDay;
  if (day > lastDay) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function validGtin(gtin: string): boolean {
  return /^\d{14}$/.test(gtin) && gs1CheckDigit(gtin.slice(0, 13)) === Number(gtin[13]);
}

/** Pares (identificador, valor) de la forma legible: `(01)0779…(17)261231(10)L1`. */
function readableFields(text: string): [string, string][] | null {
  const fields = [...text.matchAll(/\((\d{2,4})\)([^(]*)/g)].map(
    (m) => [m[1], m[2]] as [string, string],
  );
  const joined = fields.map(([ai, v]) => `(${ai})${v}`).join('');
  return fields.length > 0 && joined === text ? fields : null;
}

/** Pares de la forma cruda: identificadores pegados, los variables terminan en GS o al final. */
function rawFields(text: string): [string, string][] | null {
  const fields: [string, string][] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === GS) {
      i++;
      continue;
    }
    const ai = text.slice(i, i + 2);
    const fixed = FIXED[ai];
    if (fixed !== undefined) {
      const value = text.slice(i + 2, i + 2 + fixed);
      if (value.length !== fixed || !/^\d+$/.test(value)) return null;
      fields.push([ai, value]);
      i += 2 + fixed;
    } else if (VARIABLE.has(ai)) {
      const end = text.indexOf(GS, i + 2);
      const value = text.slice(i + 2, end === -1 ? undefined : end);
      if (value.length === 0 || value.length > 20) return null;
      fields.push([ai, value]);
      i = end === -1 ? text.length : end + 1;
    } else {
      return null;
    }
  }
  return fields;
}

/**
 * Lee un GS1-128 / DataMatrix. Acepta el prefijo de simbología (`]C1`, `]d2`, `]Q3`), la forma
 * legible con paréntesis y la cruda con GS entre campos. Devuelve null si no es un GS1 con (01)
 * válido (un EAN-13 suelto, por ejemplo, no lo es).
 */
export function parseGs1(input: string): Gs1Data | null {
  let text = input.trim();
  const symbology = /^\](C1|d2|Q3|e0)/.exec(text);
  if (symbology) text = text.slice(3);
  const fields = text.startsWith('(')
    ? readableFields(text)
    : symbology || /^01\d{14}./.test(text)
      ? rawFields(text)
      : null;
  if (!fields) return null;
  const byAi = new Map(fields);
  const gtin = byAi.get('01');
  if (!gtin || !validGtin(gtin)) return null;
  const data: Gs1Data = { gtin };
  const lot = byAi.get('10')?.trim();
  if (lot) data.lotCode = lot;
  const expiry = byAi.get('17');
  if (expiry) {
    const date = gs1Date(expiry);
    if (!date) return null;
    data.expiresOn = date;
  }
  const serial = byAi.get('21');
  if (serial) data.serial = serial;
  return data;
}

/**
 * Formas en que un GTIN-14 puede estar cargado en el catálogo: tal cual, como EAN-13 (sin el 0
 * inicial), UPC-A (sin dos ceros) o EAN-8 (sin seis ceros).
 */
export function gtinCandidates(gtin: string): string[] {
  const out = [gtin];
  if (gtin.startsWith('0')) out.push(gtin.slice(1));
  if (gtin.startsWith('00')) out.push(gtin.slice(2));
  if (gtin.startsWith('000000')) out.push(gtin.slice(6));
  return out;
}

/** Lo que tipea un lector USB: sin espacios ni saltos, y con el GS que algunos mandan como `^]`. */
export function normalizeScan(raw: string): string {
  return raw
    .replace(/\^\]/g, GS)
    .replace(/[\r\n\t]/g, '')
    .trim();
}
