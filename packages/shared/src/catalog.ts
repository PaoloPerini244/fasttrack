import { z } from 'zod';

export const PRODUCT_UNITS = ['unit', 'kg', 'l'] as const;
export type ProductUnit = (typeof PRODUCT_UNITS)[number];
export const PRODUCT_UNIT_LABELS: Record<ProductUnit, string> = {
  unit: 'Unidad',
  kg: 'Kilo',
  l: 'Litro',
};

export const BARCODE_KINDS = ['ean13', 'ean8', 'upca', 'gtin14', 'internal'] as const;
export type BarcodeKind = (typeof BARCODE_KINDS)[number];

// ── Códigos de barras ────────────────────────────────────────────────────────

/** Dígito verificador GS1 (EAN-8, UPC-A, EAN-13, GTIN-14) para el código sin su último dígito. */
export function gs1CheckDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    const digit = Number(body[body.length - 1 - i]);
    sum += i % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10;
}

const GS1_KIND: Record<number, BarcodeKind> = { 8: 'ean8', 12: 'upca', 13: 'ean13', 14: 'gtin14' };

/**
 * Clasifica un código: los numéricos de 8, 12, 13 o 14 dígitos son GS1 y deben tener bien el dígito
 * verificador; cualquier otro (letras, otros largos) es un código interno del negocio.
 */
export function classifyBarcode(code: string): { kind: BarcodeKind } | { error: string } {
  if (!/^[0-9A-Za-z-]{1,32}$/.test(code)) {
    return { error: 'Solo letras, números y guion; hasta 32' };
  }
  const gs1 = /^\d+$/.test(code) ? GS1_KIND[code.length] : undefined;
  if (!gs1) return { kind: 'internal' };
  if (gs1CheckDigit(code.slice(0, -1)) !== Number(code.at(-1))) {
    return { error: 'El dígito verificador no coincide' };
  }
  return { kind: gs1 };
}

/**
 * Etiqueta de balanza (EAN-13 de uso interno, prefijo 20 a 29): `2 · d · PLU(5) · gramos(5) · DV`.
 * Devuelve el PLU sin ceros a la izquierda y el peso en kilos, o null si no es una etiqueta válida.
 */
export function parseScaleBarcode(code: string): { plu: string; kg: number } | null {
  if (!/^2\d{12}$/.test(code)) return null;
  if (gs1CheckDigit(code.slice(0, 12)) !== Number(code[12])) return null;
  const plu = String(Number(code.slice(2, 7)));
  const grams = Number(code.slice(7, 12));
  if (grams === 0) return null;
  return { plu, kg: grams / 1000 };
}

// ── Esquemas ─────────────────────────────────────────────────────────────────

const nameSchema = z.string().trim().min(1, { error: 'Obligatorio' }).max(160);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => v || null)
    .nullable();

export const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._-]{0,39}$/, { error: 'Letras, números, punto o guion; hasta 40' });
export const pluSchema = z
  .string()
  .trim()
  .regex(/^\d{1,5}$/, { error: 'Hasta 5 dígitos' })
  .transform((v) => String(Number(v)));
export const barcodeSchema = z
  .string()
  .trim()
  .superRefine((code, ctx) => {
    const result = classifyBarcode(code);
    if ('error' in result) ctx.addIssue({ code: 'custom', message: result.error });
  });
const money = z.number().min(0).max(1_000_000_000);
const factorSchema = z.number().positive().max(1_000_000);

const namedFields = { name: nameSchema, isActive: z.boolean() };
export const namedInputSchema = z.object({
  ...namedFields,
  isActive: namedFields.isActive.default(true),
});
export const namedPatchSchema = z.object(namedFields).partial();
export type NamedInput = z.input<typeof namedInputSchema>;
export const brandSchema = z.object({ id: z.uuid(), name: z.string(), isActive: z.boolean() });
export type Brand = z.infer<typeof brandSchema>;

const categoryFields = { ...namedFields, parentId: z.uuid().nullable() };
export const categoryInputSchema = z.object({
  ...categoryFields,
  parentId: categoryFields.parentId.default(null),
  isActive: categoryFields.isActive.default(true),
});
export const categoryPatchSchema = z.object(categoryFields).partial();
export type CategoryInput = z.input<typeof categoryInputSchema>;
export const categorySchema = brandSchema.extend({ parentId: z.uuid().nullable() });
export type Category = z.infer<typeof categorySchema>;

