import {
  classifyBarcode,
  toMilli,
  type OperationResult,
  type PosProduct,
  type PosSaleResult,
  posProductInputSchema,
  posSaleInputSchema,
} from '@fasttrack/shared';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { audit } from '../audit.js';
import { recordMovement, reverseOperation, type Actor, type Trx } from '../inventory/service.js';

// Lo que hace la caja integrada sobre el stock y el catálogo (🔗 Integración con Fasttrack):
// la venta de mostrador siempre se acepta (`needs_review` si deja el stock en negativo); la
// devolución vuelve al stock (y, si se marcó como merma, se da de baja); la anulación revierte la
// operación de la venta. Cada pedido es idempotente por su `Idempotency-Key`.

export interface PosIntegrationContext {
  id: string;
  tenantId: string;
  branchId: string;
  locationId: string;
  priceListId: string;
  scopes: string[];
}

const actorOf = (integ: PosIntegrationContext): Actor => ({
  tenantId: integ.tenantId,
  userId: null,
  branchId: integ.branchId,
});

/** Las mermas exigen motivo. */
const DEFAULT_WASTE_REASON = 'Devolución en mal estado (caja)';
const DEFAULT_VOID_REASON = 'Venta anulada en la caja';

// ── Catálogo ─────────────────────────────────────────────────────────────────

interface CatalogRow {
  id: string;
  sku: string;
  name: string;
  unit: 'unit' | 'kg' | 'l';
  is_weighable: boolean;
  plu: string | null;
  vat_rate: number;
  category_name: string | null;
  is_active: boolean;
  price: number | null;
  barcodes: { code: string; factor: number }[];
  changed_at: string;
}

// Un producto cambia cuando cambia su fila, un código o un precio (triggers de la 0022) o cuando
// empieza o termina un precio programado de la lista de la integración.
const CHANGED_AT = sql`greatest(p.updated_at, (
  select max(greatest(
    case when pr.valid_from <= now() then pr.valid_from end,
    case when pr.valid_to <= now() then pr.valid_to end))
  from prices pr
  where pr.tenant_id = p.tenant_id and pr.product_id = p.id and pr.price_list_id = l.id
))`;

function catalogSelect(integ: PosIntegrationContext) {
  return sql`
    select p.id, p.sku, p.name, p.unit, p.is_weighable, p.plu, p.vat_rate::float8 as vat_rate,
      c.name as category_name, p.is_active,
      (select pr.price::float8 from prices pr
        where pr.tenant_id = p.tenant_id and pr.product_id = p.id and pr.price_list_id = l.id
          and pr.valid_from <= now() and (pr.valid_to is null or pr.valid_to > now())) as price,
      coalesce((select json_agg(json_build_object('code', pb.code, 'factor', pb.factor::float8)
          order by pb.factor, pb.code)
        from product_barcodes pb where pb.tenant_id = p.tenant_id and pb.product_id = p.id),
        '[]') as barcodes,
      ${CHANGED_AT} as changed_ts
    from products p
    join price_lists l on l.tenant_id = p.tenant_id and l.id = ${integ.priceListId}
    left join categories c on c.id = p.category_id
    where p.tenant_id = ${integ.tenantId}`;
}

function toProduct(r: CatalogRow): PosProduct {
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    unit: r.unit,
    isWeighable: r.is_weighable,
    plu: r.plu,
    vatRate: r.vat_rate,
    categoryName: r.category_name,
    active: r.is_active,
    priceCents: r.price === null ? null : Math.round(r.price * 100),
    barcodes: r.barcodes,
    changedAt: r.changed_at,
  };
}

const encodeCursor = (changedAt: string, id: string) =>
  Buffer.from(`${changedAt}|${id}`).toString('base64url');

