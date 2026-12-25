// Hito R4 · Terminado cuando: con frecuencia semanal, lo que se agota en la semana se acumula y al
// cumplirse el día sale un mail por proveedor; se ve en el historial; la recepción por MCP
// encuentra esa orden abierta. La base, la cola y el cruce son reales (el mail solo se encola).
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../../src/db/index.js';
import { createMigrator } from '../../src/db/migrator.js';
import { createDemoStore, type DemoStore } from '../../src/modules/bot/demo-store.js';
import type { Actor } from '../../src/modules/inventory/service.js';
import { orderDetail } from '../../src/modules/purchases/service.js';
import {
  listHistory,
  listItems,
  removeDemoRecipient,
  runTenant,
  sendDemoNow,
  saveSettings,
  setExcluded,
} from '../../src/modules/replenishment/service.js';
import { registerDelivery } from '../../src/modules/supplier-receipts/service.js';

const ownerUrl = process.env.TEST_DATABASE_URL_OWNER;
const appUrl = process.env.TEST_DATABASE_URL;
if (!ownerUrl || !appUrl || !/@(127\.0\.0\.1|localhost)[:/]/.test(ownerUrl + appUrl)) {
  throw new Error('TEST_DATABASE_URL y TEST_DATABASE_URL_OWNER deben apuntar a un Postgres local');
}

const owner = createDb(ownerUrl, 1);
const db = createDb(appUrl, 4);
const run = Date.now().toString(36);
const at = (iso: string) => new Date(`${iso}-03:00`);
let store: DemoStore;
let actor: Actor;
let boss: PgBoss;
let supplierId: string;
const supplierEmail = `ventas-${run}@proveedor.test`;

beforeAll(async () => {
  const { error } = await createMigrator(owner).migrateToLatest();
  if (error)
    throw error instanceof Error ? error : new Error('Falló la migración', { cause: error });
  store = await createDemoStore(owner, db, `repo-${run}`);
  actor = { tenantId: store.tenantId, userId: null, branchId: null };
  boss = new PgBoss({ connectionString: appUrl, schema: 'pgboss', migrate: false, max: 2 });
  boss.on('error', () => undefined);
  await boss.start();
  supplierId = (
    await db
      .insertInto('suppliers')
      .values({ tenant_id: store.tenantId, name: `Distri ${run}`, email: supplierEmail })
      .returning('id')
      .executeTakeFirstOrThrow()
  ).id;
  // Playadito y leche, del proveedor (principal); taragüí no tiene proveedor.
  await owner
    .insertInto('supplier_products')
    .values(
      (['playadito', 'leche'] as const).map((key) => ({
        tenant_id: store.tenantId,
        supplier_id: supplierId,
        product_id: store.products[key],
        last_cost: 3000,
        is_preferred: true,
      })),
    )
    .execute();
  // Stock de la tienda: playadito 20, taragüí 10, leche 30; todos quedan bajo el mínimo.
  await owner
    .insertInto('product_branch_settings')
    .values(
      [
        { key: 'playadito' as const, min: 25, max: 40 },
        { key: 'taragui' as const, min: 15, max: 30 },
        { key: 'leche' as const, min: 40, max: 60 },
      ].map(({ key, min, max }) => ({
        tenant_id: store.tenantId,
        branch_id: store.branchId,
        product_id: store.products[key],
        min_stock: min,
        max_stock: max,
      })),
    )
    .execute();
  await saveSettings(db, store.tenantId, {
    enabled: true,
    frequency: 'weekly',
    weekday: 1,
    monthday: 1,
    hour: 9,
  });
  await db
    .updateTable('tenants')
    .set({ replenishment_last_run_at: at('2026-12-14T09:00:05') })
    .where('id', '=', store.tenantId)
    .execute();
});

afterAll(async () => {
  await boss.stop({ graceful: false });
  await Promise.all([owner.destroy(), db.destroy()]);
});

const visitor = `visita-${run}@demo.test`;
const demo = { webUrl: 'https://fasttrack.test' };

describe('demo: probalo con tu mail', () => {
  it('manda ya el pedido acumulado al visitante, sin registrar órdenes', async () => {
    const before = (await listItems(db, actor)).length;
    const result = await sendDemoNow(db, boss, {
      tenantId: store.tenantId,
      email: visitor,
      ip: '203.0.113.9',
      dailyMax: 20,
      ...demo,
    });
    expect(result).toMatchObject({ email: visitor, mails: 1 });
    const mail = await db
      .selectFrom('mail_deliveries')
      .select(['to_address', 'text_body'])
      .where('tenant_id', '=', store.tenantId)
      .where('kind', '=', 'replenishment-demo')
      .executeTakeFirstOrThrow();
    expect(mail.to_address).toBe(visitor);
    expect(mail.text_body).toContain('Yerba Playadito 1 kg');
    expect(mail.text_body).toContain(`https://fasttrack.test/baja?token=${result.token}`);
    expect(await listHistory(db, actor)).toEqual([]);
    expect(await listItems(db, actor)).toHaveLength(before);

    // Darse de baja borra al visitante: la corrida semanal de abajo va al proveedor.
    await removeDemoRecipient(db, result.token);
    const left = await db
      .selectFrom('demo_mail_recipients')
      .select('id')
      .where('tenant_id', '=', store.tenantId)
      .execute();
    expect(left).toEqual([]);
  });
});

