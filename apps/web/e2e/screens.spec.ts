import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, login, OWNER } from './helpers.js';

// Repaso de todas las pantallas (checklist de pantalla): axe en claro y en oscuro, sin errores de la
// app en la consola y sin barra de carga arriba ni botones magnéticos.
const PUBLIC = ['/entrar/cuenta', '/crear-cuenta', '/baja'];
const PANEL = [
  '/',
  '/catalogo',
  '/stock',
  '/reposicion',
  '/reportes',
  '/pedidos',
  '/reservados',
  '/sucursales',
  '/usuarios',
  '/no-existe',
];

async function review(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.craft-magnetic, .craft-fetchbar')).toHaveCount(0);
  await expectAccessible(page);
}

for (const mode of ['light', 'dark'] as const) {
  test.describe(`pantallas en modo ${mode}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript((m) => {
        localStorage.setItem('fasttrack-theme', m);
      }, mode);
    });

    test('las de cuentas pasan axe', async ({ page }) => {
      for (const path of PUBLIC) await review(page, path);
    });

    test('las del panel pasan axe y no tiran errores', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await login(page, OWNER.email, OWNER.password);
      for (const path of PANEL) await review(page, path);
      await expect(page.getByText('No existe', { exact: true })).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}
