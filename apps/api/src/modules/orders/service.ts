import {
  DEFAULT_WEEK_HOURS,
  allocateFefo,
  fromMilli,
  localDate,
  pickupDeadline,
  reservationDays,
  toMilli,
  type FulfillmentMode,
  type ReservationRules,
  type WeekHours,
} from '@fasttrack/shared';
import { sql } from 'kysely';
import { businessDateSql } from '../business-day.js';
import type { Db } from '../../db/index.js';
import type { OrderStatus } from '../../db/types.js';
import { searchProducts } from '../catalog/queries.js';
import { SELLABLE_KINDS } from '../inventory/available.js';
import type { Trx } from '../inventory/service.js';

// Pedidos del bot (📦 Reglas de negocio de stock › 7. Reservas). Todo se hace con el cliente que
// identificó el webhook (`CustomerScope`): nada de lo que diga el mensaje elige a otro cliente.
// El carrito es un pedido en `cart`; al confirmar (botón, nunca el modelo) se reserva el disponible
// de la sucursal que entrega, FEFO y sin lotes vencidos, con vencimiento.

export interface CustomerScope {
  tenantId: string;
  customerId: string;
}

/** Error esperable que el bot le explica al cliente (no es una falla del sistema). */
export class OrderError extends Error {
  constructor(
    readonly code:
      | 'not_found'
      | 'invalid_quantity'
      | 'insufficient'
      | 'no_price'
      | 'empty_cart'
      | 'no_address'
      | 'below_minimum'
      | 'no_date'
      | 'invalid_date'
      | 'too_many'
      | 'not_allowed',
    message: string,
  ) {
    super(message);
    this.name = 'OrderError';
  }
}

const money = (n: number) => Math.round(n * 100) / 100;

export async function defaultBranchId(db: Db | Trx, tenantId: string): Promise<string> {
  const row = await db
    .selectFrom('branches')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('is_active', '=', true)
    .orderBy('created_at')
    .orderBy('id')
    .executeTakeFirst();
  if (!row) throw new OrderError('not_found', 'El negocio no tiene sucursales activas');
  return row.id;
}

/** Disponible para vender en la sucursal (físico − reservado, sin lotes vencidos), en milésimas. */
export interface TenantReservationSettings extends ReservationRules {
  holdMinutes: number;
  maxOpen: number;
}

/** Plazos y horario del negocio (sin horario cargado, el de por defecto). */
export async function reservationSettings(
  db: Db | Trx,
  tenantId: string,
): Promise<TenantReservationSettings> {
  const [tenant, rows] = await Promise.all([
    db
      .selectFrom('tenants')
      .select([
        'timezone',
        'reservation_max_days',
        'pickup_grace_minutes',
        'payment_hold_minutes',
        'max_open_reservations',
      ])
      .where('id', '=', tenantId)
      .executeTakeFirstOrThrow(),
    db
      .selectFrom('business_hours')
      .select(['weekday', 'opens_at', 'closes_at'])
      .where('tenant_id', '=', tenantId)
      .execute(),
  ]);
  let hours: WeekHours = DEFAULT_WEEK_HOURS;
  if (rows.length > 0) {
    const week = Array.from({ length: 7 }, () => null) as WeekHours[number][];
    for (const r of rows) {
      week[r.weekday] = { opensAt: r.opens_at.slice(0, 5), closesAt: r.closes_at.slice(0, 5) };
    }
    hours = week;
  }
  return {
    timeZone: tenant.timezone,
    maxDays: tenant.reservation_max_days,
    graceMinutes: tenant.pickup_grace_minutes,
    hours,
    holdMinutes: tenant.payment_hold_minutes,
    maxOpen: tenant.max_open_reservations,
  };
}

/** Hasta cuándo se guarda un pedido con envío que espera el comprobante. */
export const paymentHoldUntil = (now: Date, settings: { holdMinutes: number }) =>
  new Date(now.getTime() + settings.holdMinutes * 60_000);

/** Valida el día elegido; si no sirve, el mensaje trae los días válidos para ofrecerlos. */
export function assertReservationDay(date: string, settings: ReservationRules, now: Date): void {
  const days = reservationDays(now, settings);
  if (days.some((d) => d.date === date)) return;
  const options = days.map((d) => d.label).join(', ');
  throw new OrderError(
    'invalid_date',
    options
      ? `Ese día no se puede (cerrado o fuera de plazo). Días posibles: ${options}`
      : 'No hay días disponibles para reservar',
  );
}

