// Hito 4 · Terminado cuando: el panel muestra stock y kardex.
import { expect, test } from '@playwright/test';
import { expectAccessible, login, OWNER } from './helpers.js';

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
  await page.getByRole('option').first().click();
  await dialog.getByLabel('Producto').fill(suffix);
  await page.getByRole('option', { name: new RegExp(name) }).click();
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