const supplierFields = {
  ...namedFields,
  taxId: optionalText(20),
  phone: optionalText(40),
  email: optionalText(120),
  notes: optionalText(500),
};
export const supplierInputSchema = z.object({
  ...supplierFields,
  taxId: supplierFields.taxId.default(null),
  phone: supplierFields.phone.default(null),
  email: supplierFields.email.default(null),
  notes: supplierFields.notes.default(null),
  isActive: supplierFields.isActive.default(true),
});
export const supplierPatchSchema = z.object(supplierFields).partial();
export type SupplierInput = z.input<typeof supplierInputSchema>;
export const supplierSchema = brandSchema.extend({
  taxId: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  notes: z.string().nullable(),
});
export type Supplier = z.infer<typeof supplierSchema>;

const priceListFields = {
  ...namedFields,
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$/, { error: 'Letras, números, guion; hasta 32' }),
  isDefault: z.boolean(),
};
export const priceListInputSchema = z.object({
  ...priceListFields,
  isDefault: priceListFields.isDefault.default(false),
  isActive: priceListFields.isActive.default(true),
});
export const priceListPatchSchema = z.object(priceListFields).partial();
export type PriceListInput = z.input<typeof priceListInputSchema>;
export const priceListSchema = brandSchema.extend({ code: z.string(), isDefault: z.boolean() });
export type PriceList = z.infer<typeof priceListSchema>;

const productFields = {
  sku: skuSchema,
  name: nameSchema,
  description: optionalText(1000),
  categoryId: z.uuid().nullable(),
  brandId: z.uuid().nullable(),
  unit: z.enum(PRODUCT_UNITS),
  isWeighable: z.boolean(),
  plu: pluSchema.nullable(),
  vatRate: z.number().min(0).max(100),
  tracksLots: z.boolean(),
  tracksExpiry: z.boolean(),
  isActive: z.boolean(),
};
/** Un pesable se vende por kilo; solo los pesables tienen PLU de balanza. */
const weighableRefine = (v: {
  unit?: ProductUnit | undefined;
  isWeighable?: boolean | undefined;
  plu?: string | null | undefined;
}) =>
  !(v.isWeighable === true && v.unit !== undefined && v.unit !== 'kg') &&
  !(v.isWeighable === false && v.plu);
const weighableMessage = {
  error: 'Un pesable se vende por kilo y solo los pesables llevan PLU',
  path: ['isWeighable'],
};
export const productInputSchema = z
  .object({
    ...productFields,
    description: productFields.description.default(null),
    categoryId: productFields.categoryId.default(null),
    brandId: productFields.brandId.default(null),
    unit: productFields.unit.default('unit'),
    isWeighable: productFields.isWeighable.default(false),
    plu: productFields.plu.default(null),
    vatRate: productFields.vatRate.default(21),
    tracksLots: productFields.tracksLots.default(false),
    tracksExpiry: productFields.tracksExpiry.default(false),
    isActive: productFields.isActive.default(true),
  })
  .refine(weighableRefine, weighableMessage);
export const productPatchSchema = z
  .object(productFields)
  .partial()
  .refine(weighableRefine, weighableMessage);
export type ProductInput = z.input<typeof productInputSchema>;

export const productSchema = z.object({
  id: z.uuid(),
  sku: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  brandId: z.uuid().nullable(),
  brandName: z.string().nullable(),
  unit: z.enum(PRODUCT_UNITS),
  isWeighable: z.boolean(),
  plu: z.string().nullable(),
  vatRate: z.number(),
  tracksLots: z.boolean(),
  tracksExpiry: z.boolean(),
  isActive: z.boolean(),
  /** Precio vigente en la lista por defecto (con IVA). */
  price: z.number().nullable(),
  barcodes: z.array(z.string()),
});
export type Product = z.infer<typeof productSchema>;

/** Estado del stock: agotado, para reponer (bajo el mínimo o en el punto de pedido) o bien. */
export const STOCK_STATUSES = ['out', 'low', 'ok'] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

