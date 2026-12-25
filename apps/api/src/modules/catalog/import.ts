import type { ImportColumn, ImportIssue, ImportResult, ImportRow } from '@fasttrack/shared';
import { classifyBarcode } from '@fasttrack/shared';
import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from '../../db/types.js';
import { AppError } from '../../http/errors.js';
import { productsWithStock } from '../inventory/service.js';

const CHUNK = 500;

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** La lista por defecto del negocio; si no tiene, crea «General». */
export async function defaultPriceList(db: Kysely<Database>, tenantId: string): Promise<string> {
  const found = await db
    .selectFrom('price_lists')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('is_default', '=', true)
    .executeTakeFirst();
  if (found) return found.id;
  const created = await db
    .insertInto('price_lists')
    .values({ tenant_id: tenantId, code: 'GENERAL', name: 'General', is_default: true })
    .returning('id')
    .executeTakeFirstOrThrow();
  return created.id;
}

/** Crea los nombres que falten (categorías, marcas, proveedores) y devuelve nombre → id. */
async function ensureNamed(
  trx: Transaction<Database>,
  table: 'categories' | 'brands' | 'suppliers',
  tenantId: string,
  names: (string | null)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(names.filter((n): n is string => n !== null))];
  if (unique.length === 0) return new Map();
  for (const part of chunks(unique)) {
    await trx
      .insertInto(table)
      .values(part.map((name) => ({ tenant_id: tenantId, name })))
      .onConflict((oc) => oc.columns(['tenant_id', 'name']).doNothing())
      .execute();
  }
  const rows = await trx
    .selectFrom(table)
    .select(['id', 'name'])
    .where('tenant_id', '=', tenantId)
    .where('name', 'in', unique)
    .execute();
  return new Map(rows.map((r) => [r.name, r.id]));
}

/** Códigos y PLU que el archivo le asigna a un SKU pero ya son de otro producto del negocio. */
export async function importConflicts(
  db: Kysely<Database>,
  tenantId: string,
  rows: ImportRow[],
): Promise<ImportIssue[]> {
  const lineOfCode = new Map(rows.flatMap((r) => r.barcodes.map((b) => [b.code, r] as const)));
  const lineOfPlu = new Map(rows.flatMap((r) => (r.plu ? [[r.plu, r] as const] : [])));
  const issues: ImportIssue[] = [];
  for (const codes of chunks([...lineOfCode.keys()])) {
    const taken = await db
      .selectFrom('product_barcodes as pb')
      .innerJoin('products as p', 'p.id', 'pb.product_id')
      .select(['pb.code', 'p.sku'])
      .where('pb.tenant_id', '=', tenantId)
      .where('pb.code', 'in', codes)
      .execute();
    for (const t of taken) {
      const row = lineOfCode.get(t.code);
      if (row && row.sku !== t.sku) {
        issues.push({ line: row.line, message: `El código ${t.code} ya es de ${t.sku}` });
      }
    }
  }
  const plus = [...lineOfPlu.keys()];
  if (plus.length > 0) {
    const taken = await db
      .selectFrom('products')
      .select(['plu', 'sku'])
      .where('tenant_id', '=', tenantId)
      .where('plu', 'in', plus)
      .execute();
    for (const t of taken) {
      const row = t.plu === null ? undefined : lineOfPlu.get(t.plu);
      if (row && row.sku !== t.sku) {
        issues.push({ line: row.line, message: `El PLU ${row.plu ?? ''} ya es de ${t.sku}` });
      }
    }
  }
  return issues.sort((a, b) => a.line - b.line);
}

