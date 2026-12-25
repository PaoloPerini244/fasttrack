import {
  allocateFefo,
  fromMilli,
  INBOUND_TYPES,
  toMilli,
  type MovementData,
  type MovementType,
  type OperationResult,
  type ReverseData,
  type TransferData,
  type TransferReceiveData,
} from '@fasttrack/shared';
import { createHash } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { Db } from '../../db/index.js';
import type { Database, StockOperationKind } from '../../db/types.js';
import { AppError } from '../../http/errors.js';
import { businessDate } from '../business-day.js';

// Servicio de inventario: todo cambio de stock pasa por acá (📦 Reglas de negocio de stock).
// Cada pedido es una operación con clave de idempotencia; adentro de una sola transacción se
// bloquean los saldos (select … for update, siempre en el mismo orden para no trabarse), se
// escriben los movimientos del libro y se actualizan los saldos con el costo promedio ponderado.

export type Trx = Kysely<Database>;

export interface Actor {
  tenantId: string;
  userId: string | null;
  /** Sucursal a la que está atado el usuario (null = todas). */
  branchId: string | null;
}

interface Location {
  id: string;
  branchId: string;
  name: string;
  allowNegative: boolean;
}

interface ProductInfo {
  id: string;
  name: string;
  unit: 'unit' | 'kg' | 'l';
  tracksLots: boolean;
  isActive: boolean;
}

interface Step {
  location: Location;
  productId: string;
  lotId: string | null;
  type: MovementType;
  /** Con signo, en milésimas. */
  quantityMilli: number;
  /** Costo del ingreso; si falta, el promedio actual. En salidas se ignora. */
  unitCost?: number | undefined;
  /** Contramovimiento de un ingreso: saca a ese costo y deshace su efecto en el promedio. */
  undoInboundCost?: number;
  transferId?: string | null;
  reversesMovementId?: string | null;
}

// ── Utilidades ───────────────────────────────────────────────────────────────

/** Para los mapas que se llenaron validando antes cada id. */
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Falta un dato que se validó antes');
  return value;
}

const pgError = (err: unknown): { code?: string; constraint?: string } =>
  typeof err === 'object' && err !== null ? err : {};

function hashRequest(kind: string, payload: unknown): string {
  return createHash('sha256').update(JSON.stringify({ kind, payload })).digest('hex');
}

const insufficient = (name: string, available: number) =>
  new AppError(
    409,
    'insufficient_stock',
    `No hay stock suficiente de ${name} (disponible: ${fromMilli(available).replace(/\.?0+$/, '')})`,
  );

async function loadLocation(
  db: Trx,
  actor: Actor,
  id: string,
  allowInactive = false,
): Promise<Location> {
  const row = await db
    .selectFrom('locations as l')
    .innerJoin('branches as b', 'b.id', 'l.branch_id')
    .select([
      'l.id',
      'l.branch_id as branchId',
      sql<string>`b.name || ' · ' || l.name`.as('name'),
      'b.allow_negative_stock as allowNegative',
      'l.is_active as locationActive',
      'b.is_active as branchActive',
    ])
    .where('l.tenant_id', '=', actor.tenantId)
    .where('l.id', '=', id)
    .executeTakeFirst();
  if (!row || (actor.branchId !== null && row.branchId !== actor.branchId)) {
    throw new AppError(404, 'not_found', 'No existe la ubicación');
  }
  if (!allowInactive && (!row.locationActive || !row.branchActive)) {
    throw new AppError(422, 'validation_error', `La ubicación ${row.name} está inactiva`);
  }
  return { id: row.id, branchId: row.branchId, name: row.name, allowNegative: row.allowNegative };
}

async function loadProducts(db: Trx, tenantId: string, ids: string[]) {
  const rows = await db
    .selectFrom('products')
    .select([
      'id',
      'name',
      'unit',
      sql<boolean>`tracks_lots or tracks_expiry`.as('tracksLots'),
      'is_active as isActive',
    ])
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', [...new Set(ids)])
    .orderBy('id')
    // Mientras se mueve, no cambian su unidad ni su control de lotes (el PATCH pide `for update`).
    .forKeyShare()
    .execute();
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of ids) {
    if (!byId.has(id)) throw new AppError(422, 'validation_error', 'Hay un producto que no existe');
  }
  return byId;
}

function checkUnit(product: ProductInfo, quantityMilli: number) {
  if (product.unit === 'unit' && quantityMilli % 1000 !== 0) {
    throw new AppError(422, 'validation_error', `${product.name} se mueve por unidades enteras`);
  }
}

