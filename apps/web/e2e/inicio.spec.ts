import { HEALTH_PATH } from '@fasttrack/shared';
import { expect, test } from '@playwright/test';

test('el panel carga y muestra la API conectada', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Fasttrack' })).toBeVisible();
  await expect(page.getByText('API y base conectadas')).toBeVisible();
});

test('la ruta de salud responde con la base conectada', async ({ request }) => {
  const res = await request.get(HEALTH_PATH);
  expect(res.ok()).toBe(true);
  expect(await res.json()).toEqual({ status: 'ok', db: 'up' });
});