/** Cambiar la unidad de un producto con stock dejaría su saldo en otra unidad. */
async function assertUnitChange(trx: Transaction<Database>, tenantId: string, rows: ImportRow[]) {
  const unitOf = new Map(rows.map((r) => [r.sku, r.unit]));
  const existing = await trx
    .selectFrom('products')
    .select(['id', 'sku', 'unit'])
    .where('tenant_id', '=', tenantId)
    .where('sku', 'in', [...unitOf.keys()])
    .orderBy('id')
    .forUpdate()
    .execute();
  const changed = existing.filter((p) => unitOf.get(p.sku) !== p.unit);
  const stocked = await productsWithStock(
    trx,
    tenantId,
    changed.map((p) => p.id),
  );
  const blocked = changed.filter((p) => stocked.has(p.id)).map((p) => p.sku);
  if (blocked.length > 0) {
    throw new AppError(
      409,
      'conflict',
      `No se puede cambiar la unidad de ${blocked.slice(0, 10).join(', ')}: tiene stock o reservas`,
    );
  }
}

/**
 * Carga o actualiza el catálogo por SKU, en una sola transacción y por tandas (no fila por fila,
 * que con la base en la nube tardaría minutos). Las filas ya vienen validadas y sin conflictos.
 * En un producto que ya existe solo se tocan las columnas que trae el archivo (`columns`).
 */
