import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** Dueño que crea `pnpm db:seed` en el CI (SEED_OWNER_* del workflow). */
export const OWNER = {
  email: process.env.SEED_OWNER_EMAIL ?? 'duenio@e2e.local',
  password: process.env.SEED_OWNER_PASSWORD ?? 'clave de prueba e2e',
};

export async function login(page: Page, email: string, password: string) {
  await page.goto('/entrar/cuenta');
  await page.getByLabel('Mail').fill(email);
  await page.getByLabel('Contraseña').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: /^Hola,/ })).toBeVisible();
}

export async function logout(page: Page) {
  await page.getByRole('button', { name: /menú de la cuenta/ }).click();
  await page.getByRole('menuitem', { name: 'Salir' }).click();
  await expect(page).toHaveURL(/\/entrar(\/cuenta)?$/);
}

/**
 * Sin violaciones WCAG 2 A/AA según axe. Con un modal o un panel abierto, `include` limita el
 * análisis a ese selector: lo de atrás queda tapado por la máscara (inactivo) y su contraste no
 * cuenta.
 */
export async function expectAccessible(page: Page, include?: string) {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  const { violations } = await (include ? builder.include(include) : builder).analyze();
  expect(
    violations.map(
      (v) =>
        `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.failureSummary ?? ''}`).join(', ')}`,
    ),
  ).toEqual([]);
}

/**
 * Elige una opción del Select de antd que está abierto. Los elementos con rol `option` son la
 * lista oculta para lectores de pantalla (no se pueden clickear); se clickea la opción visible.
 */
export async function pickOption(page: Page, name?: string | RegExp) {
  const items = page.locator(
    '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option',
  );
  await (name === undefined ? items : items.filter({ hasText: name })).first().click();
}

/** Invitación a la demo que crea `pnpm db:seed` en el CI (SEED_DEMO_CODE del workflow). */
export const DEMO_CODE = process.env.SEED_DEMO_CODE ?? 'FT-E2E0-TEST-CODE';

/** Entra a la demo con permiso como si ya hubiera cargado el código (`localStorage`). */
export async function withDemoCode(page: Page) {
  await page.addInitScript((code) => {
    localStorage.setItem('fasttrack.demoCode', code);
  }, DEMO_CODE);
}