function decodeCursor(cursor: string): { changedAt: string; id: string } {
  const [changedAt, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!changedAt || !id || Number.isNaN(Date.parse(changedAt)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new AppError(422, 'validation_error', 'Cursor inválido');
  }
  return { changedAt, id };
}

/**
 * Catálogo incremental: productos cambiados después del cursor (también los dados de baja, con
 * `active: false`), ordenados por (cambio, id) para no perder empates. Los cambios de los últimos
 * 10 s esperan a la próxima página: una transacción que todavía no confirmó puede tener una marca
 * anterior y se perdería.
 */
export async function catalogPage(
  db: Db,
  integ: PosIntegrationContext,
  since: string | undefined,
  limit: number,
) {
  const after = since ? decodeCursor(since) : null;
  const { rows } = await sql<CatalogRow>`
    select *, to_char(changed_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as changed_at
    from (${catalogSelect(integ)}) x
    where changed_ts <= now() - interval '10 seconds'
      ${after ? sql`and (changed_ts, id) > (${after.changedAt}::timestamptz, ${after.id}::uuid)` : sql``}
    order by changed_ts, id
    limit ${limit + 1}`.execute(db);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    products: page.map(toProduct),
    nextCursor: last ? encodeCursor(last.changed_at, last.id) : (since ?? null),
    hasMore: rows.length > limit,
  };
}

async function productById(db: Db | Trx, integ: PosIntegrationContext, id: string) {
  const { rows } = await sql<CatalogRow>`
    select *, to_char(changed_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as changed_at
    from (${catalogSelect(integ)} and p.id = ${id}) x`.execute(db);
  const row = rows[0];
  if (!row) throw new AppError(404, 'not_found', 'No existe el producto');
  return toProduct(row);
}

/**
 * Producto creado desde la caja (código desconocido): producto, código y precio en la lista de la
 * integración. Si el código ya existe, devuelve ese producto (`created: false`).
 */