/** Disponible = físico − reservado en ubicaciones vendibles, sin lotes vencidos; nunca negativo. */
export function stockStatus(
  available: number,
  settings: { minStock: number | null; reorderPoint: number | null },
): StockStatus {
  if (available <= 0) return 'out';
  const { minStock, reorderPoint } = settings;
  if (
    (minStock !== null && available < minStock) ||
    (reorderPoint !== null && available <= reorderPoint)
  )
    return 'low';
  return 'ok';
}

export const branchStockSchema = z.object({
  branchId: z.uuid(),
  branchName: z.string(),
  available: z.number(),
  minStock: z.number().nullable(),
  reorderPoint: z.number().nullable(),
  maxStock: z.number().nullable(),
  status: z.enum(STOCK_STATUSES),
});
export type BranchStock = z.infer<typeof branchStockSchema>;

/** Producto del catálogo con su disponible: total y por sucursal. */
export const catalogProductSchema = productSchema.extend({
  available: z.number(),
  stockStatus: z.enum(STOCK_STATUSES),
  stock: z.array(branchStockSchema),
});
export type CatalogProduct = z.infer<typeof catalogProductSchema>;

/** Agotado en todas las sucursales, o en alguna bajo el mínimo / en el punto de pedido. */
export function productStockStatus(stock: BranchStock[]): StockStatus {
  if (stock.every((b) => b.status === 'out')) return 'out';
  return stock.some((b) => b.status !== 'ok') ? 'low' : 'ok';
}

