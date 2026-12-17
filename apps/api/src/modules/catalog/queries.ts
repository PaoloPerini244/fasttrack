import {
  gtinCandidates,
  normalizeScan,
  parseGs1,
  parseScaleBarcode,
  productStockStatus,
  stockStatus,
  type CatalogProduct,
  type Lookup,
  type Product,
  type ProductDetail,
  type ProductPage,
  type ProductFilters,
} from '@fasttrack/shared';
import { sql, type Kysely } from 'kysely';
import type { Db } from '../../db/index.js';
import type { Database } from '../../db/types.js';
import { branchStockSql, stockFilterSql, type BranchStockRow } from '../inventory/available.js';

/** Umbral de pg_trgm para la búsqueda por nombre: bajo, para tolerar dos o tres letras mal. */
const WORD_SIMILARITY_THRESHOLD = '0.3';

/** Productos con categoría, marca, precio vigente de la lista por defecto y sus códigos. */
export function selectProducts(db: Kysely<Database>, tenantId: string) {
  return db
    .selectFrom('products as p')
    .leftJoin('categories as c', 'c.id', 'p.category_id')
    .leftJoin('brands as b', 'b.id', 'p.brand_id')
    .where('p.tenant_id', '=', tenantId)
    .select([
      'p.id',
      'p.sku',
      'p.name',
      'p.description',
      'p.category_id as categoryId',
      'c.name as categoryName',
      'p.brand_id as brandId',
      'b.name as brandName',
      'p.unit',
      'p.is_weighable as isWeighable',
      'p.plu',
      sql<number>`p.vat_rate::float8`.as('vatRate'),
      'p.tracks_lots as tracksLots',
      'p.tracks_expiry as tracksExpiry',
      'p.is_active as isActive',
      sql<number | null>`(
        select pr.price::float8 from prices pr
        join price_lists pl on pl.id = pr.price_list_id and pl.is_default
        where pr.tenant_id = p.tenant_id and pr.product_id = p.id
          and pr.valid_from <= now() and (pr.valid_to is null or pr.valid_to > now())
      )`.as('price'),
      sql<string[]>`coalesce((
        select array_agg(pb.code order by pb.factor, pb.code) from product_barcodes pb
        where pb.tenant_id = p.tenant_id and pb.product_id = p.id
      ), '{}')`.as('barcodes'),
    ]);
}

/** Le pone el estado a cada sucursal y al producto (Sin stock, Bajo mínimo o bien). */
export function withStock<T>(product: T, rows: BranchStockRow[]) {
  const stock = rows.map((r) => ({ ...r, status: stockStatus(r.available, r) }));
  return {
    ...product,
    available: stock.reduce((sum, b) => sum + b.available, 0),
    stockStatus: productStockStatus(stock),
    stock,
  };
}

/** Un texto sin espacios que puede ser un código (SKU, código de barras, PLU o etiqueta de balanza). */
const looksLikeCode = (q: string) => /^[0-9A-Za-z._-]{1,40}$/.test(q);

/**
 * Lista con filtros. Si `q` es un código y coincide exacto, devuelve esos productos; si no, busca
 * por nombre y sinónimos tolerando errores de tipeo (pg_trgm sobre el texto sin acentos).
 */
export async function searchProducts(
  db: Db,
  tenantId: string,
  query: ProductFilters,
): Promise<ProductPage> {
  const { page, pageSize, categoryId, brandId, active, stock } = query;
  // Los comodines de LIKE no significan nada en un nombre de producto: se sacan.
  const q = (query.q ?? '').replace(/[%_\\]/g, ' ').trim();

  const base = (trx: Kysely<Database>) =>
    selectProducts(trx, tenantId)
      .$if(categoryId !== undefined, (qb) => qb.where('p.category_id', '=', categoryId ?? ''))
      .$if(brandId !== undefined, (qb) => qb.where('p.brand_id', '=', brandId ?? ''))
      .$if(active !== undefined, (qb) => qb.where('p.is_active', '=', active === 'true'))
      .$if(stock !== undefined, (qb) => qb.where(stockFilterSql(stock ?? 'out')))
      .select(branchStockSql().as('stock'))
      .select(sql<number>`(count(*) over ())::int`.as('total'))
      .limit(pageSize)
      .offset((page - 1) * pageSize);

  const page_ = (
    rows: (Product & { stock: BranchStockRow[]; total: number })[],
    matchedBy: ProductPage['matchedBy'],
  ) => ({
    items: rows.map(({ total: _total, stock: rows_, ...p }): CatalogProduct => withStock(p, rows_)),
    total: rows[0]?.total ?? 0,
    matchedBy,
  });

  if (q === '') return page_(await base(db).orderBy('p.name').execute(), 'none');

  if (looksLikeCode(q)) {
    const scale = parseScaleBarcode(q);
    const plu = /^\d{1,5}$/.test(q) ? String(Number(q)) : (scale?.plu ?? null);
    const byCode = await base(db)
      .where((eb) =>
        eb.or([
          eb('p.sku', '=', q.toUpperCase()),
          eb.exists(
            eb
              .selectFrom('product_barcodes as pb')
              .select(sql.lit(1).as('one'))
              .whereRef('pb.tenant_id', '=', 'p.tenant_id')
              .whereRef('pb.product_id', '=', 'p.id')
              .where('pb.code', '=', q),
          ),
          ...(plu === null ? [] : [eb('p.plu', '=', plu)]),
        ]),
      )
      .orderBy('p.name')
      .execute();
    if (byCode.length > 0) return page_(byCode, 'code');
  }

  return db.transaction().execute(async (trx) => {
    // `<%` usa el umbral de la sesión; set_config(..., true) vale solo para esta transacción.
    await sql`select set_config('pg_trgm.word_similarity_threshold', ${WORD_SIMILARITY_THRESHOLD}, true)`.execute(
      trx,
    );
    const term = sql`catalog_norm(${q})`;
    const rows = await base(trx)
      .where(
        sql<boolean>`(
          p.name_norm like '%' || ${term} || '%'
          or ${term} <% p.name_norm
          or exists (
            select 1 from product_synonyms s
            where s.tenant_id = p.tenant_id and s.product_id = p.id
              and (s.term_norm like '%' || ${term} || '%' or ${term} <% s.term_norm)
          )
        )`,
      )
      .orderBy(sql`p.name_norm like ${term} || '%'`, 'desc')
      .orderBy(
        sql`greatest(
          word_similarity(${term}, p.name_norm),
          coalesce((
            select max(word_similarity(${term}, s.term_norm)) from product_synonyms s
            where s.tenant_id = p.tenant_id and s.product_id = p.id
          ), 0)
        )`,
        'desc',
      )
      .orderBy('p.name')
      .execute();
    return page_(rows, 'name');
  });
}

