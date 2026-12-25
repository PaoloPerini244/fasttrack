// Búsqueda de productos con ranking: entiende «coca de 2 litros», «cocacola 2l» o «coca cola 2 lts»
// como el mismo pedido. La base trae candidatos (trigramas) y esto los ordena: palabras parecidas
// (exactas, prefijo, un error de tipeo o trigramas) y, si se pidió un tamaño, el más cercano.

/** Tamaño de una presentación, llevado a litros o kilos. */
export interface SearchSize {
  value: number;
  dim: 'l' | 'kg';
}

export interface ParsedSearch {
  /** Palabras sin acentos, sin relleno («de», «quiero») y sin los tamaños. */
  words: string[];
  sizes: SearchSize[];
}

export interface SearchCandidate {
  id: string;
  name: string;
  brand?: string | null;
  synonyms?: string[];
}

export interface RankedCandidate<T> {
  item: T;
  score: number;
}

/** Palabras que no ayudan a elegir el producto. */
const STOPWORDS = new Set(
  (
    'de del la las el los un una unos unas y o con sin x por para al a en ' +
    'quiero queria tenes tienen tiene hay me mandame dame agregame agrega sumame pone poneme ' +
    'traeme vendes venden busco necesito favor porfa'
  ).split(' '),
);

/** Variantes que se dan por sobreentendidas: «coca» es la original. No cuentan como palabra de más. */
const DEFAULT_VARIANT = new Set(['original', 'clasica', 'clasico', 'comun', 'tradicional']);

const UNITS: [RegExp, SearchSize['dim'], number][] = [
  [/^(l|lt|lts|ltr|ltrs|litro|litros)$/, 'l', 1],
  [/^(ml|cc|mililitro|mililitros)$/, 'l', 0.001],
  [/^(kg|kgs|k|kilo|kilos|kilogramo|kilogramos)$/, 'kg', 1],
  [/^(g|gr|grs|gramo|gramos)$/, 'kg', 0.001],
];

/** Minúsculas, sin acentos, coma decimal como punto y el resto de los signos como espacios. */
export function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/\.(?!\d)|(?<!\d)\./g, ' ')
    .replace(/[^a-z0-9./\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const unitOf = (word: string) => UNITS.find(([re]) => re.test(word));

const numberOf = (word: string): number | null => {
  const frac = /^(\d+)\/(\d+)$/.exec(word);
  if (frac) return Number(frac[2]) === 0 ? null : Number(frac[1]) / Number(frac[2]);
  return /^\d+(\.\d+)?$/.test(word) ? Number(word) : null;
};

/** Separa palabras y tamaños: «2l», «2 litros», «1,5 lts», «500cc», «medio kilo», «1/2 kg». */
export function parseSearch(text: string): ParsedSearch {
  // «2l» → «2 l» (número pegado a la unidad).
  const tokens = normalizeSearchText(text)
    .replace(/(\d)([a-z])/g, '$1 $2')
    .split(' ')
    .filter(Boolean);
  const words: string[] = [];
  const sizes: SearchSize[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as string;
    const next = tokens[i + 1];
    const amount = token === 'medio' || token === 'media' ? 0.5 : numberOf(token);
    const unit = next === undefined ? undefined : unitOf(next);
    if (amount !== null && unit) {
      sizes.push({ value: amount * unit[2], dim: unit[1] });
      i++;
    } else if (!STOPWORDS.has(token)) {
      words.push(token);
    }
  }
  return { words, sizes };
}

const trigrams = (word: string) => {
  const padded = `  ${word} `;
  const set = new Set<string>();
  for (let i = 0; i + 3 <= padded.length; i++) set.add(padded.slice(i, i + 3));
  return set;
};

/** Parecido por trigramas, como `similarity()` de pg_trgm (0 a 1). */
export function trigramSimilarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / (ta.size + tb.size - common);
}

/** ¿Se pasa de una a otra con un solo cambio (letra de más, de menos, cambiada o dos invertidas)? */
function oneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const restA = a.slice(i);
  const restB = b.slice(i);
  if (a.length === b.length) {
    return (
      restA.slice(1) === restB.slice(1) ||
      (restA[0] === restB[1] && restA[1] === restB[0] && restA.slice(2) === restB.slice(2))
    );
  }
  return a.length > b.length ? restA.slice(1) === restB : restA === restB.slice(1);
}