describe('reposición semanal', () => {
  it('a mitad de semana solo acumula', async () => {
    const result = await runTenant(db, boss, store.tenantId, { now: at('2026-12-17T10:00:00') });
    expect(result).toMatchObject({ due: false, orders: 0, pending: 3 });
    const items = await listItems(db, actor);
    const playadito = items.find((i) => i.productId === store.products.playadito);
    expect(playadito?.suggested).toBe('20');
    expect(items.find((i) => i.productId === store.products.taragui)?.supplierEmail).toBeNull();
  });

  it('el lunes sale un mail por proveedor, sin lo que sacó el dueño', async () => {
    const leche = (await listItems(db, actor)).find((i) => i.productId === store.products.leche);
    await setExcluded(db, actor, leche?.id ?? '', true);

    const result = await runTenant(db, boss, store.tenantId, { now: at('2026-12-21T09:00:30') });
    expect(result).toMatchObject({ due: true, orders: 1, mails: 1, pending: 1 });

    const [order] = await listHistory(db, actor);
    expect(order).toMatchObject({
      supplierName: `Distri ${run}`,
      status: 'open',
      to: supplierEmail,
    });
    expect(order?.mailStatus).toBe('queued');
    expect(order?.lines).toEqual([
      { productName: 'Yerba Playadito 1 kg', quantity: '20', unit: 'unit' },
    ]);
    const mail = await db
      .selectFrom('mail_deliveries')
      .select(['kind', 'subject', 'text_body'])
      .where('tenant_id', '=', store.tenantId)
      .where('kind', '=', 'replenishment')
      .executeTakeFirstOrThrow();
    expect(mail.kind).toBe('replenishment');
    expect(mail.text_body).toContain(`OC-${String(order?.number).padStart(5, '0')}`);

    // Queda solo taragüí (sin proveedor); la corrida siguiente no manda de nuevo.
    const left = await listItems(db, actor);
    expect(left.map((i) => i.productId)).toContain(store.products.taragui);
    expect(left.find((i) => i.productId === store.products.playadito)).toBeUndefined();
    const again = await runTenant(db, boss, store.tenantId, { now: at('2026-12-21T10:00:00') });
    expect(again.due).toBe(false);
  });

  it('la recepción por MCP encuentra la orden automática abierta', async () => {
    const [order] = await listHistory(db, actor);
    const result = await registerDelivery(db, {
      tenantId: store.tenantId,
      supplierId,
      channel: 'mcp',
      sourceRef: `repo-${run}`,
      text: 'Te dejé las 20 Playadito',
      userId: null,
      branchId: null,
      lines: [{ product: 'Yerba Playadito 1 kg', quantity: 20, unitCost: 3000 }],
    });
    expect(result.status).toBe('registered');
    expect((await orderDetail(db, actor, order?.id ?? '')).status).toBe('received');
  });
});

describe('demo: automáticos a los visitantes', () => {
  it('lo acumulado va a cada visitante anotado, con enlace de baja', async () => {
    // Taragüí (que quedó esperando) pasa a tener proveedor principal.
    await owner
      .insertInto('supplier_products')
      .values({
        tenant_id: store.tenantId,
        supplier_id: supplierId,
        product_id: store.products.taragui,
        last_cost: 2500,
        is_preferred: true,
      })
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'supplier_id', 'product_id']).doUpdateSet({ is_preferred: true }),
      )
      .execute();
    const { token } = await sendDemoNow(db, boss, {
      tenantId: store.tenantId,
      email: visitor,
      ip: null,
      dailyMax: 20,
      ...demo,
    });
    const result = await runTenant(db, boss, store.tenantId, {
      now: at('2026-12-28T09:00:30'),
      force: true,
      demo,
    });
    expect(result).toMatchObject({ due: true, orders: 1, mails: 1 });
    const [order] = await listHistory(db, actor);
    expect(order?.to).toBe(visitor);
    const mail = await db
      .selectFrom('mail_deliveries')
      .select('text_body')
      .where('tenant_id', '=', store.tenantId)
      .where('kind', '=', 'replenishment')
      .where('to_address', '=', visitor)
      .executeTakeFirstOrThrow();
    expect(mail.text_body).toContain(`OC-${String(order?.number).padStart(5, '0')}`);
    expect(mail.text_body).toContain(`/baja?token=${token}`);
  });
});
