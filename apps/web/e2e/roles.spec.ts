import { HEALTH_PATH } from '@fasttrack/shared';
import { expect, test } from '@playwright/test';
import { expectAccessible, login, logout, OWNER } from './helpers.js';

test('la ruta de salud responde con la base conectada', async ({ request }) => {
  const res = await request.get(HEALTH_PATH);
  expect(await res.json()).toEqual({ status: 'ok', db: 'up' });
});

test('sin sesión, el panel manda al login (accesible en día y noche)', async ({ page }) => {
  await page.goto('/usuarios');
  // Fuera de la demo, /entrar lleva directo al formulario de la cuenta.
  await expect(page).toHaveURL(/\/entrar\/cuenta$/);
  await expect(page.getByText('Entrar con tu cuenta')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Cambiar a modo noche' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // El color cambia con transición: axe mide cuando ya terminó (verde de noche que deriva antd).
  await expect(page.getByRole('link', { name: 'Fasttrack' })).toHaveCSS(
    'color',
    'rgb(32, 170, 83)',
  );
  await expectAccessible(page);
});

test('una clave mala muestra el error sin entrar', async ({ page }) => {
  await page.goto('/entrar/cuenta');
  await page.getByLabel('Mail').fill(OWNER.email);
  await page.getByLabel('Contraseña').fill('una clave equivocada');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByText('Mail o contraseña incorrectos')).toBeVisible();
});

test('el dueño crea un repositor y este solo ve lo que su rol permite', async ({ page }) => {
  const clerk = {
    email: `repo-${Date.now().toString(36)}@e2e.local`,
    password: 'clave del repositor',
  };

  await login(page, OWNER.email, OWNER.password);
  const nav = page.getByRole('navigation', { name: 'Menú principal' });
  await nav.getByRole('menuitem', { name: 'Usuarios' }).click();
  await expect(page.getByRole('heading', { name: 'Usuarios' })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole('button', { name: 'Nuevo usuario' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nuevo usuario' });
  await dialog.getByLabel('Nombre').fill('Repo E2E');
  await dialog.getByLabel('Mail').fill(clerk.email);
  await dialog.getByLabel('Contraseña').fill(clerk.password);
  // Rol y sucursal por defecto: repositor en la casa central.
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  const row = page.getByRole('row', { name: new RegExp(clerk.email) });
  await expect(row).toContainText('Repositor / cajero');
  await expect(row).toContainText('Casa central');
  await logout(page);

  await login(page, clerk.email, clerk.password);
  await expect(page.getByText('Repositor / cajero')).toBeVisible();
  await expect(nav.getByRole('menuitem', { name: 'Sucursales' })).toBeVisible();
  await expect(nav.getByRole('menuitem', { name: 'Usuarios' })).toHaveCount(0);

  await nav.getByRole('menuitem', { name: 'Sucursales' }).click();
  await expect(page.getByRole('cell', { name: 'Casa central' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nueva sucursal' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Editar/ })).toHaveCount(0);
  await expectAccessible(page);

  await page.goto('/usuarios');
  await expect(page.getByText('Sin permiso')).toBeVisible();
  const api = await page.request.get('/api/v1/users');
  expect(api.status()).toBe(403);
});

test('en el celular el menú va en un cajón', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await login(page, OWNER.email, OWNER.password);
  await expect(page.getByRole('navigation', { name: 'Menú principal' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Abrir el menú' }).click();
  const drawer = page.getByRole('dialog', { name: 'Menú' });
  await drawer.getByRole('menuitem', { name: 'Sucursales' }).click();
  await expect(page.getByRole('heading', { name: 'Sucursales' })).toBeVisible();
  await expectAccessible(page);
});