async function availability(
  db: Db | Trx,
  tenantId: string,
  branchId: string,
  productIds: string[],
): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const rows = await db
    .selectFrom('stock_balances as s')
    .innerJoin('locations as l', 'l.id', 's.location_id')
    .leftJoin('lots', 'lots.id', 's.lot_id')
    .select([
      's.product_id as productId',
      sql<string>`greatest(sum(s.on_hand - s.reserved), 0)`.as('available'),
    ])
    .where('s.tenant_id', '=', tenantId)
    .where('s.branch_id', '=', branchId)
    .where('s.product_id', 'in', productIds)
    .where('l.kind', 'in', SELLABLE_KINDS)
    .where('l.is_active', '=', true)
    .where((eb) =>
      eb.or([eb('lots.expires_on', 'is', null), eb('lots.expires_on', '>=', businessDateSql)]),
    )
    .groupBy('s.product_id')
    .execute();
  return new Map(rows.map((r) => [r.productId, toMilli(r.available)]));
}

async function currentPrices(db: Db | Trx, tenantId: string, productIds: string[]) {
  if (productIds.length === 0) return new Map<string, number>();
  const rows = await db
    .selectFrom('prices as pr')
    .innerJoin('price_lists as pl', 'pl.id', 'pr.price_list_id')
    .select(['pr.product_id as productId', sql<number>`pr.price::float8`.as('price')])
    .where('pr.tenant_id', '=', tenantId)
    .where('pl.is_default', '=', true)
    .where('pr.product_id', 'in', productIds)
    .where('pr.valid_from', '<=', sql<Date>`now()`)
    .where((eb) => eb.or([eb('pr.valid_to', 'is', null), eb('pr.valid_to', '>', sql<Date>`now()`)]))
    .execute();
  return new Map(rows.map((r) => [r.productId, r.price]));
}

async function openCart(db: Db | Trx, scope: CustomerScope) {
  return db
    .selectFrom('orders')
    .selectAll()
    .where('tenant_id', '=', scope.tenantId)
    .where('customer_id', '=', scope.customerId)
    .where('status', '=', 'cart')
    .executeTakeFirst();
}

async function deliveryBranch(db: Db | Trx, scope: CustomerScope): Promise<string> {
  const cart = await openCart(db, scope);
  return cart?.branch_id ?? defaultBranchId(db, scope.tenantId);
}

export interface FoundProduct {
  id: string;
  name: string;
  brand: string | null;
  unit: 'unit' | 'kg' | 'l';
  price: number;
  available: number;
}

/** Búsqueda difusa del catálogo con precio y disponible juntos (una sola vuelta del modelo). */
export async function findProducts(
  db: Db,
  scope: CustomerScope,
  text: string,
  limit = 5,
): Promise<FoundProduct[]> {
  const page = await searchProducts(db, scope.tenantId, {
    q: text.slice(0, 80),
    page: 1,
    pageSize: limit,
    active: 'true',
  });
  const branchId = await deliveryBranch(db, scope);
  const ids = page.items.map((p) => p.id);
  const stock = await availability(db, scope.tenantId, branchId, ids);
  return page.items
    .filter((p) => p.price !== null)
    .map((p) => ({
      id: p.id,
      name: p.name,
      brand: p.brandName,
      unit: p.unit,
      price: p.price as number,
      available: Number(fromMilli(stock.get(p.id) ?? 0)),
    }));
}

export interface CartView {
  orderId: string | null;
  lines: {
    productId: string;
    name: string;
    unit: string;
    quantity: number;
    unitPrice: number | null;
    lineTotal: number | null;
    available: number;
  }[];
  subtotal: number;
  address: string | null;
  zone: { name: string; fee: number; minOrder: number } | null;
  fulfillment: FulfillmentMode;
  scheduledFor: string | null;
  total: number | null;
}

