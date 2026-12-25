import {
  demoCatalogQuerySchema,
  type DemoCatalogItem,
  type DemoCatalogResponse,
} from '@fasttrack/shared';
import { Router } from 'express';
import { sql } from 'kysely';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { byIp, rateLimit } from '../../http/rate-limit.js';
import { requireDemoInvite } from './invites.js';
import { searchProducts } from '../catalog/queries.js';

const MINUTE = 60_000;

type Found = Awaited<ReturnType<typeof searchProducts>>['items'][number];

/** Lo que ve el cliente de un producto: nada de stock, costos, códigos ni proveedores. */
export function toCatalogItem(p: Found): DemoCatalogItem | null {
  if (p.price === null) return null;
  return {
    id: p.id,
    name: p.name,
    brand: p.brandName,
    category: p.categoryName,
    unit: p.unit,
    price: p.price,
  };
}

/** Productos activos con precio del negocio de la demo, con la misma búsqueda que usa el bot. */
export async function demoCatalog(
  db: Db,
  tenantSlug: string,
  input: unknown,
): Promise<DemoCatalogResponse> {
  const query = demoCatalogQuerySchema.parse(input);
  const tenant = await db
    .selectFrom('tenants')
    .select('id')
    .where('slug', '=', tenantSlug)
    .executeTakeFirst();
  if (!tenant) throw new AppError(503, 'not_configured', 'La demo no está disponible');
  const page = await searchProducts(db, tenant.id, {
    ...(query.q ? { q: query.q } : {}),
    ...(query.categoryId ? { categoryId: query.categoryId } : {}),
    active: 'true',
    page: query.page,
    pageSize: query.pageSize,
  });
  // Solo las categorías que tienen algún producto activo.
  const categories = await db
    .selectFrom('categories as c')
    .select(['c.id', 'c.name'])
    .where('c.tenant_id', '=', tenant.id)
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom('products as p')
          .select(sql.lit(1).as('one'))
          .whereRef('p.category_id', '=', 'c.id')
          .where('p.is_active', '=', true),
      ),
    )
    .orderBy('c.name')
    .execute();
  return {
    items: page.items.map(toCatalogItem).filter((i) => i !== null),
    total: page.total,
    page: query.page,
    pageSize: query.pageSize,
    categories,
  };
}

/** `GET /v1/demo/catalog`, sin sesión: anda aunque el bot no tenga IA configurada. */
export function demoCatalogRoutes(db: Db, tenantSlug: string | undefined): Router {
  const router = Router();
  router.get(
    '/',
    rateLimit('demo-catalog-ip', { limit: 60, windowMs: MINUTE }, byIp),
    requireDemoInvite(db, tenantSlug),
    async (req, res) => {
      if (!tenantSlug) throw new AppError(503, 'not_configured', 'La demo no está disponible');
      const body = await demoCatalog(db, tenantSlug, req.query);
      // Privada: depende del código de invitación, ningún caché compartido la guarda.
      res.set('Cache-Control', 'private, max-age=60').json(body);
    },
  );
  return router;
}