/**
 * Bloquea en orden fijo todos los saldos de los pares (ubicación, producto) que toca la operación.
 * Dos operaciones que tocan los mismos productos esperan una a la otra en vez de trabarse.
 */
async function lockBalances(trx: Trx, tenantId: string, pairs: [string, string][]) {
  const unique = [...new Map(pairs.map((p) => [p.join(':'), p])).values()];
  if (unique.length === 0) return;
  await trx
    .selectFrom('stock_balances')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where((eb) =>
      eb.or(
        unique.map(([locationId, productId]) =>
          eb.and([eb('location_id', '=', locationId), eb('product_id', '=', productId)]),
        ),
      ),
    )
    .orderBy('id')
    .forUpdate()
    .execute();
}

/** Cuáles de estos productos tienen saldo, reservas o una transferencia en camino. */
export async function productsWithStock(
  trx: Trx,
  tenantId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const balances = await trx
    .selectFrom('stock_balances')
    .select('product_id')
    .distinct()
    .where('tenant_id', '=', tenantId)
    .where('product_id', 'in', ids)
    .where((eb) => eb.or([eb('on_hand', '<>', '0'), eb('reserved', '<>', '0')]))
    .execute();
  const moving = await trx
    .selectFrom('transfer_lines as tl')
    .innerJoin('transfers as t', 't.id', 'tl.transfer_id')
    .select('tl.product_id')
    .distinct()
    .where('tl.tenant_id', '=', tenantId)
    .where('tl.product_id', 'in', ids)
    .where('t.status', '=', 'in_transit')
    .execute();
  return new Set([...balances, ...moving].map((r) => r.product_id));
}

/** El saldo que vio quien ajusta tiene que ser el de ahora (con los saldos ya bloqueados). */
async function checkExpectedOnHand(
  trx: Trx,
  tenantId: string,
  locationId: string,
  lines: MovementData['lines'],
) {
  const expected = lines.filter((l) => l.expectedOnHand !== undefined);
  if (expected.length === 0) return;
  const rows = await trx
    .selectFrom('stock_balances')
    .select(['product_id', sql<string>`sum(on_hand)`.as('onHand')])
    .where('tenant_id', '=', tenantId)
    .where('location_id', '=', locationId)
    .where(
      'product_id',
      'in',
      expected.map((l) => l.productId),
    )
    .groupBy('product_id')
    .execute();
  const onHand = new Map(rows.map((r) => [r.product_id, toMilli(r.onHand)]));
  const issues = expected.flatMap((l) => {
    const now = onHand.get(l.productId) ?? 0;
    return now === toMilli(l.expectedOnHand ?? 0)
      ? []
      : [{ path: l.productId, message: `Ahora hay ${fromMilli(now)}` }];
  });
  if (issues.length > 0) {
    throw new AppError(
      409,
      'stock_changed',
      'El stock cambió mientras lo ajustabas: revisá el saldo y volvé a intentar',
      issues,
    );
  }
}

/** Lotes con saldo del producto en la ubicación (ya bloqueados por lockBalances). */
async function lotStock(trx: Trx, tenantId: string, locationId: string, productId: string) {
  const rows = await trx
    .selectFrom('stock_balances as s')
    .innerJoin('lots', 'lots.id', 's.lot_id')
    .select([
      's.lot_id as lotId',
      'lots.expires_on as expiresOn',
      sql<string>`s.on_hand - s.reserved`.as('available'),
    ])
    .where('s.tenant_id', '=', tenantId)
    .where('s.location_id', '=', locationId)
    .where('s.product_id', '=', productId)
    .orderBy('lots.created_at')
    .orderBy('lots.id')
    .execute();
  return rows.map((r) => ({
    lotId: r.lotId as string,
    expiresOn: r.expiresOn,
    availableMilli: toMilli(r.available),
  }));
}