export async function viewCart(db: Db | Trx, scope: CustomerScope): Promise<CartView> {
  const cart = await openCart(db, scope);
  if (!cart) {
    return {
      orderId: null,
      lines: [],
      subtotal: 0,
      address: null,
      zone: null,
      fulfillment: 'delivery',
      scheduledFor: null,
      total: null,
    };
  }
  const lines = await db
    .selectFrom('order_lines as ol')
    .innerJoin('products as p', 'p.id', 'ol.product_id')
    .select(['ol.product_id as productId', 'p.name', 'p.unit', 'ol.quantity'])
    .where('ol.order_id', '=', cart.id)
    .orderBy('p.name')
    .execute();
  const ids = lines.map((l) => l.productId);
  const branchId = cart.branch_id ?? (await defaultBranchId(db, scope.tenantId));
  const [prices, stock] = await Promise.all([
    currentPrices(db, scope.tenantId, ids),
    availability(db, scope.tenantId, branchId, ids),
  ]);
  const zone = cart.zone_id
    ? await db
        .selectFrom('delivery_zones')
        .select([
          'name',
          sql<number>`fee::float8`.as('fee'),
          sql<number>`min_order::float8`.as('minOrder'),
        ])
        .where('id', '=', cart.zone_id)
        .executeTakeFirst()
    : undefined;
  const view = lines.map((l) => {
    const quantity = Number(l.quantity);
    const unitPrice = prices.get(l.productId) ?? null;
    return {
      productId: l.productId,
      name: l.name,
      unit: l.unit,
      quantity,
      unitPrice,
      lineTotal: unitPrice === null ? null : money(unitPrice * quantity),
      available: Number(fromMilli(stock.get(l.productId) ?? 0)),
    };
  });
  const subtotal = money(view.reduce((sum, l) => sum + (l.lineTotal ?? 0), 0));
  return {
    orderId: cart.id,
    lines: view,
    subtotal,
    address: cart.address,
    zone: zone ?? null,
    fulfillment: cart.fulfillment,
    scheduledFor: cart.scheduled_for,
    // El retiro no lleva costo de envío: se paga lo que suman los productos.
    total: cart.fulfillment === 'pickup' ? subtotal : zone ? money(subtotal + zone.fee) : null,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pone la cantidad total de un producto en el carrito (0 lo quita). Valida precio y disponible. */
export async function setCartItem(
  db: Db,
  scope: CustomerScope,
  productId: string,
  quantity: number,
): Promise<CartView> {
  if (!Number.isFinite(quantity) || quantity < 0 || quantity > 1000) {
    throw new OrderError('invalid_quantity', 'La cantidad tiene que estar entre 0 y 1000');
  }
  // El modelo a veces copia mal el id (una letra de menos): sin esto, Postgres corta la conversación.
  if (!UUID.test(productId)) {
    throw new OrderError(
      'not_found',
      'Ese producto no existe; buscalo de nuevo y usá su id exacto',
    );
  }
  const product = await db
    .selectFrom('products')
    .select(['id', 'name', 'unit'])
    .where('tenant_id', '=', scope.tenantId)
    .where('id', '=', productId)
    .where('is_active', '=', true)
    .executeTakeFirst();
  if (!product) throw new OrderError('not_found', 'Ese producto no existe; buscalo de nuevo');
  if (quantity > 0 && toMilli(quantity) === 0) {
    throw new OrderError('invalid_quantity', 'La cantidad es demasiado chica: el mínimo es 0,001');
  }
  if (product.unit === 'unit' && !Number.isInteger(quantity)) {
    throw new OrderError('invalid_quantity', `${product.name} se vende por unidad entera`);
  }

  return db.transaction().execute(async (trx) => {
    await trx
      .insertInto('orders')
      .values({ tenant_id: scope.tenantId, customer_id: scope.customerId })
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'customer_id']).where('status', '=', 'cart').doNothing(),
      )
      .execute();
    const cart = await trx
      .selectFrom('orders')
      .select(['id', 'branch_id'])
      .where('tenant_id', '=', scope.tenantId)
      .where('customer_id', '=', scope.customerId)
      .where('status', '=', 'cart')
      .forUpdate()
      .executeTakeFirstOrThrow();

    if (quantity === 0) {
      await trx
        .deleteFrom('order_lines')
        .where('order_id', '=', cart.id)
        .where('product_id', '=', productId)
        .execute();
    } else {
      const price = (await currentPrices(trx, scope.tenantId, [productId])).get(productId);
      if (price === undefined) {
        throw new OrderError('no_price', `${product.name} no tiene precio: no se puede vender`);
      }
      const branchId = cart.branch_id ?? (await defaultBranchId(trx, scope.tenantId));
      const available =
        (await availability(trx, scope.tenantId, branchId, [productId])).get(productId) ?? 0;
      if (toMilli(quantity) > available) {
        throw new OrderError(
          'insufficient',
          `De ${product.name} hay ${fromMilli(available).replace(/\.?0+$/, '')} disponibles: decile cuántos hay y preguntale si quiere esos (no agregues otra cantidad)`,
        );
      }
      await trx
        .insertInto('order_lines')
        .values({ tenant_id: scope.tenantId, order_id: cart.id, product_id: productId, quantity })
        .onConflict((oc) => oc.columns(['order_id', 'product_id']).doUpdateSet({ quantity }))
        .execute();
    }
    await trx
      .updateTable('orders')
      .set({ updated_at: new Date() })
      .where('id', '=', cart.id)
      .execute();
    return viewCart(trx, scope);
  });
}

