/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-assignment -- cuerpos de supertest */
// Hito 3 · Terminado cuando: se carga un catálogo de ejemplo (300 productos) por CSV y se encuentra
// un producto por nombre con errores de tipeo y por código. Corre en el CI (nunca contra Neon).
import { gs1CheckDigit } from '@fasttrack/shared';
import { readFileSync } from 'node:fs';
import { pino } from 'pino';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createApp } from '../../src/http/app.js';
import { hashPassword } from '../../src/modules/auth/passwords.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const app = createApp({ db, logger: pino({ level: 'silent' }) });
const run = Date.now().toString(36);
const PASSWORD = 'una clave bien larga';
const csv = readFileSync(new URL('../../fixtures/catalogo-ejemplo.csv', import.meta.url), 'utf8');
let duenio: ReturnType<typeof request.agent>;
let lector: ReturnType<typeof request.agent>;

async function userWithRole(tenantId: string, role: 'owner' | 'viewer') {
  const email = `${role}-${run}@test.local`;
  const user = await owner
    .insertInto('users')
    .values({ email, name: role, password_hash: await hashPassword(PASSWORD) })
    .returning('id')
    .executeTakeFirstOrThrow();
  await owner
    .insertInto('memberships')
    .values({ tenant_id: tenantId, user_id: user.id, role, branch_id: null })
    .execute();
  const agent = request.agent(app);
  await agent.post('/v1/auth/login').send({ email, password: PASSWORD }).expect(200);
  return agent;
}

const search = (q: string) =>
  duenio.get('/v1/catalog/products').query({ q, pageSize: 5 }).expect(200);

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  const tenant = await owner
    .insertInto('tenants')
    .values({ name: 'Catálogo', slug: `catalogo-${run}` })
    .returning('id')
    .executeTakeFirstOrThrow();
  duenio = await userWithRole(tenant.id, 'owner');
  lector = await userWithRole(tenant.id, 'viewer');
});

afterAll(async () => {
  await Promise.all([owner.destroy(), db.destroy()]);
});