/** Busca o crea el lote de un ingreso. */
async function resolveInboundLot(
  trx: Trx,
  tenantId: string,
  product: ProductInfo & { tracksExpiry: boolean; tracksOnlyLots: boolean },
  line: {
    lotId?: string | undefined;
    lotCode?: string | undefined;
    expiresOn?: string | undefined;
  },
): Promise<string | null> {
  if (!product.tracksLots) return null;
  if (line.lotId) return checkLot(trx, tenantId, product, line.lotId);
  if (product.tracksOnlyLots && !line.lotCode) {
    throw new AppError(422, 'validation_error', `${product.name} lleva lote: indicá el código`);
  }
  if (product.tracksExpiry && !line.expiresOn) {
    throw new AppError(
      422,
      'validation_error',
      `${product.name} lleva vencimiento: indicá la fecha`,
    );
  }
  const code = line.lotCode ?? line.expiresOn ?? '';
  await trx
    .insertInto('lots')
    .values({
      tenant_id: tenantId,
      product_id: product.id,
      code,
      expires_on: line.expiresOn ?? null,
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'product_id', 'code']).doNothing())
    .execute();
  const lot = await trx
    .selectFrom('lots')
    .select(['id', 'expires_on'])
    .where('tenant_id', '=', tenantId)
    .where('product_id', '=', product.id)
    .where('code', '=', code)
    .executeTakeFirstOrThrow();
  if (line.expiresOn && lot.expires_on !== line.expiresOn) {
    throw new AppError(
      422,
      'validation_error',
      `El lote ${code} de ${product.name} ya existe con otro vencimiento (${lot.expires_on ?? 'sin fecha'})`,
    );
  }
  return lot.id;
}

async function checkLot(trx: Trx, tenantId: string, product: ProductInfo, lotId: string) {
  const lot = await trx
    .selectFrom('lots')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('product_id', '=', product.id)
    .where('id', '=', lotId)
    .executeTakeFirst();
  if (!lot) throw new AppError(422, 'validation_error', `El lote no es de ${product.name}`);
  return lot.id;
}

/**
 * Aplica un movimiento: crea el saldo si no existía, controla el disponible (salvo stock negativo
 * permitido en la sucursal y sin lotes), recalcula el promedio y escribe el libro.
 */
async function applyStep(
  trx: Trx,
  actor: Actor,
  operationId: string,
  product: ProductInfo,
  step: Step,
  counterSale = false,
) {
  const { location } = step;
  await trx
    .insertInto('stock_balances')
    .values({
      tenant_id: actor.tenantId,
      branch_id: location.branchId,
      location_id: location.id,
      product_id: step.productId,
      lot_id: step.lotId,
    })
    .onConflict((oc) => oc.constraint('stock_balances_key').doNothing())
    .execute();
  const balance = await trx
    .selectFrom('stock_balances')
    .select(['id', 'on_hand', 'reserved', 'avg_cost'])
    .where('tenant_id', '=', actor.tenantId)
    .where('location_id', '=', location.id)
    .where('product_id', '=', step.productId)
    .where(sql<boolean>`lot_id is not distinct from ${step.lotId}`)
    .forUpdate()
    .executeTakeFirstOrThrow();

  const q = step.quantityMilli;
  const onHand = toMilli(balance.on_hand);
  const available = onHand - toMilli(balance.reserved);
  let needsReview = false;
  if (q < 0 && available + q < 0) {
    // Venta de mostrador: la mercadería ya se fue; se acepta y queda para revisar.
    const forced = counterSale && step.lotId === null;
    if (!forced && (!location.allowNegative || step.lotId !== null || product.tracksLots)) {
      throw insufficient(product.name, Math.max(available, 0));
    }
    needsReview = true;
  }

  const qty = fromMilli(q);
  let unitCost: string;
  let avgExpr;
  if (q > 0) {
    unitCost = String(step.unitCost ?? balance.avg_cost);
    avgExpr = sql<string>`case when on_hand <= 0 then ${unitCost}::numeric
      else round((on_hand * avg_cost + ${qty}::numeric * ${unitCost}::numeric) / (on_hand + ${qty}::numeric), 4) end`;
  } else if (step.undoInboundCost !== undefined) {
    unitCost = String(step.undoInboundCost);
    avgExpr = sql<string>`case when on_hand + ${qty}::numeric > 0
      then greatest(0, round((on_hand * avg_cost + ${qty}::numeric * ${unitCost}::numeric) / (on_hand + ${qty}::numeric), 4))
      else avg_cost end`;
  } else {
    unitCost = balance.avg_cost;
    avgExpr = sql<string>`avg_cost`;
  }

  const after = await trx
    .updateTable('stock_balances')
    .set({
      avg_cost: avgExpr,
      on_hand: sql`on_hand + ${qty}::numeric`,
      version: sql`version + 1`,
      updated_at: new Date(),
    })
    .where('id', '=', balance.id)
    .returning(['on_hand', 'avg_cost'])
    .executeTakeFirstOrThrow();

  await trx
    .insertInto('stock_movements')
    .values({
      tenant_id: actor.tenantId,
      operation_id: operationId,
      branch_id: location.branchId,
      location_id: location.id,
      product_id: step.productId,
      lot_id: step.lotId,
      type: step.type,
      quantity: qty,
      unit_cost: unitCost,
      balance_after: after.on_hand,
      avg_cost_after: after.avg_cost,
      needs_review: needsReview || toMilli(after.on_hand) < 0,
      transfer_id: step.transferId ?? null,
      reverses_movement_id: step.reversesMovementId ?? null,
      user_id: actor.userId,
    })
    .execute();
}