const normalize = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export interface ZoneView {
  name: string;
  fee: number;
  minOrder: number;
}

export async function listZones(db: Db | Trx, tenantId: string) {
  return db
    .selectFrom('delivery_zones')
    .select([
      'id',
      'name',
      'branch_id as branchId',
      'keywords',
      sql<number>`fee::float8`.as('fee'),
      sql<number>`min_order::float8`.as('minOrder'),
    ])
    .where('tenant_id', '=', tenantId)
    .where('is_active', '=', true)
    .orderBy('name')
    .execute();
}

/** Asigna la zona por palabras de la dirección (barrio, localidad). Sin zona, no se guarda. */
export function matchZone<Z extends { name: string; keywords: string[] }>(
  zones: Z[],
  address: string,
): Z | undefined {
  const text = ` ${normalize(address).replace(/[^a-z0-9]+/g, ' ')} `;
  return zones.find((z) =>
    [z.name, ...z.keywords].some((k) => {
      const key = normalize(k)
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      return key !== '' && text.includes(` ${key} `);
    }),
  );
}

export async function setAddress(
  db: Db,
  scope: CustomerScope,
  address: string,
): Promise<{ saved: boolean; zone: ZoneView | null; zones: ZoneView[] }> {
  const clean = address.replace(/\s+/g, ' ').trim().slice(0, 200);
  const zones = await listZones(db, scope.tenantId);
  const view = (z: (typeof zones)[number]) => ({ name: z.name, fee: z.fee, minOrder: z.minOrder });
  const zone = clean.length >= 5 ? matchZone(zones, clean) : undefined;
  if (!zone) return { saved: false, zone: null, zones: zones.map(view) };
  await db
    .insertInto('orders')
    .values({ tenant_id: scope.tenantId, customer_id: scope.customerId })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'customer_id']).where('status', '=', 'cart').doNothing(),
    )
    .execute();
  await db
    .updateTable('orders')
    .set({ address: clean, zone_id: zone.id, branch_id: zone.branchId, updated_at: new Date() })
    .where('tenant_id', '=', scope.tenantId)
    .where('customer_id', '=', scope.customerId)
    .where('status', '=', 'cart')
    .execute();
  return { saved: true, zone: view(zone), zones: zones.map(view) };
}

/**
 * Retiro o envío y el día. El retiro sale de la sucursal por defecto (o la del carrito); el
 * envío necesita la dirección aparte (`setAddress`), que fija la sucursal de la zona.
 */
export async function setFulfillment(
  db: Db,
  scope: CustomerScope,
  mode: FulfillmentMode,
  scheduledFor: string | null,
  now = new Date(),
): Promise<CartView> {
  if (mode === 'pickup' && !scheduledFor) {
    throw new OrderError('no_date', 'Falta el día de retiro');
  }
  if (scheduledFor) {
    assertReservationDay(scheduledFor, await reservationSettings(db, scope.tenantId), now);
  }
  await db
    .insertInto('orders')
    .values({ tenant_id: scope.tenantId, customer_id: scope.customerId })
    .onConflict((oc) =>
      oc.columns(['tenant_id', 'customer_id']).where('status', '=', 'cart').doNothing(),
    )
    .execute();
  await db
    .updateTable('orders')
    .set({ fulfillment: mode, scheduled_for: scheduledFor, updated_at: now })
    .where('tenant_id', '=', scope.tenantId)
    .where('customer_id', '=', scope.customerId)
    .where('status', '=', 'cart')
    .execute();
  return viewCart(db, scope);
}