export const productQuerySchema = z.object({
  q: z.string().trim().max(100).optional(),
  /** `out`: sin stock; `low`: bajo el mínimo o en el punto de pedido en alguna sucursal. */
  stock: z.enum(['out', 'low']).optional(),
  categoryId: z.uuid().optional(),
  brandId: z.uuid().optional(),
  active: z.enum(['true', 'false']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export type ProductFilters = z.output<typeof productQuerySchema>;
export type ProductQuery = Partial<ProductFilters>;
export const productPageSchema = z.object({
  items: z.array(catalogProductSchema),
  total: z.number(),
  /** Cómo se encontró: por código exacto, por nombre (tolera errores de tipeo) o sin búsqueda. */
  matchedBy: z.enum(['code', 'name', 'none']),
});
export type ProductPage = z.infer<typeof productPageSchema>;

export const barcodeInputSchema = z.object({
  code: barcodeSchema,
  factor: factorSchema.default(1),
});
export type BarcodeInput = z.input<typeof barcodeInputSchema>;
export const productBarcodeSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  kind: z.enum(BARCODE_KINDS),
  factor: z.number(),
});
export type ProductBarcode = z.infer<typeof productBarcodeSchema>;

export const synonymInputSchema = z.object({ term: z.string().trim().min(2).max(80) });
export const productSynonymSchema = z.object({ id: z.uuid(), term: z.string() });
export type ProductSynonym = z.infer<typeof productSynonymSchema>;

export const priceInputSchema = z.object({
  priceListId: z.uuid(),
  price: money,
  /** Desde cuándo rige; sin fecha, desde ahora. Cierra el precio vigente de esa lista. */
  validFrom: z.coerce.date().optional(),
});
export type PriceInput = z.input<typeof priceInputSchema>;
export const priceSchema = z.object({
  id: z.uuid(),
  priceListId: z.uuid(),
  price: z.number(),
  validFrom: z.coerce.date(),
  validTo: z.coerce.date().nullable(),
});
export type Price = z.infer<typeof priceSchema>;

export const supplierProductInputSchema = z.object({
  supplierCode: optionalText(40).default(null),
  lastCost: money.nullable().default(null),
  purchaseFactor: factorSchema.default(1),
});
export type SupplierProductInput = z.input<typeof supplierProductInputSchema>;
export const supplierProductSchema = z.object({
  supplierId: z.uuid(),
  supplierName: z.string(),
  supplierCode: z.string().nullable(),
  lastCost: z.number().nullable(),
  purchaseFactor: z.number(),
  /** Proveedor principal: al que se le pide la reposición (uno por producto). */
  isPreferred: z.boolean(),
});
export type SupplierProduct = z.infer<typeof supplierProductSchema>;

export const productDetailSchema = productSchema.extend({
  barcodeList: z.array(productBarcodeSchema),
  synonyms: z.array(productSynonymSchema),
  prices: z.array(priceSchema),
  suppliers: z.array(supplierProductSchema),
  stock: z.array(branchStockSchema),
});
export type ProductDetail = z.infer<typeof productDetailSchema>;

/** Resultado de leer un código en el mostrador o el depósito. */
export const lookupSchema = z.object({
  product: productSchema,
  matchedBy: z.enum(['gs1', 'barcode', 'scale', 'sku', 'plu']),
  /** Unidades base que representa el código: el factor de la presentación o los kilos de la etiqueta. */
  quantity: z.number(),
  /** Del GS1-128: (10) lote y (17) vencimiento. */
  lotCode: z.string().nullable().default(null),
  expiresOn: z.string().nullable().default(null),
});
export type Lookup = z.infer<typeof lookupSchema>;

// ── Importación CSV ──────────────────────────────────────────────────────────

/** Parser de CSV (RFC 4180): comillas, comillas dobles escapadas, saltos de línea dentro de comillas y BOM. */
export function parseCsv(text: string, delimiter?: ',' | ';'): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const sep =
    delimiter ??
    ((firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

export const IMPORT_COLUMNS = [
  'sku',
  'nombre',
  'descripcion',
  'categoria',
  'marca',
  'unidad',
  'pesable',
  'plu',
  'iva',
  'codigos',
  'precio',
  'sinonimos',
  'proveedor',
  'codigo_proveedor',
  'costo',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];
export const IMPORT_MAX_ROWS = 5000;

/** "1.234,50", "1234,5" o "1234.50" → 1234.5; vacío → null. */
export function parseDecimal(value: string): number | null {
  const v = value.trim().replace(/\s|\$/g, '');
  if (v === '') return null;
  const normalized = v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v;
  return /^-?\d+(\.\d+)?$/.test(normalized) ? Number(normalized) : NaN;
}

const yes = new Set(['si', 'sí', 's', 'yes', 'y', 'true', '1', 'x']);
const no = new Set(['', 'no', 'n', 'false', '0']);
const UNIT_ALIASES: Record<string, ProductUnit> = {
  '': 'unit',
  unidad: 'unit',
  un: 'unit',
  u: 'unit',
  unit: 'unit',
  kg: 'kg',
  kilo: 'kg',
  l: 'l',
  lt: 'l',
  litro: 'l',
};

export interface ImportRow {
  line: number;
  sku: string;
  name: string;
  description: string | null;
  category: string | null;
  brand: string | null;
  unit: ProductUnit;
  isWeighable: boolean;
  plu: string | null;
  vatRate: number;
  barcodes: { code: string; factor: number }[];
  price: number | null;
  synonyms: string[];
  supplier: string | null;
  supplierCode: string | null;
  cost: number | null;
}
export interface ImportIssue {
  line: number;
  message: string;
}

export const importResultSchema = z.object({
  created: z.number(),
  updated: z.number(),
  prices: z.number(),
});
export type ImportResult = z.infer<typeof importResultSchema>;
export const importRequestSchema = z.object({ csv: z.string().min(1).max(5_000_000) });

export interface ParsedImport {
  rows: ImportRow[];
  issues: ImportIssue[];
  /** Columnas que trae el archivo: en un producto que ya existe, las otras no se tocan. */
  columns: ImportColumn[];
}

/**
 * Valida el CSV del catálogo entero antes de tocar la base: devuelve las filas listas o todos los
 * errores con su número de línea (la importación es todo o nada).
 */
export function parseImportCsv(text: string): ParsedImport {
  const [header, ...data] = parseCsv(text);
  if (!header)
    return { rows: [], issues: [{ line: 1, message: 'El archivo está vacío' }], columns: [] };
  const cols = header.map((h) => h.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));
  const columns = IMPORT_COLUMNS.filter((c) => cols.includes(c));
  const missing = ['sku', 'nombre'].filter((c) => !cols.includes(c));
  if (missing.length > 0) {
    return {
      rows: [],
      issues: [{ line: 1, message: `Faltan las columnas: ${missing.join(', ')}` }],
      columns,
    };
  }
  if (data.length > IMPORT_MAX_ROWS) {
    return {
      rows: [],
      issues: [{ line: 1, message: `Hasta ${IMPORT_MAX_ROWS} productos por archivo` }],
      columns,
    };
  }

  const rows: ImportRow[] = [];
  const issues: ImportIssue[] = [];
  const seenSku = new Map<string, number>();
  const seenCode = new Map<string, number>();
  data.forEach((fields, i) => {
    const line = i + 2;
    const get = (col: (typeof IMPORT_COLUMNS)[number]) => {
      const idx = cols.indexOf(col);
      return idx === -1 ? '' : (fields[idx] ?? '').trim();
    };
    const fail = (message: string) => issues.push({ line, message });
    const before = issues.length;

    const sku = skuSchema.safeParse(get('sku'));
    if (!sku.success) fail(`SKU: ${sku.error.issues[0]?.message ?? 'inválido'}`);
    else if (seenSku.has(sku.data))
      fail(`SKU repetido (ya está en la línea ${seenSku.get(sku.data)})`);
    const name = get('nombre');
    if (!name) fail('Nombre: obligatorio');
    else if (name.length > 160) fail('Nombre: hasta 160 caracteres');

    const unit = UNIT_ALIASES[get('unidad').toLowerCase()];
    if (!unit) fail('Unidad: unidad, kg o l');
    const weighableRaw = get('pesable').toLowerCase();
    const isWeighable = yes.has(weighableRaw);
    if (!isWeighable && !no.has(weighableRaw)) fail('Pesable: sí o no');
    if (isWeighable && unit !== 'kg') fail('Un pesable se vende por kilo (unidad kg)');
    let plu: string | null = null;
    if (get('plu')) {
      const parsed = pluSchema.safeParse(get('plu'));
      if (!parsed.success) fail('PLU: hasta 5 dígitos');
      else if (!isWeighable) fail('Solo los pesables llevan PLU');
      else plu = parsed.data;
    }

    const vat = parseDecimal(get('iva'));
    if (Number.isNaN(vat) || (vat !== null && (vat < 0 || vat > 100)))
      fail('IVA: número de 0 a 100');
    const price = parseDecimal(get('precio'));
    if (Number.isNaN(price) || (price !== null && price < 0))
      fail('Precio: número mayor o igual a 0');
    const cost = parseDecimal(get('costo'));
    if (Number.isNaN(cost) || (cost !== null && cost < 0)) fail('Costo: número mayor o igual a 0');

    const barcodes: ImportRow['barcodes'] = [];
    for (const part of get('codigos')
      .split('|')
      .map((p) => p.trim())
      .filter(Boolean)) {
      const [code = '', factorRaw] = part.split('*').map((p) => p.trim());
      const factor = factorRaw === undefined ? 1 : parseDecimal(factorRaw);
      const kind = classifyBarcode(code);
      if ('error' in kind) fail(`Código ${code}: ${kind.error}`);
      else if (factor === null || Number.isNaN(factor) || factor <= 0) {
        fail(`Código ${code}: el factor va después de * y es mayor a 0`);
      } else if (seenCode.has(code)) {
        fail(`Código ${code} repetido (ya está en la línea ${seenCode.get(code)})`);
      } else {
        seenCode.set(code, line);
        barcodes.push({ code, factor });
      }
    }

    const synonyms = [
      ...new Set(
        get('sinonimos')
          .split('|')
          .map((s) => s.trim())
          .filter((s) => s.length >= 2 && s.length <= 80),
      ),
    ];
    const supplier = get('proveedor') || null;
    if (!supplier && (get('codigo_proveedor') || cost !== null)) {
      fail('Código de proveedor y costo necesitan el proveedor');
    }

    if (issues.length > before || !sku.success || !unit) return;
    seenSku.set(sku.data, line);
    rows.push({
      line,
      sku: sku.data,
      name,
      description: get('descripcion').slice(0, 1000) || null,
      category: get('categoria').slice(0, 160) || null,
      brand: get('marca').slice(0, 160) || null,
      unit,
      isWeighable,
      plu,
      vatRate: vat ?? 21,
      barcodes,
      price,
      synonyms,
      supplier: supplier?.slice(0, 160) ?? null,
      supplierCode: get('codigo_proveedor').slice(0, 40) || null,
      cost,
    });
  });
  if (data.length === 0) issues.push({ line: 2, message: 'El archivo no tiene productos' });
  return { rows, issues, columns };
}
