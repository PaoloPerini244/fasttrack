// Hito 4 · Terminado cuando: el panel muestra stock y kardex.
import { expect, test } from '@playwright/test';
import { expectAccessible, login, OWNER, pickOption } from './helpers.js';

test('registra un ingreso y lo muestra en saldos y en el kardex', async ({ page }) => {
  await login(page, OWNER.email, OWNER.password);
  const suffix = Date.now().toString(36);
  const name = `Yerba e2e ${suffix}`;
  const created = await page.request.post('/api/v1/catalog/products', {
    data: { sku: `E2E-${suffix}`, name },
  });
  expect(created.ok()).toBe(true);

  await page.getByRole('menuitem', { name: 'Stock' }).click();
  await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible();

  await page.getByRole('button', { name: 'Registrar movimiento' }).click();
  const dialog = page.getByRole('dialog', { name: 'Registrar movimiento' });
  await dialog.getByLabel('Ubicación').click();
  await pickOption(page);
  await dialog.getByLabel('Producto').fill(suffix);
  await pickOption(page, name);
  await dialog.getByLabel('Cantidad').fill('12');
  await dialog.getByLabel('Costo unitario sin IVA').fill('100');
  await dialog.getByRole('button', { name: 'Registrar' }).click();
  await expect(page.getByText('Registrado', { exact: true })).toBeVisible();

  await page.getByLabel('Buscar producto').fill(name);
  await page.getByLabel('Buscar producto').press('Enter');
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('12');
  await expectAccessible(page);

  await row.getByRole('button', { name: 'Kardex' }).click();
  const kardexRow = page.getByRole('row', { name: /Ingreso por compra/ });
  await expect(kardexRow).toContainText('+12');
  await expectAccessible(page);
});

test('ajusta el stock desde Saldos y queda en el kardex con el motivo', async ({ page }) => {
  await login(page, OWNER.email, OWNER.password);
  const suffix = Date.now().toString(36);
  const name = `Fideos e2e ${suffix}`;
  const api = page.request;
  const product = (await (
    await api.post('/api/v1/catalog/products', { data: { sku: `AJ-${suffix}`, name } })
  ).json()) as { id: string };
  const locations = (await (await api.get('/api/v1/stock/locations')).json()) as {
    id: string;
    own: boolean;
  }[];
  const location = locations.find((l) => l.own);
  if (!location) throw new Error('No hay ubicaciones en el seed');
  const receipt = await api.post('/api/v1/stock/movements', {
    data: {
      idempotencyKey: `aj-${suffix}`,
      type: 'RECEIPT',
      locationId: location.id,
      lines: [{ productId: product.id, quantity: 10, unitCost: 50 }],
    },
  });
  expect(receipt.ok(), await receipt.text()).toBe(true);

  await page.goto('/stock');
  await page.getByLabel('Buscar producto').fill(name);
  await page.getByLabel('Buscar producto').press('Enter');
  const row = page.getByRole('row', { name: new RegExp(name) });
  await row.getByRole('button', { name: /Ajustar stock/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Ajustar stock' });
  await dialog.getByLabel('Cantidad real').fill('7');
  await expect(dialog.getByText('Diferencia: −3')).toBeVisible();
  await dialog.getByLabel('Motivo').fill('Rotura en góndola');
  await expectAccessible(page, '.ant-modal');
  await dialog.getByRole('button', { name: 'Ajustar' }).click();
  await expect(page.getByText('Stock ajustado (−3)')).toBeVisible();
  await expect(row).toContainText('7');

  await row.getByRole('button', { name: 'Kardex' }).click();
  const kardexRow = page.getByRole('row', { name: /Ajuste/ });
  await expect(kardexRow).toContainText('-3');
  await expect(kardexRow).toContainText('Rotura en góndola');
});

test('Compras e Inventario ya no están en el menú ni en las rutas', async ({ page }) => {
  await login(page, OWNER.email, OWNER.password);
  await expect(page.getByRole('menuitem', { name: 'Stock' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Compras' })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Inventario' })).toHaveCount(0);
  for (const path of ['/compras', '/conteos']) {
    await page.goto(path);
    await expect(page.getByText('No existe', { exact: true })).toBeVisible();
  }
});