/** Lo que falta para poder pedir la confirmación (el resumen que acompaña al botón). */
export async function checkout(
  db: Db | Trx,
  scope: CustomerScope,
  now = new Date(),
): Promise<CartView & { orderId: string; total: number }> {
  const cart = await viewCart(db, scope);
  if (!cart.orderId || cart.lines.length === 0)
    throw new OrderError('empty_cart', 'El carrito está vacío');
  const pickup = cart.fulfillment === 'pickup';
  if (pickup && !cart.scheduledFor) throw new OrderError('no_date', 'Falta el día de retiro');
  if (!pickup && !cart.zone) throw new OrderError('no_address', 'Falta la dirección de entrega');
  if (cart.total === null) throw new OrderError('no_address', 'Falta la dirección de entrega');
  if (cart.scheduledFor) {
    assertReservationDay(cart.scheduledFor, await reservationSettings(db, scope.tenantId), now);
  }
  if (cart.lines.some((l) => l.unitPrice === null)) {
    throw new OrderError('no_price', 'Un producto del carrito ya no tiene precio');
  }
  const short = cart.lines.find((l) => l.quantity > l.available);
  if (short) {
    throw new OrderError('insufficient', `De ${short.name} hay ${short.available} disponibles`);
  }
  if (cart.zone && !pickup && cart.subtotal < cart.zone.minOrder) {
    throw new OrderError(
      'below_minimum',
      `El mínimo para ${cart.zone.name} es $${cart.zone.minOrder}; el carrito suma $${cart.subtotal}`,
    );
  }
  return { ...cart, orderId: cart.orderId, total: cart.total };
}

export interface ConfirmedOrder {
  orderId: string;
  number: number;
  total: number;
  reservedUntil: Date;
  fulfillment: FulfillmentMode;
  scheduledFor: string | null;
  replayed: boolean;
}

/**
 * Reserva las líneas de un pedido en la sucursal (dentro de la transacción que lo bloqueó):
 * bloquea todos los saldos de una vez y en orden de id (el mismo orden que usa el servicio de
 * inventario: no se traban entre sí) y asigna FEFO sin lotes que venzan antes de `usableFrom`.
 */
export async function reserveLines(
  trx: Trx,
  tenantId: string,
  orderId: string,
  branchId: string,
  lines: readonly { productId: string; name: string; quantity: number }[],
  usableFrom: string,
  now: Date,
): Promise<void> {
  const ids = lines.map((l) => l.productId);
  const balances = await trx
    .selectFrom('stock_balances as s')
    .innerJoin('locations as l', 'l.id', 's.location_id')
    .leftJoin('lots', 'lots.id', 's.lot_id')
    .select([
      's.id',
      's.product_id as productId',
      'lots.expires_on as expiresOn',
      sql<string>`s.on_hand - s.reserved`.as('available'),
    ])
    .where('s.tenant_id', '=', tenantId)
    .where('s.branch_id', '=', branchId)
    .where('s.product_id', 'in', ids)
    .where('l.kind', 'in', SELLABLE_KINDS)
    .where('l.is_active', '=', true)
    .orderBy('s.id')
    .forUpdate('s')
    .execute();

  for (const line of lines) {
    const lots = balances
      .filter((b) => b.productId === line.productId)
      .map((b) => ({
        lotId: b.id,
        expiresOn: b.expiresOn ? new Date(b.expiresOn).toISOString().slice(0, 10) : null,
        availableMilli: toMilli(b.available),
      }));
    const wanted = toMilli(line.quantity);
    const { allocations, missingMilli } = allocateFefo(lots, wanted, usableFrom);
    if (missingMilli > 0) {
      throw new OrderError(
        'insufficient',
        `De ${line.name} hay ${fromMilli(wanted - missingMilli).replace(/\.?0+$/, '')} disponibles`,
      );
    }
    for (const a of allocations) {
      const qty = fromMilli(a.quantityMilli);
      await trx
        .insertInto('stock_reservations')
        .values({
          tenant_id: tenantId,
          order_id: orderId,
          balance_id: a.lotId,
          product_id: line.productId,
          quantity: qty,
        })
        .execute();
      await trx
        .updateTable('stock_balances')
        .set({ reserved: sql`reserved + ${qty}::numeric`, updated_at: now })
        .where('id', '=', a.lotId)
        .execute();
    }
  }
}