/** Qué tan bien una palabra de la consulta coincide con una del producto (0 a 1). */
function wordMatch(q: string, w: string): number {
  if (q === w) return 1;
  if (q.length >= 3 && w.startsWith(q)) return 0.9;
  if (w.length >= 4 && q.startsWith(w) && q.length - w.length <= 2) return 0.85; // «cocas», «yerbas»
  if (q.length >= 4 && oneEdit(q, w)) return 0.8;
  if (/^\d/.test(q) || /^\d/.test(w)) return 0; // los números coinciden exactos o nada
  const sim = trigramSimilarity(q, w);
  return sim >= 0.3 ? sim : 0;
}

interface Indexed<T> {
  item: T;
  name: string[];
  all: string[];
  sizes: SearchSize[];
  sortName: string;
}

function index<T extends SearchCandidate>(item: T): Indexed<T> {
  const name = parseSearch(item.name);
  const extra = [item.brand ?? '', ...(item.synonyms ?? [])].flatMap((t) => parseSearch(t).words);
  const words = [...name.words, ...extra];
  // «cocacola» tiene que encontrar «Coca-Cola»: también cuentan dos palabras seguidas pegadas.
  const joined = name.words.slice(1).map((w, i) => `${name.words[i]}${w}`);
  // «coca 2,25» sin unidad: el número del tamaño también se puede nombrar solo.
  const numbers = normalizeSearchText(item.name).match(/\d+(\.\d+)?/g) ?? [];
  return {
    item,
    name: name.words,
    all: [...new Set([...words, ...joined, ...numbers])],
    sizes: name.sizes,
    sortName: normalizeSearchText(item.name),
  };
}

/** 1 si es el mismo tamaño; menos cuanto más lejos (2 l contra 2,25 l da 0,89; contra 1,5 l, 0,75). */
function sizeMatch(wanted: SearchSize[], has: SearchSize[]): number {
  let best = 0;
  for (const a of wanted) {
    for (const b of has) {
      if (a.dim === b.dim && a.value > 0 && b.value > 0) {
        best = Math.max(best, Math.min(a.value, b.value) / Math.max(a.value, b.value));
      }
    }
  }
  return best;
}

/** Puntaje mínimo de las palabras para que un candidato aparezca. */
export const MIN_WORD_SCORE = 0.5;

/**
 * Ordena los candidatos por parecido con la consulta y saca los que no se parecen. Sin palabras
 * (solo un tamaño, o nada), los deja a todos y ordena por tamaño.
 */
export function rankProducts<T extends SearchCandidate>(
  query: string,
  candidates: T[],
): RankedCandidate<T>[] {
  const parsed = parseSearch(query);
  const ranked: (RankedCandidate<T> & { extras: number; sortName: string })[] = [];
  for (const c of candidates.map(index)) {
    let wordScore = 1;
    const used = new Set<string>();
    if (parsed.words.length > 0) {
      const best = (q: string) => {
        let score = 0;
        let word = '';
        for (const w of c.all) {
          const m = wordMatch(q, w);
          if (m > score) [score, word] = [m, w];
        }
        if (score > 0) used.add(word);
        return score;
      };
      // Un número suelto («1», «2,25») solo suma: con palabras, ellas deciden si aparece
      // («NUEVO-1» no trae todo lo que tiene un 1 en el nombre).
      const text = parsed.words.filter((w) => !/^\d/.test(w));
      const numbers = parsed.words.filter((w) => /^\d/.test(w));
      const numberScores = numbers.map(best);
      const counted = text.length > 0 ? text.map(best) : numberScores;
      wordScore = counted.reduce((a, b) => a + b, 0) / counted.length;
      if (wordScore < MIN_WORD_SCORE) continue;
      if (text.length > 0) wordScore += 0.1 * numberScores.filter((n) => n > 0).length;
    }
    // Palabras del nombre que nadie pidió: desempatan a favor del más simple.
    const extras = c.name.filter(
      (w) => !used.has(w) && !DEFAULT_VARIANT.has(w) && ![...used].some((u) => u.includes(w)),
    ).length;
    const sizeScore = parsed.sizes.length > 0 ? sizeMatch(parsed.sizes, c.sizes) : 0;
    ranked.push({
      item: c.item,
      score: wordScore + 0.3 * sizeScore - 0.01 * extras,
      extras,
      sortName: c.sortName,
    });
  }
  return ranked
    .sort(
      (a, b) =>
        b.score - a.score || a.extras - b.extras || a.sortName.localeCompare(b.sortName, 'es'),
    )
    .map(({ item, score }) => ({ item, score }));
}