/** Salidas: con lote elegido, ese; si el producto lleva lote, FEFO; si no, sin lote. */
async function outboundSteps(
  trx: Trx,
  actor: Actor,
  product: ProductInfo,
  base: Omit<Step, 'lotId' | 'quantityMilli'>,
  quantityMilli: number,
  lotId: string | undefined,
  counterSale = false,
): Promise<Step[]> {
  if (lotId) {
    return [
      {
        ...base,
        lotId: await checkLot(trx, actor.tenantId, product, lotId),
        quantityMilli: -quantityMilli,
      },
    ];
  }
  if (!product.tracksLots) return [{ ...base, lotId: null, quantityMilli: -quantityMilli }];
  const lots = await lotStock(trx, actor.tenantId, base.location.id, product.id);
  // No se vende un lote vencido; las mermas y bajas por vencimiento sí los toman.
  const today = base.type === 'SALE' ? businessDate() : undefined;
  const { allocations, missingMilli } = allocateFefo(lots, quantityMilli, today);
  const steps: Step[] = allocations.map((a) => ({
    ...base,
    lotId: a.lotId,
    quantityMilli: -a.quantityMilli,
  }));
  if (missingMilli > 0) {
    if (!counterSale) throw insufficient(product.name, quantityMilli - missingMilli);
    // Lo que falta sale sin lote y deja el saldo en negativo (para revisar).
    steps.push({ ...base, lotId: null, quantityMilli: -missingMilli });
  }
  return steps;
}

// ── Operaciones ──────────────────────────────────────────────────────────────

interface OperationSpec {
  key: string;
  kind: StockOperationKind;
  hash: string;
  reason?: string | null | undefined;
  documentRef?: string | null | undefined;
  reversesOperationId?: string | null;
}

async function loadResult(db: Trx, tenantId: string, operationId: string, replayed: boolean) {
  const movements = await db
    .selectFrom('stock_movements')
    .select([
      'id',
      'product_id as productId',
      'location_id as locationId',
      'lot_id as lotId',
      'type',
      'quantity',
      'unit_cost as unitCost',
      'balance_after as balanceAfter',
      'avg_cost_after as avgCostAfter',
      'needs_review as needsReview',
    ])
    .where('tenant_id', '=', tenantId)
    .where('operation_id', '=', operationId)
    .orderBy('seq')
    .execute();
  const transfer = await db
    .selectFrom('transfers')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where((eb) =>
      eb.or([
        eb('send_operation_id', '=', operationId),
        eb('receive_operation_id', '=', operationId),
      ]),
    )
    .executeTakeFirst();
  const result: OperationResult = {
    operationId,
    replayed,
    transferId: transfer?.id ?? null,
    movements,
  };
  return result;
}

async function replay(
  db: Db,
  tenantId: string,
  spec: OperationSpec,
): Promise<OperationResult | null> {
  const op = await db
    .selectFrom('stock_operations')
    .select(['id', 'request_hash'])
    .where('tenant_id', '=', tenantId)
    .where('idempotency_key', '=', spec.key)
    .executeTakeFirst();
  if (!op) return null;
  if (op.request_hash !== spec.hash) {
    throw new AppError(409, 'conflict', 'Esa clave de idempotencia ya se usó para otra operación');
  }
  return loadResult(db, tenantId, op.id, true);
}

/**
 * Corre una operación de stock una sola vez por clave: si ya se hizo (o se está haciendo en
 * paralelo con la misma clave), devuelve lo que se hizo entonces sin repetirlo.
 */