export async function importCatalog(
  trx: Transaction<Database>,
  tenantId: string,
  userId: string,
  rows: ImportRow[],
  columns: readonly ImportColumn[],
): Promise<ImportResult> {
  const has = (column: ImportColumn) => columns.includes(column);
  const categories = await ensureNamed(
    trx,
    'categories',
    tenantId,
    rows.map((r) => r.category),
  );
  const brands = await ensureNamed(
    trx,
    'brands',
    tenantId,
    rows.map((r) => r.brand),
  );
  const suppliers = await ensureNamed(
    trx,
    'suppliers',
    tenantId,
    rows.map((r) => r.supplier),
  );

  const productIds = new Map<string, string>();
  let created = 0;
  for (const part of chunks(rows)) {
    if (has('unidad')) await assertUnitChange(trx, tenantId, part);
    const upserted = await trx
      .insertInto('products')
      .values(
        part.map((r) => ({
          tenant_id: tenantId,
          sku: r.sku,
          name: r.name,
          description: r.description,
          category_id: r.category === null ? null : (categories.get(r.category) ?? null),
          brand_id: r.brand === null ? null : (brands.get(r.brand) ?? null),
          unit: r.unit,
          is_weighable: r.isWeighable,
          plu: r.plu,
          vat_rate: r.vatRate,
        })),
      )
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'sku']).doUpdateSet((eb) => ({
          name: eb.ref('excluded.name'),
          ...(has('descripcion') && { description: eb.ref('excluded.description') }),
          ...(has('categoria') && { category_id: eb.ref('excluded.category_id') }),
          ...(has('marca') && { brand_id: eb.ref('excluded.brand_id') }),
          ...(has('unidad') && { unit: eb.ref('excluded.unit') }),
          ...(has('pesable') && { is_weighable: eb.ref('excluded.is_weighable') }),
          ...(has('plu')
            ? { plu: eb.ref('excluded.plu') }
            : // Deja de ser pesable: no puede quedar con PLU.
              has('pesable') && {
                plu: sql<string | null>`case when excluded.is_weighable then products.plu end`,
              }),
          ...(has('iva') && { vat_rate: eb.ref('excluded.vat_rate') }),
          updated_at: new Date(),
        })),
      )
      // xmax = 0: la fila es nueva (no la tocó un UPDATE).
      .returning(['id', 'sku', sql<boolean>`xmax = 0`.as('inserted')])
      .execute();
    for (const p of upserted) {
      productIds.set(p.sku, p.id);
      if (p.inserted) created++;
    }
  }
  const idOf = (r: ImportRow) => productIds.get(r.sku) ?? '';

  const barcodes = rows.flatMap((r) =>
    r.barcodes.map((b) => {
      const kind = classifyBarcode(b.code);
      return {
        tenant_id: tenantId,
        product_id: idOf(r),
        code: b.code,
        kind: 'kind' in kind ? kind.kind : ('internal' as const),
        factor: b.factor,
      };
    }),
  );
  for (const part of chunks(barcodes)) {
    await trx
      .insertInto('product_barcodes')
      .values(part)
      .onConflict((oc) =>
        oc
          .columns(['tenant_id', 'code'])
          .doUpdateSet((eb) => ({ factor: eb.ref('excluded.factor') })),
      )
      .execute();
  }

  const synonyms = rows.flatMap((r) =>
    r.synonyms.map((term) => ({ tenant_id: tenantId, product_id: idOf(r), term })),
  );
  for (const part of chunks(synonyms)) {
    await trx
      .insertInto('product_synonyms')
      .values(part)
      .onConflict((oc) => oc.constraint('product_synonyms_product_term_key').doNothing())
      .execute();
  }

  const supplierLinks = rows.flatMap((r) =>
    r.supplier === null
      ? []
      : [
          {
            tenant_id: tenantId,
            supplier_id: suppliers.get(r.supplier) ?? '',
            product_id: idOf(r),
            supplier_code: r.supplierCode,
            last_cost: r.cost,
          },
        ],
  );
  for (const part of chunks(supplierLinks)) {
    await trx
      .insertInto('supplier_products')
      .values(part)
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'supplier_id', 'product_id']).doUpdateSet((eb) => ({
          supplier_code: sql`coalesce(${eb.ref('excluded.supplier_code')}, supplier_products.supplier_code)`,
          last_cost: sql`coalesce(${eb.ref('excluded.last_cost')}, supplier_products.last_cost)`,
          updated_at: new Date(),
        })),
      )
      .execute();
  }

  // Precios: solo los que cambian. Se cierra el vigente y se abre uno nuevo desde ahora
  // (now() es el mismo en toda la transacción, así los rangos quedan contiguos).
  const priced = rows.filter((r) => r.price !== null);
  let prices = 0;
  if (priced.length > 0) {
    const listId = await defaultPriceList(trx, tenantId);
    for (const part of chunks(priced)) {
      const current = await trx
        .selectFrom('prices')
        .select(['id', 'product_id', sql<number>`price::float8`.as('price')])
        .where('tenant_id', '=', tenantId)
        .where('price_list_id', '=', listId)
        .where('product_id', 'in', part.map(idOf))
        .where('valid_from', '<=', sql<Date>`now()`)
        .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>', sql<Date>`now()`)]))
        .execute();
      const byProduct = new Map(current.map((c) => [c.product_id, c]));
      const changed = part.filter((r) => byProduct.get(idOf(r))?.price !== r.price);
      if (changed.length === 0) continue;
      const toClose = changed.flatMap((r) => {
        const c = byProduct.get(idOf(r));
        return c ? [c.id] : [];
      });
      if (toClose.length > 0) {
        await trx
          .updateTable('prices')
          .set({ valid_to: sql<Date>`now()` })
          .where('id', 'in', toClose)
          .execute();
      }
      // Un precio programado más adelante sigue valiendo: el nuevo rige hasta ese día.
      const upcoming = await trx
        .selectFrom('prices')
        .select(['product_id', sql<Date>`min(valid_from)`.as('from')])
        .where('tenant_id', '=', tenantId)
        .where('price_list_id', '=', listId)
        .where('product_id', 'in', changed.map(idOf))
        .where('valid_from', '>', sql<Date>`now()`)
        .groupBy('product_id')
        .execute();
      const until = new Map(upcoming.map((u) => [u.product_id, u.from]));
      await trx
        .insertInto('prices')
        .values(
          changed.map((r) => ({
            tenant_id: tenantId,
            price_list_id: listId,
            product_id: idOf(r),
            price: r.price ?? 0,
            valid_to: until.get(idOf(r)) ?? null,
            created_by: userId,
          })),
        )
        .execute();
      prices += changed.length;
    }
  }

  return { created, updated: rows.length - created, prices };
}