describe('catálogo', () => {
  it('carga el catálogo de ejemplo de 300 productos por CSV', async () => {
    const res = await duenio.post('/v1/catalog/import').send({ csv }).expect(200);
    expect(res.body).toEqual({ created: 300, updated: 0, prices: 300 });
    const all = await duenio.get('/v1/catalog/products').query({ pageSize: 1 }).expect(200);
    expect(all.body.total).toBe(300);
  });

  it('volver a importar el mismo archivo no duplica ni cambia precios', async () => {
    const res = await duenio.post('/v1/catalog/import').send({ csv }).expect(200);
    expect(res.body).toEqual({ created: 0, updated: 300, prices: 0 });
  });

  it('encuentra por nombre con errores de tipeo y sin acentos', async () => {
    expect((await search('fernte branka')).body.items[0].name).toMatch(/^Fernet Branca/);
    expect((await search('galletitas orio')).body.items[0].name).toMatch(/^Galletitas Oreo/);
    expect((await search('yerva playadito')).body.items[0].name).toMatch(/^Yerba Mate Playadito/);
    expect((await search('jamon cosido')).body.items[0].name).toBe('Jamón Cocido x kg');
    expect((await search('fernte branka')).body.matchedBy).toBe('name');
  });

  it('entiende el tamaño escrito de muchas formas y elige la presentación más cercana', async () => {
    for (const q of ['coca de 2 litros', 'cocacola 2l', 'coca cola 2 lts']) {
      const { body } = await search(q);
      expect(body.items[0].name, q).toBe('Gaseosa Coca-Cola Original 2,25 l');
      expect(body.matchedBy).toBe('name');
    }
    expect((await search('coca sin azucar 500cc')).body.items[0].name).toBe(
      'Gaseosa Coca-Cola Sin Azúcar 500 ml',
    );
  });

  it('encuentra por sinónimo', async () => {
    expect((await search('birra')).body.items[0].name).toMatch(/^Cerveza Quilmes/);
  });

  it('encuentra por código de barras, por SKU y por PLU', async () => {
    const byCode = await search('7790000000027');
    expect(byCode.body).toMatchObject({ matchedBy: 'code', total: 1 });
    expect(byCode.body.items[0].name).toBe('Fernet Branca 750 ml');
    expect((await search('beb-0001')).body.items[0].name).toBe('Fernet Branca 450 ml');
    expect((await search('100')).body.items[0].name).toBe('Queso de Máquina x kg');
  });

  it('el escáner lee la presentación (factor) y la etiqueta de balanza (kilos)', async () => {
    const box = await duenio.get('/v1/catalog/lookup').query({ code: '7790000500015' }).expect(200);
    expect(box.body).toMatchObject({ matchedBy: 'barcode', quantity: 6 });
    expect(box.body.product.name).toBe('Fernet Branca 450 ml');

    const body = '200010000750'; // PLU 100, 750 g
    const label = body + String(gs1CheckDigit(body));
    const scale = await duenio.get('/v1/catalog/lookup').query({ code: label }).expect(200);
    expect(scale.body).toMatchObject({ matchedBy: 'scale', quantity: 0.75 });
    expect(scale.body.product.name).toBe('Queso de Máquina x kg');

    await duenio.get('/v1/catalog/lookup').query({ code: '7790000999999' }).expect(404);
  });

  it('un CSV con errores no importa nada y dice la línea de cada error', async () => {
    const bad =
      'sku;nombre;codigos\nNUEVO-1;Nuevo;\nNUEVO-2;Otro;7790000000027\nNUEVO-3;Malo;7790000000028\n';
    const res = await duenio.post('/v1/catalog/import').send({ csv: bad }).expect(422);
    expect(res.body.error.issues).toEqual([
      { path: 'Línea 4', message: 'Código 7790000000028: El dígito verificador no coincide' },
    ]);
    const conflict = await duenio
      .post('/v1/catalog/import')
      .send({ csv: 'sku;nombre;codigos\nNUEVO-2;Otro;7790000000027\n' })
      .expect(422);
    expect(conflict.body.error.issues[0].message).toBe('El código 7790000000027 ya es de BEB-0002');
    expect((await search('NUEVO-1')).body.total).toBe(0);
  });

  it('un precio nuevo cierra el vigente y no se superpone', async () => {
    const product = (await search('7790000000027')).body.items[0];
    const lists = await duenio.get('/v1/catalog/price-lists').expect(200);
    const priceListId = lists.body.find((l: { isDefault: boolean }) => l.isDefault).id;
    await duenio
      .post(`/v1/catalog/products/${product.id}/prices`)
      .send({ priceListId, price: 15000 })
      .expect(201);
    const detail = await duenio.get(`/v1/catalog/products/${product.id}`).expect(200);
    expect(detail.body.price).toBe(15000);
    expect(detail.body.prices).toHaveLength(2);
    expect(detail.body.prices[1].validTo).not.toBeNull();
  });

  it('el proveedor principal es uno solo por producto', async () => {
    const page = await search('fernet');
    const productId = page.body.items[0].id as string;
    const supplier = async (name: string) =>
      (
        await duenio
          .post('/v1/catalog/suppliers')
          .send({ name: `${name} ${run}` })
          .expect(201)
      ).body.id as string;
    const [uno, otro, suelto] = [
      await supplier('Uno'),
      await supplier('Otro'),
      await supplier('Suelto'),
    ];
    for (const id of [uno, otro])
      await duenio.put(`/v1/catalog/products/${productId}/suppliers/${id}`).send({}).expect(204);
    const preferred = async (): Promise<string[]> => {
      const res = await duenio.get(`/v1/catalog/products/${productId}`).expect(200);
      const suppliers = res.body.suppliers as { supplierId: string; isPreferred: boolean }[];
      return suppliers.filter((s) => s.isPreferred).map((s) => s.supplierId);
    };

    await duenio
      .put(`/v1/catalog/products/${productId}/suppliers/${uno}/preferred`)
      .send({})
      .expect(204);
    expect(await preferred()).toEqual([uno]);
    await duenio
      .put(`/v1/catalog/products/${productId}/suppliers/${otro}/preferred`)
      .send({})
      .expect(204);
    expect(await preferred()).toEqual([otro]);
    // Uno que no está asociado da 404 y no le saca la marca al principal.
    await duenio
      .put(`/v1/catalog/products/${productId}/suppliers/${suelto}/preferred`)
      .send({})
      .expect(404);
    expect(await preferred()).toEqual([otro]);
    await lector
      .put(`/v1/catalog/products/${productId}/suppliers/${uno}/preferred`)
      .send({})
      .expect(403);
  });

  it('solo lectura puede buscar pero no importar ni editar', async () => {
    await lector.get('/v1/catalog/products').query({ q: 'fernet' }).expect(200);
    await lector.post('/v1/catalog/import').send({ csv }).expect(403);
    await lector.post('/v1/catalog/brands').send({ name: 'X' }).expect(403);
  });
});