/** Retiro: cierre del día elegido + margen. Envío: el plazo para mandar el comprobante. */
export function reservationDeadline(
  order: { fulfillment: FulfillmentMode; scheduledFor: string | null },
  settings: TenantReservationSettings,
  now: Date,
): Date {
  if (order.fulfillment === 'pickup' && order.scheduledFor) {
    const deadline = pickupDeadline(order.scheduledFor, settings);
    if (deadline) return deadline;
  }
  return paymentHoldUntil(now, settings);
}

/** Estados en que un pedido tiene stock guardado (cuentan para el tope por cliente). */
export const OPEN_RESERVATION_STATUSES = [
  'confirmed',
  'payment_reported',
  'paid',
  'preparing',
  'on_the_way',
] as const;

async function assertUnderOpenLimit(trx: Trx, scope: CustomerScope, orderId: string, max: number) {
  const { open } = await trx
    .selectFrom('orders')
    .select(sql<number>`count(*)::int`.as('open'))
    .where('tenant_id', '=', scope.tenantId)
    .where('customer_id', '=', scope.customerId)
    .where('id', '<>', orderId)
    .where('status', 'in', OPEN_RESERVATION_STATUSES)
    .executeTakeFirstOrThrow();
  if (open >= max) {
    throw new OrderError(
      'too_many',
      `Ya tenés ${open} reservas abiertas: retirá o cancelá alguna antes de hacer otra`,
    );
  }
}

/**
 * Confirma el carrito (lo llama el backend al recibir el botón «Confirmar», nunca el modelo):
 * bloquea el pedido y los saldos de la sucursal, reserva FEFO sin vencidos, congela precios y
 * totales y deja el vencimiento. Si ya estaba confirmado, devuelve lo mismo (botón repetido).
 */
export async function confirmOrder(
  db: Db,
  scope: CustomerScope,
  orderId: string,
  now = new Date(),
): Promise<ConfirmedOrder> {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom('orders')
      .select([
        'id',
        'number',
        'status',
        'branch_id',
        'zone_id',
        'total',
        'reserved_until',
        'fulfillment',
        'scheduled_for',
      ])
      .where('tenant_id', '=', scope.tenantId)
      .where('customer_id', '=', scope.customerId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst();
    if (!order) throw new OrderError('not_found', 'No encontré ese pedido');
    if (order.status === 'confirmed' && order.reserved_until) {
      return {
        orderId: order.id,
        number: order.number,
        total: Number(order.total),
        reservedUntil: order.reserved_until,
        fulfillment: order.fulfillment,
        scheduledFor: order.scheduled_for,
        replayed: true,
      };
    }
    if (order.status !== 'cart') {
      throw new OrderError('not_allowed', 'Ese pedido ya no se puede confirmar; armá uno nuevo');
    }
    const cart = await checkout(trx, scope, now);
    if (cart.orderId !== order.id) throw new OrderError('not_found', 'No encontré ese pedido');
    const settings = await reservationSettings(trx, scope.tenantId);
    await assertUnderOpenLimit(trx, scope, order.id, settings.maxOpen);
    const branchId = order.branch_id ?? (await defaultBranchId(trx, scope.tenantId));

    // FEFO solo con lotes que siguen vigentes el día de retiro o entrega.
    const usableFrom = cart.scheduledFor ?? localDate(now, settings.timeZone);
    await reserveLines(trx, scope.tenantId, order.id, branchId, cart.lines, usableFrom, now);
    for (const line of cart.lines) {
      await trx
        .updateTable('order_lines')
        .set({ unit_price: line.unitPrice })
        .where('order_id', '=', order.id)
        .where('product_id', '=', line.productId)
        .execute();
    }

    const reservedUntil = reservationDeadline(cart, settings, now);
    await trx
      .updateTable('orders')
      .set({
        status: 'confirmed',
        branch_id: branchId,
        subtotal: cart.subtotal,
        delivery_fee: cart.zone?.fee ?? 0,
        total: cart.total,
        reserved_until: reservedUntil,
        confirmed_at: now,
        updated_at: now,
      })
      .where('id', '=', order.id)
      .execute();
    return {
      orderId: order.id,
      number: order.number,
      total: cart.total,
      reservedUntil,
      fulfillment: cart.fulfillment,
      scheduledFor: cart.scheduledFor,
      replayed: false,
    };
  });
}

