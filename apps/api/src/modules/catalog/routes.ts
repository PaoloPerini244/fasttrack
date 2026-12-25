import {
  barcodeInputSchema,
  can,
  categoryInputSchema,
  categoryPatchSchema,
  classifyBarcode,
  importRequestSchema,
  namedInputSchema,
  namedPatchSchema,
  parseImportCsv,
  priceInputSchema,
  priceListInputSchema,
  priceListPatchSchema,
  productInputSchema,
  productPatchSchema,
  productQuerySchema,
  supplierInputSchema,
  supplierPatchSchema,
  supplierProductInputSchema,
  synonymInputSchema,
  type ImportIssue,
} from '@fasttrack/shared';
import { Router, type Request } from 'express';
import { sql } from 'kysely';
import { z } from 'zod';
import type { Db } from '../../db/index.js';
import { AppError } from '../../http/errors.js';
import { audit } from '../audit.js';
import { authOf, clientIp, requireAuth, requirePermission } from '../auth/middleware.js';
import type { Auth } from '../auth/sessions.js';
import { idParam } from '../params.js';
import { productsWithStock } from '../inventory/service.js';
import { importCatalog, importConflicts } from './import.js';
import { findProduct, lookupCode, productDetail, searchProducts } from './queries.js';

export const CATALOG_IMPORT_PATH = '/v1/catalog/import';

const brandColumns = ['id', 'name', 'is_active as isActive'] as const;
const categoryColumns = [...brandColumns, 'parent_id as parentId'] as const;
const supplierColumns = [...brandColumns, 'tax_id as taxId', 'phone', 'email', 'notes'] as const;
const priceListColumns = [...brandColumns, 'code', 'is_default as isDefault'] as const;

/** 422 con los errores por línea del CSV (mismo formato que los de validación). */
function importError(issues: ImportIssue[]): AppError {
  return new AppError(
    422,
    'validation_error',
    issues.length === 1 ? 'El archivo tiene 1 error' : `El archivo tiene ${issues.length} errores`,
    issues.map((i) => ({ path: `Línea ${i.line}`, message: i.message })),
  );
}

