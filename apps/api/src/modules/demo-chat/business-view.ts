import { demoBusinessViewQuerySchema, type DemoBusinessView } from '@fasttrack/shared';
import { Router } from 'express';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { requireDemoInvite } from './invites.js';
import { WEB_CUSTOMER_PREFIX } from './service.js';

const MINUTE = 60_000;
const MAX_ORDERS = 20;

// Vista doble de la demo: el lado del negocio, de solo lectura y solo de la sesión del chat (el
// cliente `web:<sesión>`). Nunca muestra pedidos ni datos de otros visitantes: el id de sesión lo
// genera la pestaña y no se publica en ningún lado.

/** Los pedidos de la sesión (también el carrito que está armando) y el stock de sus productos. */
export async function demoBusinessView(
  db: Db,
  tenantSlug: string,
  input: unknown,
): Promise<DemoBusinessView> {
  const { sessionId } = demoBusinessViewQuerySchema.parse(input);
  const customer = await db
    .selectFrom('customers as c')
    .innerJoin('tenants as t', 't.id', 'c.tenant_id')
    .select(['c.id', 'c.tenant_id as tenantId'])
    .where('t.slug', '=', tenantSlug)
    .where('c.external_id', '=', `${WEB_CUSTOMER_PREFIX}${sessionId}`)
    .executeTakeFirst();
  if (!customer) return { orders: [], stock: [] };

  const orders = await db
    .selectFrom('orders as o')
    .leftJoin('delivery_zones as z', 'z.id', 'o.zone_id')
    .select([
      'o.id',
      'o.number',
      'o.status',
      'o.fulfillment',
      'o.scheduled_for as scheduledFor',
      'o.reserved_until as reservedUntil',
      sql<number | null>`o.total::float8`.as('total'),
      'z.name as zone',
      'o.updated_at as updatedAt',
      sql<{ productId: string; product: string; quantity: number }[]>`(
        select coalesce(json_agg(json_build_object(
          'productId', l.product_id, 'product', p.name, 'quantity', l.quantity::float8
        ) order by p.name), '[]'::json)
        from order_lines l join products p on p.id = l.product_id where l.order_id = o.id)`.as(
        'lines',
      ),
    ])
    .where('o.tenant_id', '=', customer.tenantId)
    .where('o.customer_id', '=', customer.id)
    .orderBy('o.created_at', 'desc')
    .limit(MAX_ORDERS)
    .execute();
  // Un carrito vacío no es nada para el negocio.
  const shown = orders.filter((o) => o.status !== 'cart' || o.lines.length > 0);

  const productIds = [...new Set(shown.flatMap((o) => o.lines.map((l) => l.productId)))];
  const stock = productIds.length
    ? await db
        .selectFrom('products as p')
        .leftJoin('stock_balances as b', (j) =>
          j.onRef('b.product_id', '=', 'p.id').onRef('b.tenant_id', '=', 'p.tenant_id'),
        )
        .select([
          'p.id as productId',
          'p.name as product',
          'p.unit',
          sql<number>`coalesce(sum(b.on_hand), 0)::float8`.as('onHand'),
          sql<number>`coalesce(sum(b.reserved), 0)::float8`.as('reserved'),
        ])
        .where('p.tenant_id', '=', customer.tenantId)
        .where('p.id', 'in', productIds)
        .groupBy(['p.id', 'p.name', 'p.unit'])
        .orderBy('p.name')
        .execute()
    : [];

  return {
    orders: shown,
    stock: stock.map((s) => ({ ...s, available: Math.max(0, s.onHand - s.reserved) })),
  };
}

/** `GET /v1/demo/business-view?sessionId=…`, sin login; el panel lo consulta cada 3 s. */
export function demoBusinessViewRoutes(db: Db, tenantSlug: string | undefined): Router {
  const router = Router();
  router.get(
    '/',
    rateLimit('demo-business-ip', { limit: 120, windowMs: MINUTE }, byIp),
    requireDemoInvite(db, tenantSlug),
    async (req, res) => {
      if (!tenantSlug) throw new AppError(503, 'not_configured', 'La demo no está disponible');
      const body = await demoBusinessView(db, tenantSlug, req.query);
      res.set('Cache-Control', 'no-store').json(body);
    },
  );
  return router;
}