/**
 * Libera las reservas vigentes de un pedido (dentro de la transacción que lo bloqueó); con
 * `locationId`, solo las de esa ubicación (la entrega vende ubicación por ubicación).
 */
export async function releaseReservations(
  trx: Trx,
  orderId: string,
  reason: 'cancelled' | 'expired' | 'delivered' | 'partial_pickup',
  now: Date,
  locationId?: string,
): Promise<number> {
  const rows = await trx
    .updateTable('stock_reservations')
    .set({ released_at: now, release_reason: reason })
    .where('order_id', '=', orderId)
    .where('released_at', 'is', null)
    .$if(locationId !== undefined, (q) =>
      q.where('balance_id', 'in', (eb) =>
        eb
          .selectFrom('stock_balances')
          .select('id')
          .where('location_id', '=', locationId as string),
      ),
    )
    .returning(['balance_id', 'quantity'])
    .execute();
  for (const r of [...rows].sort((a, b) => a.balance_id.localeCompare(b.balance_id))) {
    await trx
      .updateTable('stock_balances')
      .set({ reserved: sql`reserved - ${r.quantity}::numeric`, updated_at: now })
      .where('id', '=', r.balance_id)
      .execute();
  }
  return rows.length;
}

/**
 * Cambia el día de un pedido confirmado (dentro de la transacción que lo bloqueó): valida plazo
 * y horario, que ningún lote reservado venza antes y recalcula el vencimiento. Lo usan el panel
 * (Extender) y el botón del cliente.
 */
export async function rescheduleLocked(
  trx: Trx,
  tenantId: string,
  order: { id: string; fulfillment: FulfillmentMode },
  scheduledFor: string,
  now: Date,
): Promise<Date> {
  const settings = await reservationSettings(trx, tenantId);
  assertReservationDay(scheduledFor, settings, now);
  const expiring = await trx
    .selectFrom('stock_reservations as r')
    .innerJoin('stock_balances as b', 'b.id', 'r.balance_id')
    .innerJoin('lots', 'lots.id', 'b.lot_id')
    .select('r.id')
    .where('r.order_id', '=', order.id)
    .where('r.released_at', 'is', null)
    .where('lots.expires_on', '<', scheduledFor)
    .executeTakeFirst();
  if (expiring) {
    throw new OrderError(
      'not_allowed',
      'Un producto reservado vence antes de ese día: cancelá la reserva y armá una nueva',
    );
  }
  const reservedUntil =
    order.fulfillment === 'pickup'
      ? reservationDeadline({ fulfillment: 'pickup', scheduledFor }, settings, now)
      : paymentHoldUntil(now, settings);
  await trx
    .updateTable('orders')
    .set({ scheduled_for: scheduledFor, reserved_until: reservedUntil, updated_at: now })
    .where('id', '=', order.id)
    .execute();
  return reservedUntil;
}

/** Un pedido del cliente por su número (lo que ve en el chat; el modelo no ve ids). */
export async function myOrderByNumber(db: Db | Trx, scope: CustomerScope, number: number) {
  const order = await db
    .selectFrom('orders')
    .select(['id', 'number', 'status', 'fulfillment', 'scheduled_for'])
    .where('tenant_id', '=', scope.tenantId)
    .where('customer_id', '=', scope.customerId)
    .where('number', '=', number)
    .executeTakeFirst();
  if (!order) throw new OrderError('not_found', `No encontré el pedido #${number}`);
  return order;
}

/** El cliente cambia el día de su reserva (botón «Sí, cambiar»; nunca el modelo solo). */
export async function changeMyDay(
  db: Db,
  scope: CustomerScope,
  orderId: string,
  scheduledFor: string,
  now = new Date(),
): Promise<{ number: number; fulfillment: FulfillmentMode; reservedUntil: Date }> {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom('orders')
      .select(['id', 'number', 'status', 'fulfillment'])
      .where('tenant_id', '=', scope.tenantId)
      .where('customer_id', '=', scope.customerId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst();
    if (!order) throw new OrderError('not_found', 'No encontré ese pedido');
    if (order.status !== 'confirmed') {
      throw new OrderError(
        'not_allowed',
        'Ese pedido ya no se puede cambiar por acá; escribinos y lo vemos',
      );
    }
    const reservedUntil = await rescheduleLocked(trx, scope.tenantId, order, scheduledFor, now);
    return { number: order.number, fulfillment: order.fulfillment, reservedUntil };
  });
}