async function runOperation(
  db: Db,
  actor: Actor,
  spec: OperationSpec,
  body: (trx: Trx, operationId: string) => Promise<void>,
): Promise<OperationResult> {
  const previous = await replay(db, actor.tenantId, spec);
  if (previous) return previous;
  try {
    return await db.transaction().execute(async (trx) => {
      const op = await trx
        .insertInto('stock_operations')
        .values({
          tenant_id: actor.tenantId,
          idempotency_key: spec.key,
          kind: spec.kind,
          request_hash: spec.hash,
          reason: spec.reason ?? null,
          document_ref: spec.documentRef ?? null,
          reverses_operation_id: spec.reversesOperationId ?? null,
          user_id: actor.userId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await body(trx, op.id);
      return loadResult(trx, actor.tenantId, op.id, false);
    });
  } catch (err) {
    const { code, constraint } = pgError(err);
    if (code === '23505' && constraint === 'stock_operations_tenant_key_key') {
      const result = await replay(db, actor.tenantId, spec);
      if (result) return result;
    }
    if (code === '23505' && constraint === 'stock_operations_reverses_operation_id_key') {
      throw new AppError(409, 'conflict', 'Esa operación ya tiene un contramovimiento');
    }
    throw err;
  }
}

export interface MovementOptions {
  /**
   * Trabajo previo en la misma transacción, antes de mover el stock (la entrega de un pedido
   * libera su reserva para poder venderla). No corre si la clave ya se había usado.
   */
  before?: (trx: Trx) => Promise<void>;
  /**
   * Trabajo extra en la misma transacción, después de mover el stock (la recepción de una orden,
   * el cierre de un conteo): si falla, no queda nada. No corre si la clave ya se había usado.
   */
  within?: (trx: Trx, operationId: string) => Promise<void>;
  /** Tope de lo movido, valorizado al costo de cada movimiento (el umbral del encargado). */
  maxValue?: number;
  /**
   * Venta de mostrador de un punto de venta integrado: siempre se acepta (la mercadería ya está en
   * manos del cliente), aunque el producto esté inactivo o el stock quede en negativo; en ese caso
   * el movimiento queda con `needs_review`.
   */
  counterSale?: boolean;
  /**
   * Acepta productos y ubicaciones que se desactivaron después de tomar el compromiso: entregar un
   * pedido ya reservado o aprobar un conteo ya hecho.
   */
  allowInactive?: boolean;
}

/** Ingresos, egresos, mermas, vencimientos y ajustes de una ubicación. */
export async function recordMovement(
  db: Db,
  actor: Actor,
  input: MovementData,
  options: MovementOptions = {},
) {
  const { idempotencyKey, ...payload } = input;
  const spec: OperationSpec = {
    key: idempotencyKey,
    kind: 'movement',
    hash: hashRequest('movement', payload),
    reason: input.reason,
    documentRef: input.documentRef,
  };
  return runOperation(db, actor, spec, async (trx, operationId) => {
    await options.before?.(trx);
    const allowInactive = options.allowInactive === true || options.counterSale === true;
    const location = await loadLocation(trx, actor, input.locationId, allowInactive);
    const products = await loadProductsWithLots(
      trx,
      actor.tenantId,
      input.lines.map((l) => l.productId),
    );
    await lockBalances(
      trx,
      actor.tenantId,
      input.lines.map((l) => [location.id, l.productId]),
    );
    await checkExpectedOnHand(trx, actor.tenantId, location.id, input.lines);
    for (const line of input.lines) {
      const product = must(products.get(line.productId));
      if (!product.isActive && !allowInactive) {
        throw new AppError(422, 'validation_error', `${product.name} está inactivo`);
      }
      const quantityMilli = toMilli(line.quantity);
      checkUnit(product, quantityMilli);
      const inbound =
        INBOUND_TYPES.includes(input.type) || (input.type === 'ADJUSTMENT' && quantityMilli > 0);
      const base = { location, productId: product.id, type: input.type, unitCost: line.unitCost };
      // Devolución (o su merma) de algo que la caja vendió sin lote: vuelve al saldo sin lote, que
      // es el que quedó en negativo. Pedirle un lote a la caja la dejaría sin poder devolver.
      const withoutLot =
        options.counterSale === true &&
        input.type !== 'SALE' &&
        (!product.tracksLots || !line.lotId);
      const signed = inbound ? Math.abs(quantityMilli) : -Math.abs(quantityMilli);
      const steps: Step[] = withoutLot
        ? [{ ...base, lotId: null, quantityMilli: signed }]
        : inbound
          ? [
              {
                ...base,
                lotId: await resolveInboundLot(trx, actor.tenantId, product, line),
                quantityMilli: Math.abs(quantityMilli),
              },
            ]
          : await outboundSteps(
              trx,
              actor,
              product,
              base,
              Math.abs(quantityMilli),
              line.lotId,
              options.counterSale,
            );
      for (const step of steps) {
        await applyStep(trx, actor, operationId, product, step, options.counterSale);
      }
    }
    if (options.maxValue !== undefined) {
      const { value } = await trx
        .selectFrom('stock_movements')
        .select(sql<string>`coalesce(sum(abs(quantity * unit_cost)), 0)`.as('value'))
        .where('tenant_id', '=', actor.tenantId)
        .where('operation_id', '=', operationId)
        .executeTakeFirstOrThrow();
      if (Number(value) > options.maxValue) {
        throw new AppError(
          403,
          'over_threshold',
          `El ajuste vale ${Number(value).toFixed(2)} y pasa tu umbral (${options.maxValue.toFixed(2)}): lo aprueba el dueño`,
        );
      }
    }
    await options.within?.(trx, operationId);
  });
}

async function loadProductsWithLots(trx: Trx, tenantId: string, ids: string[]) {
  const products = await loadProducts(trx, tenantId, ids);
  const flags = await trx
    .selectFrom('products')
    .select(['id', 'tracks_lots', 'tracks_expiry'])
    .where('tenant_id', '=', tenantId)
    .where('id', 'in', [...products.keys()])
    .execute();
  const result = new Map<
    string,
    ProductInfo & { tracksExpiry: boolean; tracksOnlyLots: boolean }
  >();
  for (const f of flags) {
    result.set(f.id, {
      ...must(products.get(f.id)),
      tracksExpiry: f.tracks_expiry,
      tracksOnlyLots: f.tracks_lots,
    });
  }
  return result;
}

/**
 * Transferencia: sale del origen al costo promedio. Dentro de la misma sucursal entra al destino en
 * la misma transacción; entre sucursales queda «en tránsito» hasta que se recibe.
 */
export async function sendTransfer(db: Db, actor: Actor, input: TransferData) {
  const { idempotencyKey, ...payload } = input;
  const spec: OperationSpec = {
    key: idempotencyKey,
    kind: 'transfer_send',
    hash: hashRequest('transfer_send', payload),
    reason: 'Transferencia',
  };
  return runOperation(db, actor, spec, async (trx, operationId) => {
    const from = await loadLocation(trx, actor, input.fromLocationId);
    // El destino puede ser de otra sucursal aunque el usuario esté atado a la suya.
    const to = await loadLocation(trx, { ...actor, branchId: null }, input.toLocationId);
    const sameBranch = from.branchId === to.branchId;
    const products = await loadProducts(
      trx,
      actor.tenantId,
      input.lines.map((l) => l.productId),
    );
    await lockBalances(trx, actor.tenantId, [
      ...input.lines.map((l): [string, string] => [from.id, l.productId]),
      ...(sameBranch ? input.lines.map((l): [string, string] => [to.id, l.productId]) : []),
    ]);
    const transfer = await trx
      .insertInto('transfers')
      .values({
        tenant_id: actor.tenantId,
        from_location_id: from.id,
        to_location_id: to.id,
        status: sameBranch ? 'received' : 'in_transit',
        send_operation_id: operationId,
        receive_operation_id: sameBranch ? operationId : null,
        received_at: sameBranch ? new Date() : null,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    for (const line of input.lines) {
      const product = must(products.get(line.productId));
      const quantityMilli = toMilli(line.quantity);
      checkUnit(product, quantityMilli);
      const base = {
        location: from,
        productId: product.id,
        type: 'TRANSFER_OUT' as const,
        transferId: transfer.id,
      };
      const steps = await outboundSteps(trx, actor, product, base, quantityMilli, line.lotId);
      for (const step of steps) {
        const cost = await currentAvgCost(trx, actor.tenantId, from.id, product.id, step.lotId);
        await applyStep(trx, actor, operationId, product, step);
        await trx
          .insertInto('transfer_lines')
          .values({
            tenant_id: actor.tenantId,
            transfer_id: transfer.id,
            product_id: product.id,
            lot_id: step.lotId,
            quantity: fromMilli(-step.quantityMilli),
            unit_cost: cost,
            received_quantity: sameBranch ? fromMilli(-step.quantityMilli) : null,
          })
          .execute();
        if (sameBranch) {
          await applyStep(trx, actor, operationId, product, {
            location: to,
            productId: product.id,
            lotId: step.lotId,
            type: 'TRANSFER_IN',
            quantityMilli: -step.quantityMilli,
            unitCost: Number(cost),
            transferId: transfer.id,
          });
        }
      }
    }
  });
}

async function currentAvgCost(
  trx: Trx,
  tenantId: string,
  locationId: string,
  productId: string,
  lotId: string | null,
) {
  const row = await trx
    .selectFrom('stock_balances')
    .select('avg_cost')
    .where('tenant_id', '=', tenantId)
    .where('location_id', '=', locationId)
    .where('product_id', '=', productId)
    .where(sql<boolean>`lot_id is not distinct from ${lotId}`)
    .executeTakeFirst();
  return row?.avg_cost ?? '0';
}

/**
 * Recepción de una transferencia en tránsito: entra lo enviado al costo de salida y, si llegó
 * menos, la diferencia sale como merma en el destino (queda en el kardex con su motivo).
 */
export async function receiveTransfer(
  db: Db,
  actor: Actor,
  transferId: string,
  input: TransferReceiveData,
) {
  const { idempotencyKey, ...payload } = input;
  const spec: OperationSpec = {
    key: idempotencyKey,
    kind: 'transfer_receive',
    hash: hashRequest('transfer_receive', { transferId, ...payload }),
    reason: 'Recepción de transferencia',
  };
  return runOperation(db, actor, spec, async (trx, operationId) => {
    const transfer = await trx
      .selectFrom('transfers')
      .select(['id', 'status', 'to_location_id'])
      .where('tenant_id', '=', actor.tenantId)
      .where('id', '=', transferId)
      .forUpdate()
      .executeTakeFirst();
    if (!transfer) throw new AppError(404, 'not_found', 'No existe la transferencia');
    const to = await loadLocation(trx, actor, transfer.to_location_id);
    if (transfer.status !== 'in_transit') {
      throw new AppError(409, 'conflict', 'La transferencia no está en tránsito');
    }
    const lines = await trx
      .selectFrom('transfer_lines')
      .select(['id', 'product_id', 'lot_id', 'quantity', 'unit_cost'])
      .where('tenant_id', '=', actor.tenantId)
      .where('transfer_id', '=', transfer.id)
      .execute();
    const received = new Map(input.lines.map((l) => [l.lineId, toMilli(l.receivedQuantity)]));
    for (const id of received.keys()) {
      if (!lines.some((l) => l.id === id)) {
        throw new AppError(
          422,
          'validation_error',
          'Hay una línea que no es de esta transferencia',
        );
      }
    }
    const products = await loadProducts(
      trx,
      actor.tenantId,
      lines.map((l) => l.product_id),
    );
    await lockBalances(
      trx,
      actor.tenantId,
      lines.map((l) => [to.id, l.product_id]),
    );
    for (const line of lines) {
      const product = must(products.get(line.product_id));
      const sent = toMilli(line.quantity);
      const got = received.get(line.id) ?? sent;
      if (got > sent) {
        throw new AppError(
          422,
          'validation_error',
          `De ${product.name} no puede llegar más de lo enviado`,
        );
      }
      const base = {
        location: to,
        productId: product.id,
        lotId: line.lot_id,
        transferId: transfer.id,
      };
      await applyStep(trx, actor, operationId, product, {
        ...base,
        type: 'TRANSFER_IN',
        quantityMilli: sent,
        unitCost: Number(line.unit_cost),
      });
      if (got < sent) {
        await applyStep(trx, actor, operationId, product, {
          ...base,
          type: 'WASTE',
          quantityMilli: got - sent,
        });
      }
      await trx
        .updateTable('transfer_lines')
        .set({ received_quantity: fromMilli(got) })
        .where('id', '=', line.id)
        .execute();
    }
    await trx
      .updateTable('transfers')
      .set({ status: 'received', receive_operation_id: operationId, received_at: new Date() })
      .where('id', '=', transfer.id)
      .execute();
  });
}

/**
 * Contramovimiento: revierte todos los movimientos de una operación con movimientos inversos que
 * apuntan a los originales (el libro no se edita). Una transferencia entre sucursales solo se
 * revierte mientras está en tránsito (se cancela); una recepción, no (se corrige con un ajuste).
 */
export async function reverseOperation(
  db: Db,
  actor: Actor,
  operationId: string,
  input: ReverseData,
  options: Pick<MovementOptions, 'within' | 'allowInactive'> = {},
) {
  const spec: OperationSpec = {
    key: input.idempotencyKey,
    kind: 'reversal',
    hash: hashRequest('reversal', { operationId, reason: input.reason }),
    reason: input.reason,
    reversesOperationId: operationId,
  };
  return runOperation(db, actor, spec, async (trx, newOperationId) => {
    const original = await trx
      .selectFrom('stock_operations')
      .select(['id', 'kind'])
      .where('tenant_id', '=', actor.tenantId)
      .where('id', '=', operationId)
      .executeTakeFirst();
    if (!original) throw new AppError(404, 'not_found', 'No existe la operación');
    if (original.kind === 'reversal') {
      throw new AppError(422, 'validation_error', 'Un contramovimiento no se revierte');
    }
    if (original.kind === 'transfer_receive') {
      throw new AppError(
        422,
        'validation_error',
        'Una recepción no se revierte: corregila con un ajuste',
      );
    }
    // Una venta de caja se bloquea por su documento, igual que al devolverla: una reversa y una
    // devolución a la vez no entran las dos.
    const sale = await trx
      .selectFrom('pos_documents')
      .select(['integration_id', 'external_id'])
      .where('tenant_id', '=', actor.tenantId)
      .where('operation_id', '=', original.id)
      .where('kind', '=', 'sale')
      .forUpdate()
      .executeTakeFirst();
    if (sale) {
      const returned = await trx
        .selectFrom('pos_documents')
        .select('id')
        .where('tenant_id', '=', actor.tenantId)
        .where('integration_id', '=', sale.integration_id)
        .where('kind', '=', 'return')
        .where('sale_external_id', '=', sale.external_id)
        .executeTakeFirst();
      if (returned) {
        throw new AppError(409, 'sale_has_returns', 'La venta tiene devoluciones: no se anula');
      }
    }
    let transferId: string | null = null;
    if (original.kind === 'transfer_send') {
      const transfer = await trx
        .selectFrom('transfers')
        .select(['id', 'status', 'receive_operation_id'])
        .where('tenant_id', '=', actor.tenantId)
        .where('send_operation_id', '=', original.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      const sameBranch = transfer.receive_operation_id === original.id;
      if (transfer.status !== 'in_transit' && !sameBranch) {
        throw new AppError(
          409,
          'conflict',
          'La transferencia ya se recibió: corregila con un ajuste',
        );
      }
      transferId = transfer.id;
    }
    const movements = await trx
      .selectFrom('stock_movements')
      .select(['id', 'location_id', 'product_id', 'lot_id', 'type', 'quantity', 'unit_cost'])
      .where('tenant_id', '=', actor.tenantId)
      .where('operation_id', '=', original.id)
      .orderBy('seq')
      .execute();
    const products = await loadProducts(
      trx,
      actor.tenantId,
      movements.map((m) => m.product_id),
    );
    await lockBalances(
      trx,
      actor.tenantId,
      movements.map((m) => [m.location_id, m.product_id]),
    );
    const locations = new Map<string, Location>();
    for (const m of movements) {
      if (!locations.has(m.location_id)) {
        // Fuera de una transferencia, solo se revierte lo de la propia sucursal.
        const scope = transferId ? { ...actor, branchId: null } : actor;
        locations.set(
          m.location_id,
          await loadLocation(trx, scope, m.location_id, options.allowInactive),
        );
      }
    }
    // Quien está atado a una sucursal solo cancela transferencias en las que la suya participa.
    if (
      actor.branchId !== null &&
      ![...locations.values()].some((l) => l.branchId === actor.branchId)
    ) {
      throw new AppError(404, 'not_found', 'No existe la operación');
    }
    for (const m of movements) {
      const quantityMilli = -toMilli(m.quantity);
      await applyStep(trx, actor, newOperationId, must(products.get(m.product_id)), {
        location: must(locations.get(m.location_id)),
        productId: m.product_id,
        lotId: m.lot_id,
        type: m.type,
        quantityMilli,
        ...(quantityMilli > 0
          ? { unitCost: Number(m.unit_cost) }
          : { undoInboundCost: Number(m.unit_cost) }),
        transferId,
        reversesMovementId: m.id,
      });
    }
    if (transferId) {
      await trx
        .updateTable('transfers')
        .set({ status: 'cancelled' })
        .where('id', '=', transferId)
        .execute();
    }
    await options.within?.(trx, newOperationId);
  });
}