export async function createProduct(
  db: Db,
  integ: PosIntegrationContext,
  input: z.output<typeof posProductInputSchema>,
) {
  const existing = await db
    .selectFrom('product_barcodes')
    .select('product_id')
    .where('tenant_id', '=', integ.tenantId)
    .where('code', '=', input.barcode)
    .executeTakeFirst();
  if (existing) {
    return { created: false, product: await productById(db, integ, existing.product_id) };
  }
  const kind = classifyBarcode(input.barcode);
  const id = await db.transaction().execute(async (trx) => {
    const taken = await trx
      .selectFrom('products')
      .select('id')
      .where('tenant_id', '=', integ.tenantId)
      .where('sku', '=', `POS-${input.barcode}`)
      .executeTakeFirst();
    const row = await trx
      .insertInto('products')
      .values({
        tenant_id: integ.tenantId,
        sku: taken ? `POS-${input.barcode}-${Date.now().toString(36)}` : `POS-${input.barcode}`,
        name: input.name,
        unit: input.unit,
        is_weighable: input.isWeighable,
        vat_rate: input.vatRate,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('product_barcodes')
      .values({
        tenant_id: integ.tenantId,
        product_id: row.id,
        code: input.barcode,
        kind: 'kind' in kind ? kind.kind : 'internal',
      })
      .execute();
    await trx
      .insertInto('prices')
      .values({
        tenant_id: integ.tenantId,
        price_list_id: integ.priceListId,
        product_id: row.id,
        price: (input.priceCents / 100).toFixed(2),
        created_by: null,
      })
      .execute();
    return row.id;
  });
  await audit(db, {
    tenantId: integ.tenantId,
    actorUserId: null,
    action: 'integration.product_created',
    entity: 'product',
    entityId: id,
    data: { integrationId: integ.id, barcode: input.barcode, name: input.name },
  });
  return { created: true, product: await productById(db, integ, id) };
}

// ── Stock ────────────────────────────────────────────────────────────────────

export async function availableStock(db: Db, integ: PosIntegrationContext, productIds: string[]) {
  const rows = await db
    .selectFrom('stock_balances')
    .select([
      'product_id as productId',
      sql<string>`sum(on_hand)`.as('onHand'),
      sql<string>`sum(on_hand - reserved)`.as('available'),
    ])
    .where('tenant_id', '=', integ.tenantId)
    .where('location_id', '=', integ.locationId)
    .where('product_id', 'in', productIds)
    .groupBy('product_id')
    .execute();
  const byId = new Map(rows.map((r) => [r.productId, r]));
  return {
    items: productIds.map((productId) => {
      const r = byId.get(productId);
      return {
        productId,
        onHandMilli: r ? toMilli(r.onHand) : 0,
        availableMilli: r ? toMilli(r.available) : 0,
      };
    }),
  };
}

// ── Ventas, devoluciones y anulaciones ───────────────────────────────────────

type SaleInput = z.output<typeof posSaleInputSchema>;

/** Une las líneas del mismo producto (la caja puede escanearlo dos veces). */
function mergeLines(lines: { productId: string; quantityMilli: number }[]) {
  const merged = new Map<string, number>();
  for (const l of lines) merged.set(l.productId, (merged.get(l.productId) ?? 0) + l.quantityMilli);
  return [...merged].map(([productId, quantityMilli]) => ({ productId, quantityMilli }));
}

async function assertProducts(db: Db, tenantId: string, ids: string[]) {
  const found = await db
    .selectFrom('products')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', ids)
    .execute();
  const known = new Set(found.map((p) => p.id));
  const missing = ids.filter((id) => !known.has(id));
  if (missing.length > 0) {
    throw new AppError(
      422,
      'unknown_product',
      'Hay productos que no existen en Fasttrack',
      missing.map((id) => ({ path: 'productId', message: id })),
    );
  }
}

async function findDocument(
  db: Db | Trx,
  integ: PosIntegrationContext,
  kind: 'sale' | 'return' | 'waste' | 'void',
  externalId: string,
) {
  return db
    .selectFrom('pos_documents')
    .select(['id', 'operation_id'])
    .where('tenant_id', '=', integ.tenantId)
    .where('integration_id', '=', integ.id)
    .where('kind', '=', kind)
    .where('external_id', '=', externalId)
    .executeTakeFirst();
}

const saleNotFound = () =>
  new AppError(409, 'sale_not_found', 'La venta todavía no llegó a Fasttrack: reintentá más tarde');

function documentInserter(
  integ: PosIntegrationContext,
  kind: 'sale' | 'return' | 'waste' | 'void',
  externalId: string,
  saleExternalId: string,
) {
  return async (trx: Trx, operationId: string) => {
    await trx
      .insertInto('pos_documents')
      .values({
        tenant_id: integ.tenantId,
        integration_id: integ.id,
        kind,
        external_id: externalId,
        sale_external_id: saleExternalId,
        operation_id: operationId,
      })
      .execute();
  };
}

const needsReview = (results: OperationResult[]) =>
  results.some((r) => r.movements.some((m) => m.needsReview));

function resultOf(type: PosSaleResult['type'], results: OperationResult[]): PosSaleResult {
  return {
    type,
    status: results.every((r) => r.replayed) ? 'replayed' : 'created',
    operationIds: results.map((r) => r.operationId),
    needsReview: needsReview(results),
  };
}

/** Lo vendido menos lo ya devuelto, por producto (en milésimas). */
async function returnable(
  trx: Trx,
  integ: PosIntegrationContext,
  saleOperationId: string,
  saleId: string,
) {
  const rows = await trx
    .selectFrom('stock_movements as m')
    .select(['m.product_id as productId', 'm.type', sql<string>`sum(abs(m.quantity))`.as('qty')])
    .where('m.tenant_id', '=', integ.tenantId)
    .where((eb) =>
      eb.or([
        eb('m.operation_id', '=', saleOperationId),
        eb(
          'm.operation_id',
          'in',
          eb
            .selectFrom('pos_documents')
            .select('operation_id')
            .where('tenant_id', '=', integ.tenantId)
            .where('integration_id', '=', integ.id)
            .where('kind', '=', 'return')
            .where('sale_external_id', '=', saleId),
        ),
      ]),
    )
    .groupBy(['m.product_id', 'm.type'])
    .execute();
  const left = new Map<string, number>();
  for (const r of rows) {
    const sign = r.type === 'SALE' ? 1 : -1;
    left.set(r.productId, (left.get(r.productId) ?? 0) + sign * toMilli(r.qty));
  }
  return left;
}

/** Lote de la venta original para cada producto con lote (la devolución vuelve a ese lote). */
async function saleLots(db: Db, integ: PosIntegrationContext, saleOperationId: string) {
  const rows = await db
    .selectFrom('stock_movements')
    .select(['product_id', 'lot_id'])
    .where('tenant_id', '=', integ.tenantId)
    .where('operation_id', '=', saleOperationId)
    .where('lot_id', 'is not', null)
    .orderBy('seq')
    .execute();
  const lots = new Map<string, string>();
  for (const r of rows) if (r.lot_id && !lots.has(r.product_id)) lots.set(r.product_id, r.lot_id);
  return lots;
}

/**
 * La venta ya se revirtió desde el panel: el stock volvió, así que la anulación de la caja solo
 * anota su documento (sin mover nada) en vez de rechazarse para siempre.
 */
async function adoptPanelReversal(
  db: Db,
  integ: PosIntegrationContext,
  sale: { operation_id: string },
  saleId: string,
): Promise<PosSaleResult | null> {
  const reversal = await db
    .selectFrom('stock_operations')
    .select(['id', 'idempotency_key'])
    .where('tenant_id', '=', integ.tenantId)
    .where('reverses_operation_id', '=', sale.operation_id)
    .executeTakeFirst();
  if (!reversal || reversal.idempotency_key.startsWith(`pos:${integ.id}:`)) return null;
  const inserted = await db
    .insertInto('pos_documents')
    .values({
      tenant_id: integ.tenantId,
      integration_id: integ.id,
      kind: 'void',
      external_id: saleId,
      sale_external_id: saleId,
      operation_id: reversal.id,
    })
    .onConflict((oc) => oc.doNothing())
    .returning('id')
    .executeTakeFirst();
  return {
    type: 'void',
    status: inserted ? 'created' : 'replayed',
    operationIds: [reversal.id],
    needsReview: false,
  };
}

export async function postSale(
  db: Db,
  integ: PosIntegrationContext,
  idempotencyKey: string,
  input: SaleInput,
  ip: string | null,
): Promise<PosSaleResult> {
  const key = `pos:${integ.id}:${idempotencyKey}`;
  const actor = actorOf(integ);
  let result: PosSaleResult;

  if (input.type === 'sale') {
    const lines = mergeLines(input.lines);
    await assertProducts(
      db,
      integ.tenantId,
      lines.map((l) => l.productId),
    );
    const op = await recordMovement(
      db,
      actor,
      {
        idempotencyKey: key,
        type: 'SALE',
        locationId: integ.locationId,
        documentRef: `pos:${input.number ?? input.saleId}`.slice(0, 100),
        lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantityMilli / 1000 })),
      },
      {
        counterSale: true,
        within: documentInserter(integ, 'sale', input.saleId, input.saleId),
      },
    );
    result = resultOf('sale', [op]);
  } else if (input.type === 'return') {
    const sale = await findDocument(db, integ, 'sale', input.saleId);
    if (!sale) throw saleNotFound();
    const lines = mergeLines(input.lines);
    const wasteLines = mergeLines(input.lines.filter((l) => l.disposition === 'waste'));
    const lots = await saleLots(db, integ, sale.operation_id);
    const back = await recordMovement(
      db,
      actor,
      {
        idempotencyKey: `${key}:return`,
        type: 'CUSTOMER_RETURN',
        locationId: integ.locationId,
        documentRef: `pos-return:${input.returnId}`.slice(0, 100),
        lines: lines.map((l) => {
          const lotId = lots.get(l.productId);
          return {
            productId: l.productId,
            quantity: l.quantityMilli / 1000,
            ...(lotId && { lotId }),
          };
        }),
      },
      {
        counterSale: true,
        before: async (trx) => {
          // Bloquea la venta: dos devoluciones (o una anulación) a la vez no pasan juntas.
          await trx
            .selectFrom('pos_documents')
            .select('id')
            .where('id', '=', sale.id)
            .forUpdate()
            .execute();
          // Con la venta bloqueada: anulada por la caja o revertida desde el panel, ya volvió todo.
          const reversed = await trx
            .selectFrom('stock_operations')
            .select('id')
            .where('tenant_id', '=', integ.tenantId)
            .where('reverses_operation_id', '=', sale.operation_id)
            .executeTakeFirst();
          if (reversed) throw new AppError(409, 'sale_voided', 'La venta está anulada');
          const left = await returnable(trx, integ, sale.operation_id, input.saleId);
          for (const l of lines) {
            if (l.quantityMilli > (left.get(l.productId) ?? 0)) {
              throw new AppError(
                422,
                'return_exceeds_sale',
                'Se devuelve más de lo que se vendió en esa venta',
                [
                  {
                    path: l.productId,
                    message: `Se pueden devolver ${Math.max(left.get(l.productId) ?? 0, 0)} milésimas`,
                  },
                ],
              );
            }
          }
        },
        within: documentInserter(integ, 'return', input.returnId, input.saleId),
      },
    );
    const results = [back];
    if (wasteLines.length > 0) {
      results.push(
        await recordMovement(
          db,
          actor,
          {
            idempotencyKey: `${key}:waste`,
            type: 'WASTE',
            locationId: integ.locationId,
            reason: input.reason ?? DEFAULT_WASTE_REASON,
            documentRef: `pos-return:${input.returnId}`.slice(0, 100),
            lines: wasteLines.map((l) => {
              const lotId = lots.get(l.productId);
              return {
                productId: l.productId,
                quantity: l.quantityMilli / 1000,
                ...(lotId && { lotId }),
              };
            }),
          },
          {
            counterSale: true,
            within: documentInserter(integ, 'waste', input.returnId, input.saleId),
          },
        ),
      );
    }
    result = resultOf('return', results);
  } else {
    const sale = await findDocument(db, integ, 'sale', input.saleId);
    if (!sale) throw saleNotFound();
    const byPanel = await adoptPanelReversal(db, integ, sale, input.saleId);
    if (byPanel) return byPanel;
    const insertVoid = async (trx: Trx | Db, operationId: string) => {
      await trx
        .insertInto('pos_documents')
        .values({
          tenant_id: integ.tenantId,
          integration_id: integ.id,
          kind: 'void',
          external_id: input.saleId,
          sale_external_id: input.saleId,
          operation_id: operationId,
        })
        .onConflict((oc) => oc.doNothing())
        .execute();
    };
    // La reversa bloquea la venta, controla que no tenga devoluciones y guarda el documento, todo
    // en su transacción.
    const op = await reverseOperation(
      db,
      actor,
      sale.operation_id,
      { idempotencyKey: key, reason: input.reason ?? DEFAULT_VOID_REASON },
      { allowInactive: true, within: insertVoid },
    );
    // Una anulación de antes pudo quedar sin documento: se completa al reintentar.
    if (op.replayed) await insertVoid(db, op.operationId);
    result = resultOf('void', [op]);
  }

  if (result.status === 'created') {
    await audit(db, {
      tenantId: integ.tenantId,
      actorUserId: null,
      action: `integration.${input.type}`,
      entity: 'pos_integration',
      entityId: integ.id,
      data: {
        saleId: input.saleId,
        operationIds: result.operationIds,
        needsReview: result.needsReview,
      },
      ip,
    });
  }
  return result;
}