/** El cliente cancela su carrito o su pedido confirmado (todavía sin pagar). */
export async function cancelOrder(db: Db, scope: CustomerScope, orderId: string, now = new Date()) {
  return db.transaction().execute(async (trx) => {
    const order = await trx
      .selectFrom('orders')
      .select(['id', 'status', 'branch_id'])
      .where('tenant_id', '=', scope.tenantId)
      .where('customer_id', '=', scope.customerId)
      .where('id', '=', orderId)
      .forUpdate()
      .executeTakeFirst();
    if (!order) throw new OrderError('not_found', 'No encontré ese pedido');
    if (order.status !== 'cart' && order.status !== 'confirmed') {
      throw new OrderError('not_allowed', 'Ese pedido ya no se puede cancelar por acá');
    }
    if (order.status === 'cart') {
      // Un carrito no tiene total ni sucursal: se completan como al confirmar, porque la
      // constraint `orders_confirmed_complete` los exige fuera de `cart`. Un envío sin zona no
      // se puede cerrar así: se vacía y queda como carrito.
      const cart = await viewCart(trx, scope);
      if (cart.total === null) {
        await trx.deleteFrom('order_lines').where('order_id', '=', order.id).execute();
        return;
      }
      await trx
        .updateTable('orders')
        .set({
          status: 'cancelled',
          branch_id: order.branch_id ?? (await defaultBranchId(trx, scope.tenantId)),
          subtotal: cart.subtotal,
          delivery_fee: cart.zone?.fee ?? 0,
          total: cart.total,
          closed_at: now,
          updated_at: now,
        })
        .where('id', '=', order.id)
        .execute();
      return;
    }
    await releaseReservations(trx, order.id, 'cancelled', now);
    await trx
      .updateTable('orders')
      .set({ status: 'cancelled', closed_at: now, updated_at: now })
      .where('id', '=', order.id)
      .execute();
  });
}

/**
 * Vence las reservas pasadas de hora, **una por una** (🧯 › Base de datos: cada pedido en su
 * transacción con `for update`; si el cliente paga o cancela a la vez, bloquea la misma fila y
 * acá se vuelve a mirar el estado antes de liberar).
 */
export async function expireReservations(
  db: Db,
  now = new Date(),
  batch = 100,
  tenantId?: string,
): Promise<number> {
  const due = await db
    .selectFrom('orders')
    .select('id')
    .where('status', '=', 'confirmed')
    .where('reserved_until', '<', now)
    .$if(tenantId !== undefined, (q) => q.where('tenant_id', '=', tenantId as string))
    .orderBy('reserved_until')
    .limit(batch)
    .execute();
  let expired = 0;
  for (const { id } of due) {
    const done = await db.transaction().execute(async (trx) => {
      const order = await trx
        .selectFrom('orders')
        .select(['id', 'tenant_id', 'status', 'reserved_until'])
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (
        !order ||
        order.status !== 'confirmed' ||
        !order.reserved_until ||
        order.reserved_until >= now
      ) {
        return false;
      }
      await releaseReservations(trx, order.id, 'expired', now);
      await trx
        .updateTable('orders')
        .set({ status: 'expired', closed_at: now, updated_at: now })
        .where('id', '=', order.id)
        .execute();
      // El worker le avisa al cliente (bandeja de salida de `order_events`).
      await trx
        .insertInto('order_events')
        .values({ tenant_id: order.tenant_id, order_id: order.id, status: 'expired' })
        .execute();
      return true;
    });
    if (done) expired += 1;
  }
  return expired;
}

export async function myOrders(db: Db, scope: CustomerScope, limit = 5) {
  const rows = await db
    .selectFrom('orders')
    .select([
      'id',
      'number',
      'status',
      sql<number | null>`total::float8`.as('total'),
      'reserved_until as reservedUntil',
      'created_at as createdAt',
    ])
    .where('tenant_id', '=', scope.tenantId)
    .where('customer_id', '=', scope.customerId)
    .where('status', '<>', 'cart')
    .orderBy('created_at', 'desc')
    .limit(limit)
    .execute();
  return rows as (Omit<(typeof rows)[number], 'status'> & { status: OrderStatus })[];
}