/** Catálogo: productos, categorías, marcas, proveedores, listas de precios e importación CSV. */
export function catalogRoutes(db: Db): Router {
  const router = Router();
  router.use(requireAuth(db));
  const read = requirePermission('catalog.read');
  const manage = requirePermission('catalog.manage');

  const log = (req: Request, auth: Auth, action: string, entityId: string, data: object) =>
    audit(db, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action,
      entity: action.split('.')[0] ?? action,
      entityId,
      data: data as Record<string, unknown>,
      ip: clientIp(req),
    });

  async function assertProduct(auth: Auth, rawId: unknown): Promise<string> {
    const id = idParam(rawId, 'el producto');
    const found = await db
      .selectFrom('products')
      .select('id')
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!found) throw new AppError(404, 'not_found', 'No existe el producto');
    return id;
  }

  // ── Marcas ────────────────────────────────────────────────────────────────
  router.get('/brands', read, async (_req, res) => {
    const auth = authOf(res);
    res.json(
      await db
        .selectFrom('brands')
        .select(brandColumns)
        .where('tenant_id', '=', auth.tenantId)
        .orderBy('name')
        .execute(),
    );
  });
  router.post('/brands', manage, async (req, res) => {
    const auth = authOf(res);
    const input = namedInputSchema.parse(req.body);
    const row = await db
      .insertInto('brands')
      .values({ tenant_id: auth.tenantId, name: input.name, is_active: input.isActive })
      .returning(brandColumns)
      .executeTakeFirstOrThrow();
    await log(req, auth, 'brand.create', row.id, input);
    res.status(201).json(row);
  });
  router.patch('/brands/:id', manage, async (req, res) => {
    const auth = authOf(res);
    const id = idParam(req.params.id, 'la marca');
    const input = namedPatchSchema.parse(req.body);
    const row = await db
      .updateTable('brands')
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.isActive !== undefined && { is_active: input.isActive }),
        updated_at: new Date(),
      })
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', id)
      .returning(brandColumns)
      .executeTakeFirst();
    if (!row) throw new AppError(404, 'not_found', 'No existe la marca');
    await log(req, auth, 'brand.update', id, input);
    res.json(row);
  });

  // ── Categorías (árbol) ────────────────────────────────────────────────────
  router.get('/categories', read, async (_req, res) => {
    const auth = authOf(res);
    res.json(
      await db
        .selectFrom('categories')
        .select(categoryColumns)
        .where('tenant_id', '=', auth.tenantId)
        .orderBy('name')
        .execute(),
    );
  });
  router.post('/categories', manage, async (req, res) => {
    const auth = authOf(res);
    const input = categoryInputSchema.parse(req.body);
    const row = await db
      .insertInto('categories')
      .values({
        tenant_id: auth.tenantId,
        name: input.name,
        parent_id: input.parentId,
        is_active: input.isActive,
      })
      .returning(categoryColumns)
      .executeTakeFirstOrThrow();
    await log(req, auth, 'category.create', row.id, input);
    res.status(201).json(row);
  });
  router.patch('/categories/:id', manage, async (req, res) => {
    const auth = authOf(res);
    const id = idParam(req.params.id, 'la categoría');
    const input = categoryPatchSchema.parse(req.body);
    if (input.parentId) {
      // El nuevo padre no puede ser la categoría ni una de sus descendientes.
      const loop = await sql<{ id: string }>`
        with recursive tree as (
          select id from categories where tenant_id = ${auth.tenantId} and id = ${id}
          union all
          select c.id from categories c join tree t on c.parent_id = t.id
          where c.tenant_id = ${auth.tenantId}
        )
        select id from tree where id = ${input.parentId}
      `.execute(db);
      if (loop.rows.length > 0) {
        throw new AppError(422, 'validation_error', 'Una categoría no puede colgar de sí misma');
      }
    }
    const row = await db
      .updateTable('categories')
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.parentId !== undefined && { parent_id: input.parentId }),
        ...(input.isActive !== undefined && { is_active: input.isActive }),
        updated_at: new Date(),
      })
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', id)
      .returning(categoryColumns)
      .executeTakeFirst();
    if (!row) throw new AppError(404, 'not_found', 'No existe la categoría');
    await log(req, auth, 'category.update', id, input);
    res.json(row);
  });

  // ── Proveedores ───────────────────────────────────────────────────────────
  router.get('/suppliers', read, async (_req, res) => {
    const auth = authOf(res);
    res.json(
      await db
        .selectFrom('suppliers')
        .select(supplierColumns)
        .where('tenant_id', '=', auth.tenantId)
        .orderBy('name')
        .execute(),
    );
  });
  router.post('/suppliers', manage, async (req, res) => {
    const auth = authOf(res);
    const input = supplierInputSchema.parse(req.body);
    const row = await db
      .insertInto('suppliers')
      .values({
        tenant_id: auth.tenantId,
        name: input.name,
        tax_id: input.taxId,
        phone: input.phone,
        email: input.email,
        notes: input.notes,
        is_active: input.isActive,
      })
      .returning(supplierColumns)
      .executeTakeFirstOrThrow();
    await log(req, auth, 'supplier.create', row.id, input);
    res.status(201).json(row);
  });
  router.patch('/suppliers/:id', manage, async (req, res) => {
    const auth = authOf(res);
    const id = idParam(req.params.id, 'el proveedor');
    const input = supplierPatchSchema.parse(req.body);
    const row = await db
      .updateTable('suppliers')
      .set({
        ...(input.name !== undefined && { name: input.name }),
        ...(input.taxId !== undefined && { tax_id: input.taxId }),
        ...(input.phone !== undefined && { phone: input.phone }),
        ...(input.email !== undefined && { email: input.email }),
        ...(input.notes !== undefined && { notes: input.notes }),
        ...(input.isActive !== undefined && { is_active: input.isActive }),
        updated_at: new Date(),
      })
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', id)
      .returning(supplierColumns)
      .executeTakeFirst();
    if (!row) throw new AppError(404, 'not_found', 'No existe el proveedor');
    await log(req, auth, 'supplier.update', id, input);
    res.json(row);
  });

  // ── Listas de precios ─────────────────────────────────────────────────────
  router.get('/price-lists', read, async (_req, res) => {
    const auth = authOf(res);
    res.json(
      await db
        .selectFrom('price_lists')
        .select(priceListColumns)
        .where('tenant_id', '=', auth.tenantId)
        .orderBy('code')
        .execute(),
    );
  });
  const pricesManage = requirePermission('prices.manage');
  /** Marcar una lista por defecto desmarca la anterior (hay un índice único parcial). */
  async function clearDefault(trx: Db, tenantId: string) {
    await trx
      .updateTable('price_lists')
      .set({ is_default: false, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('is_default', '=', true)
      .execute();
  }
  router.post('/price-lists', pricesManage, async (req, res) => {
    const auth = authOf(res);
    const input = priceListInputSchema.parse(req.body);
    const row = await db.transaction().execute(async (trx) => {
      if (input.isDefault) await clearDefault(trx, auth.tenantId);
      return trx
        .insertInto('price_lists')
        .values({
          tenant_id: auth.tenantId,
          code: input.code,
          name: input.name,
          is_default: input.isDefault,
          is_active: input.isActive,
        })
        .returning(priceListColumns)
        .executeTakeFirstOrThrow();
    });
    await log(req, auth, 'price_list.create', row.id, input);
    res.status(201).json(row);
  });
  router.patch('/price-lists/:id', pricesManage, async (req, res) => {
    const auth = authOf(res);
    const id = idParam(req.params.id, 'la lista de precios');
    const input = priceListPatchSchema.parse(req.body);
    const row = await db.transaction().execute(async (trx) => {
      if (input.isDefault) await clearDefault(trx, auth.tenantId);
      const updated = await trx
        .updateTable('price_lists')
        .set({
          ...(input.code !== undefined && { code: input.code }),
          ...(input.name !== undefined && { name: input.name }),
          ...(input.isDefault !== undefined && { is_default: input.isDefault }),
          ...(input.isActive !== undefined && { is_active: input.isActive }),
          updated_at: new Date(),
        })
        .where('tenant_id', '=', auth.tenantId)
        .where('id', '=', id)
        .returning(priceListColumns)
        .executeTakeFirst();
      // Adentro: si no existe, tampoco se desmarca la que estaba por defecto.
      if (!updated) throw new AppError(404, 'not_found', 'No existe la lista de precios');
      return updated;
    });
    await log(req, auth, 'price_list.update', id, input);
    res.json(row);
  });

  // ── Productos ─────────────────────────────────────────────────────────────
  router.get('/products', read, async (req, res) => {
    const auth = authOf(res);
    const query = productQuerySchema.parse(req.query);
    res.json(await searchProducts(db, auth.tenantId, query));
  });

  router.get('/lookup', read, async (req, res) => {
    const auth = authOf(res);
    const code = z.string().min(1).max(120).parse(req.query.code);
    const found = await lookupCode(db, auth.tenantId, code);
    if (!found)
      throw new AppError(404, 'not_found', `No hay ningún producto con el código ${code.trim()}`);
    res.json(found);
  });

  router.get('/products/:id', read, async (req, res) => {
    const auth = authOf(res);
    const product = await findProduct(db, auth.tenantId, idParam(req.params.id, 'el producto'));
    if (!product) throw new AppError(404, 'not_found', 'No existe el producto');
    res.json(await productDetail(db, auth.tenantId, product));
  });

  router.post('/products', manage, async (req, res) => {
    const auth = authOf(res);
    const input = productInputSchema.parse(req.body);
    const row = await db
      .insertInto('products')
      .values({
        tenant_id: auth.tenantId,
        sku: input.sku,
        name: input.name,
        description: input.description,
        category_id: input.categoryId,
        brand_id: input.brandId,
        unit: input.unit,
        is_weighable: input.isWeighable,
        plu: input.plu,
        vat_rate: input.vatRate,
        tracks_lots: input.tracksLots,
        tracks_expiry: input.tracksExpiry,
        is_active: input.isActive,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await log(req, auth, 'product.create', row.id, input);
    res.status(201).json(await findProduct(db, auth.tenantId, row.id));
  });

  router.patch('/products/:id', manage, async (req, res) => {
    const auth = authOf(res);
    const id = await assertProduct(auth, req.params.id);
    const input = productPatchSchema.parse(req.body);
    await db.transaction().execute(async (trx) => {
      if (
        input.unit !== undefined ||
        input.tracksLots !== undefined ||
        input.tracksExpiry !== undefined
      ) {
        // Bloqueado: un movimiento en curso termina antes de mirar el saldo.
        const current = await trx
          .selectFrom('products')
          .select(['unit', 'tracks_lots', 'tracks_expiry'])
          .where('tenant_id', '=', auth.tenantId)
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirstOrThrow();
        const byLot = current.tracks_lots || current.tracks_expiry;
        const nextByLot =
          (input.tracksLots ?? current.tracks_lots) ||
          (input.tracksExpiry ?? current.tracks_expiry);
        const unitChanges = input.unit !== undefined && input.unit !== current.unit;
        if (
          (unitChanges || byLot !== nextByLot) &&
          (await productsWithStock(trx, auth.tenantId, [id])).has(id)
        ) {
          throw new AppError(
            409,
            'conflict',
            unitChanges
              ? 'Tiene stock o reservas: dejá el saldo en 0 antes de cambiar la unidad'
              : 'Tiene stock o reservas: dejá el saldo en 0 antes de cambiar el control de lotes o vencimientos',
          );
        }
      }
      await trx
        .updateTable('products')
        .set({
          ...(input.sku !== undefined && { sku: input.sku }),
          ...(input.name !== undefined && { name: input.name }),
          ...(input.description !== undefined && { description: input.description }),
          ...(input.categoryId !== undefined && { category_id: input.categoryId }),
          ...(input.brandId !== undefined && { brand_id: input.brandId }),
          ...(input.unit !== undefined && { unit: input.unit }),
          ...(input.isWeighable !== undefined && { is_weighable: input.isWeighable }),
          ...(input.plu !== undefined && { plu: input.plu }),
          ...(input.vatRate !== undefined && { vat_rate: input.vatRate }),
          ...(input.tracksLots !== undefined && { tracks_lots: input.tracksLots }),
          ...(input.tracksExpiry !== undefined && { tracks_expiry: input.tracksExpiry }),
          ...(input.isActive !== undefined && { is_active: input.isActive }),
          updated_at: new Date(),
        })
        .where('tenant_id', '=', auth.tenantId)
        .where('id', '=', id)
        .execute();
    });
    await log(req, auth, 'product.update', id, input);
    res.json(await findProduct(db, auth.tenantId, id));
  });

  router.post('/products/:id/barcodes', manage, async (req, res) => {
    const auth = authOf(res);
    const productId = await assertProduct(auth, req.params.id);
    const input = barcodeInputSchema.parse(req.body);
    const kind = classifyBarcode(input.code);
    if ('error' in kind) throw new AppError(422, 'validation_error', kind.error);
    const row = await db
      .insertInto('product_barcodes')
      .values({
        tenant_id: auth.tenantId,
        product_id: productId,
        code: input.code,
        kind: kind.kind,
        factor: input.factor,
      })
      .returning(['id', 'code', 'kind', sql<number>`factor::float8`.as('factor')])
      .executeTakeFirstOrThrow();
    await log(req, auth, 'product.barcode_add', productId, input);
    res.status(201).json(row);
  });

  router.delete('/barcodes/:id', manage, async (req, res) => {
    const auth = authOf(res);
    const row = await db
      .deleteFrom('product_barcodes')
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', idParam(req.params.id, 'el código'))
      .returning(['product_id', 'code'])
      .executeTakeFirst();
    if (!row) throw new AppError(404, 'not_found', 'No existe el código');
    await log(req, auth, 'product.barcode_remove', row.product_id, { code: row.code });
    res.status(204).end();
  });

  router.post('/products/:id/synonyms', manage, async (req, res) => {
    const auth = authOf(res);
    const productId = await assertProduct(auth, req.params.id);
    const input = synonymInputSchema.parse(req.body);
    const row = await db
      .insertInto('product_synonyms')
      .values({ tenant_id: auth.tenantId, product_id: productId, term: input.term })
      .returning(['id', 'term'])
      .executeTakeFirstOrThrow();
    await log(req, auth, 'product.synonym_add', productId, input);
    res.status(201).json(row);
  });

  router.delete('/synonyms/:id', manage, async (req, res) => {
    const auth = authOf(res);
    const row = await db
      .deleteFrom('product_synonyms')
      .where('tenant_id', '=', auth.tenantId)
      .where('id', '=', idParam(req.params.id, 'el sinónimo'))
      .returning(['product_id', 'term'])
      .executeTakeFirst();
    if (!row) throw new AppError(404, 'not_found', 'No existe el sinónimo');
    await log(req, auth, 'product.synonym_remove', row.product_id, { term: row.term });
    res.status(204).end();
  });

  // Un precio nuevo cierra el vigente en esa lista y, si hay uno programado después, rige hasta él.
  router.post('/products/:id/prices', pricesManage, async (req, res) => {
    const auth = authOf(res);
    const productId = await assertProduct(auth, req.params.id);
    const input = priceInputSchema.parse(req.body);
    const row = await db.transaction().execute(async (trx) => {
      // Bloquea el producto: dos cambios de precio simultáneos se ordenan en vez de chocar.
      await trx
        .selectFrom('products')
        .select('id')
        .where('tenant_id', '=', auth.tenantId)
        .where('id', '=', productId)
        .forUpdate()
        .execute();
      const from =
        input.validFrom ??
        (await sql<{ now: Date }>`select now()`.execute(trx)).rows[0]?.now ??
        new Date();
      const scope = trx
        .selectFrom('prices')
        .where('tenant_id', '=', auth.tenantId)
        .where('price_list_id', '=', input.priceListId)
        .where('product_id', '=', productId);
      const next = await scope
        .select('valid_from')
        .where('valid_from', '>', from)
        .orderBy('valid_from')
        .executeTakeFirst();
      await trx
        .updateTable('prices')
        .set({ valid_to: from })
        .where('tenant_id', '=', auth.tenantId)
        .where('price_list_id', '=', input.priceListId)
        .where('product_id', '=', productId)
        .where('valid_from', '<', from)
        .where((eb) => eb.or([eb('valid_to', 'is', null), eb('valid_to', '>', from)]))
        .execute();
      return trx
        .insertInto('prices')
        .values({
          tenant_id: auth.tenantId,
          price_list_id: input.priceListId,
          product_id: productId,
          price: input.price,
          valid_from: from,
          valid_to: next?.valid_from ?? null,
          created_by: auth.userId,
        })
        .returning([
          'id',
          'price_list_id as priceListId',
          sql<number>`price::float8`.as('price'),
          'valid_from as validFrom',
          'valid_to as validTo',
        ])
        .executeTakeFirstOrThrow();
    });
    await log(req, auth, 'product.price_set', productId, input);
    res.status(201).json(row);
  });

  router.put('/products/:id/suppliers/:supplierId', manage, async (req, res) => {
    const auth = authOf(res);
    const productId = await assertProduct(auth, req.params.id);
    const supplierId = idParam(req.params.supplierId, 'el proveedor');
    const input = supplierProductInputSchema.parse(req.body);
    const values = {
      supplier_code: input.supplierCode,
      last_cost: input.lastCost,
      purchase_factor: input.purchaseFactor,
    };
    await db
      .insertInto('supplier_products')
      .values({
        tenant_id: auth.tenantId,
        supplier_id: supplierId,
        product_id: productId,
        ...values,
      })
      .onConflict((oc) =>
        oc
          .columns(['tenant_id', 'supplier_id', 'product_id'])
          .doUpdateSet({ ...values, updated_at: new Date() }),
      )
      .execute();
    await log(req, auth, 'product.supplier_set', productId, { supplierId, ...input });
    res.status(204).end();
  });

  // Proveedor principal: uno por producto; marcar uno desmarca el anterior.
  router.put('/products/:id/suppliers/:supplierId/preferred', manage, async (req, res) => {
    const auth = authOf(res);
    const productId = await assertProduct(auth, req.params.id);
    const supplierId = idParam(req.params.supplierId, 'el proveedor');
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('supplier_products')
        .set({ is_preferred: false })
        .where('tenant_id', '=', auth.tenantId)
        .where('product_id', '=', productId)
        .where('is_preferred', '=', true)
        .where('supplier_id', '<>', supplierId)
        .execute();
      const linked = await trx
        .updateTable('supplier_products')
        .set({ is_preferred: true })
        .where('tenant_id', '=', auth.tenantId)
        .where('product_id', '=', productId)
        .where('supplier_id', '=', supplierId)
        .executeTakeFirst();
      // Dentro de la transacción: si no estaba asociado, no se desmarca el anterior.
      if (linked.numUpdatedRows === 0n)
        throw new AppError(404, 'not_found', 'Ese proveedor no está asociado al producto');
    });
    await log(req, auth, 'product.supplier_preferred', productId, { supplierId });
    res.status(204).end();
  });

  router.delete('/products/:id/suppliers/:supplierId', manage, async (req, res) => {
    const auth = authOf(res);
    const productId = await assertProduct(auth, req.params.id);
    const supplierId = idParam(req.params.supplierId, 'el proveedor');
    await db
      .deleteFrom('supplier_products')
      .where('tenant_id', '=', auth.tenantId)
      .where('product_id', '=', productId)
      .where('supplier_id', '=', supplierId)
      .execute();
    await log(req, auth, 'product.supplier_remove', productId, { supplierId });
    res.status(204).end();
  });

  // ── Importación CSV (todo o nada) ─────────────────────────────────────────
  router.post('/import', manage, async (req, res) => {
    const auth = authOf(res);
    const { csv } = importRequestSchema.parse(req.body);
    const { rows, issues, columns } = parseImportCsv(csv);
    if (issues.length > 0) throw importError(issues);
    if (rows.some((r) => r.price !== null) && !can(auth.role, 'prices.manage')) {
      throw new AppError(
        403,
        'forbidden',
        'Tu rol no puede cambiar precios: sacá la columna precio',
      );
    }
    const conflicts = await importConflicts(db, auth.tenantId, rows);
    if (conflicts.length > 0) throw importError(conflicts);
    const result = await db.transaction().execute(async (trx) => {
      const r = await importCatalog(trx, auth.tenantId, auth.userId, rows, columns);
      await audit(trx, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'catalog.import',
        entity: 'catalog',
        data: { rows: rows.length, ...r },
        ip: clientIp(req),
      });
      return r;
    });
    res.json(result);
  });

  return router;
}
