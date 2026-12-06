// Hito 3 · Terminado cuando: el catálogo de ejemplo (300 productos) se carga por CSV desde el panel
// y un producto se encuentra por nombre con errores de tipeo y por código.
import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { expectAccessible, login, OWNER } from './helpers.js';

const SAMPLE = fileURLToPath(new URL('../../api/fixtures/catalogo-ejemplo.csv', import.meta.url));

test('importa el catálogo por CSV y encuentra por nombre mal escrito y por código', async ({
  page,
}) => {
  await login(page, OWNER.email, OWNER.password);
  await page.getByRole('menuitem', { name: 'Catálogo' }).click();
  await expect(page.getByRole('heading', { name: 'Catálogo' })).toBeVisible();

  await page.getByRole('button', { name: 'Importar CSV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Importar catálogo (CSV)' });
  await dialog.locator('input[type=file]').setInputFiles(SAMPLE);
  await expect(dialog.getByText('Archivo: catalogo-ejemplo.csv')).toBeVisible();
  await dialog.getByRole('button', { name: 'Importar' }).click();
  // Primera vez: 300 nuevos; si el reintento corre con la base ya cargada, 300 actualizados.
  await expect(
    page.getByText(/Catálogo importado: (300 nuevos, 0|0 nuevos, 300) actualizados/),
  ).toBeVisible();
  // El total no es exacto: los otros E2E corren en paralelo y crean productos en el mismo negocio.
  await expect(page.getByText(/^\d{3,} productos$/)).toBeVisible();

  const search = page.getByLabel('Buscar por nombre o código');
  await search.fill('fernte branka');
  await search.press('Enter');
  await expect(page.getByRole('row').nth(1)).toContainText('Fernet Branca');

  await search.fill('7790000000027');
  await search.press('Enter');
  await expect(page.getByText('Encontrado por código exacto')).toBeVisible();
  await expect(page.getByRole('row').nth(1)).toContainText('Fernet Branca 750 ml');
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Fernet Branca 750 ml' }).click();
  const drawer = page.getByRole('dialog', { name: 'Fernet Branca 750 ml' });
  await expect(drawer.getByText('7790000500022')).toBeVisible();
  await expect(drawer.getByText('fernet', { exact: true })).toBeVisible();
  await expectAccessible(page);
});