describe('importación parcial', () => {
  const importar = (text: string) => duenio.post('/v1/catalog/import').send({ csv: text });
  const bySku = async (sku: string) => {
    const { id } = await owner
      .selectFrom('products')
      .select('id')
      .where('sku', '=', sku)
      .executeTakeFirstOrThrow();
    const res = await duenio.get(`/v1/catalog/products/${id}`).expect(200);
    return res.body as Record<string, unknown>;
  };

  it('solo toca las columnas que trae el archivo', async () => {
    const sku = `PARCIAL-${run}`.toUpperCase();
    await importar(
      `sku,nombre,descripcion,categoria,marca,unidad,pesable,plu,iva,precio\n${sku},Queso parcial,Rico,Fiambres,Tregar,kg,si,777,10.5,9000`,
    ).expect(200);
    const before = await bySku(sku);
    expect(before).toMatchObject({ unit: 'kg', isWeighable: true, plu: '777' });
    const res = await importar(`sku,nombre,precio\n${sku},Queso parcial,9500`).expect(200);
    expect(res.body).toEqual({ created: 0, updated: 1, prices: 1 });
    const after = await bySku(sku);
    for (const field of [
      'description',
      'categoryId',
      'brandId',
      'unit',
      'isWeighable',
      'plu',
      'vatRate',
    ]) {
      expect(after[field], field).toEqual(before[field]);
    }
    expect(after.categoryId).not.toBeNull();
    // Una columna presente y vacía sí borra.
    await importar(`sku,nombre,marca\n${sku},Queso parcial,`).expect(200);
    expect((await bySku(sku)).brandId).toBeNull();
  });

  it('con un precio programado, el importado rige hasta ese día', async () => {
    const sku = `PROGRAMADO-${run}`.toUpperCase();
    await importar(`sku,nombre,precio\n${sku},Con precio futuro,100`).expect(200);
    const id = String((await bySku(sku)).id);
    const lists = await duenio.get('/v1/catalog/price-lists').expect(200);
    const priceListId = lists.body.find((l: { isDefault: boolean }) => l.isDefault).id;
    await duenio
      .post(`/v1/catalog/products/${id}/prices`)
      .send({
        priceListId,
        price: 200,
        validFrom: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .expect(201);
    await importar(`sku,nombre,precio\n${sku},Con precio futuro,150`).expect(200);
    const rows = await owner
      .selectFrom('prices')
      .select(['price', 'valid_to'])
      .where('product_id', '=', id)
      .orderBy('valid_from')
      .execute();
    expect(rows.map((r) => Number(r.price))).toEqual([100, 150, 200]);
    expect(rows.at(-1)?.valid_to).toBeNull();
  });

  it('una lista de precios que no existe no desmarca la que está por defecto', async () => {
    await duenio
      .patch('/v1/catalog/price-lists/00000000-0000-4000-8000-000000000000')
      .send({ isDefault: true })
      .expect(404);
    const lists = await duenio.get('/v1/catalog/price-lists').expect(200);
    expect(lists.body.filter((l: { isDefault: boolean }) => l.isDefault)).toHaveLength(1);
  });
});
