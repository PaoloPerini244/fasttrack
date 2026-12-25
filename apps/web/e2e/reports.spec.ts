import { expect, test } from '@playwright/test';
import { expectAccessible, login, OWNER } from './helpers.js';

test('el tablero de reportes muestra los indicadores y cambia de período', async ({ page }) => {
  await login(page, OWNER.email, OWNER.password);
  await page.getByRole('menuitem', { name: 'Reportes' }).first().click();
  await expect(page.getByRole('heading', { name: 'Reportes' })).toBeVisible();
  await expect(page.getByText('Stock valorizado')).toBeVisible();
  await expect(page.getByText('Bajo mínimo y sugerencia de compra')).toBeVisible();
  await page.getByText('7 días', { exact: true }).click();
  await expect(page.getByText('Mermas en 7 días')).toBeVisible();
  await expectAccessible(page);
});