export async function findProduct(
  db: Db,
  tenantId: string,
  id: string,
): Promise<Product | undefined> {
  return selectProducts(db, tenantId).where('p.id', '=', id).executeTakeFirst();
}

export async function productDetail(
  db: Db,
  tenantId: string,
  product: Product,
): Promise<ProductDetail> {
  const [barcodeList, synonyms, prices, suppliers, stock] = await Promise.all([
    db
      .selectFrom('product_barcodes')
      .select(['id', 'code', 'kind', sql<number>`factor::float8`.as('factor')])
      .where('tenant_id', '=', tenantId)
      .where('product_id', '=', product.id)
      .orderBy('factor')
      .orderBy('code')
      .execute(),
    db
      .selectFrom('product_synonyms')
      .select(['id', 'term'])
      .where('tenant_id', '=', tenantId)
      .where('product_id', '=', product.id)
      .orderBy('term')
      .execute(),
    db
      .selectFrom('prices')
      .select([
        'id',
        'price_list_id as priceListId',
        sql<number>`price::float8`.as('price'),
        'valid_from as validFrom',
        'valid_to as validTo',
      ])
      .where('tenant_id', '=', tenantId)
      .where('product_id', '=', product.id)
      .orderBy('valid_from', 'desc')
      .limit(50)
      .execute(),
    db
      .selectFrom('supplier_products as sp')
      .innerJoin('suppliers as s', 's.id', 'sp.supplier_id')
      .select([
        'sp.supplier_id as supplierId',
        's.name as supplierName',
        'sp.supplier_code as supplierCode',
        sql<number | null>`sp.last_cost::float8`.as('lastCost'),
        sql<number>`sp.purchase_factor::float8`.as('purchaseFactor'),
        'sp.is_preferred as isPreferred',
      ])
      .where('sp.tenant_id', '=', tenantId)
      .where('sp.product_id', '=', product.id)
      .orderBy('sp.is_preferred', 'desc')
      .orderBy('s.name')
      .execute(),
    db
      .selectFrom('products as p')
      .select(branchStockSql().as('stock'))
      .where('p.tenant_id', '=', tenantId)
      .where('p.id', '=', product.id)
      .executeTakeFirstOrThrow(),
  ]);
  return {
    ...product,
    barcodeList,
    synonyms,
    prices,
    suppliers,
    stock: withStock({}, stock.stock).stock,
  };
}

/**
 * Lo que se lee con el escáner: GS1-128 (con lote y vencimiento), código de barras, SKU, etiqueta
 * de balanza o PLU, en ese orden.
 */
export async function lookupCode(db: Db, tenantId: string, raw: string): Promise<Lookup | null> {
  const code = normalizeScan(raw);
  const gs1 = parseGs1(code);
  const candidates = gs1 ? gtinCandidates(gs1.gtin) : [code];
  const barcodes = await db
    .selectFrom('product_barcodes')
    .select(['code', 'product_id', sql<number>`factor::float8`.as('factor')])
    .where('tenant_id', '=', tenantId)
    .where('code', 'in', candidates)
    .execute();
  const barcode = candidates
    .map((c) => barcodes.find((b) => b.code === c))
    .find((b) => b !== undefined);
  if (barcode) {
    const product = await findProduct(db, tenantId, barcode.product_id);
    if (product) {
      return {
        product,
        matchedBy: gs1 ? 'gs1' : 'barcode',
        quantity: barcode.factor,
        lotCode: gs1?.lotCode ?? null,
        expiresOn: gs1?.expiresOn ?? null,
      };
    }
  }
  if (gs1) return null;
  const bySku = await selectProducts(db, tenantId)
    .where('p.sku', '=', code.toUpperCase())
    .executeTakeFirst();
  if (bySku)
    return { product: bySku, matchedBy: 'sku', quantity: 1, lotCode: null, expiresOn: null };

  const scale = parseScaleBarcode(code);
  const plu = scale?.plu ?? (/^\d{1,5}$/.test(code) ? String(Number(code)) : null);
  if (plu === null) return null;
  const byPlu = await selectProducts(db, tenantId).where('p.plu', '=', plu).executeTakeFirst();
  if (!byPlu) return null;
  return scale
    ? { product: byPlu, matchedBy: 'scale', quantity: scale.kg, lotCode: null, expiresOn: null }
    : { product: byPlu, matchedBy: 'plu', quantity: 1, lotCode: null, expiresOn: null };
}
