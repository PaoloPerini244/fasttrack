import { expect, test } from '@playwright/test';
import { DEMO_CODE, expectAccessible } from './helpers.js';

// Demo con permiso (Hito H): sin código, la tarjeta «Pedime acceso» con los contactos; con un
// código malo, el error; con el bueno, la vista doble (y el código queda guardado).

test('la demo pide un código de invitación', async ({ page, request }) => {
  // La API tampoco deja usar el bot ni ver el catálogo sin código.
  expect((await request.get('/api/v1/demo/catalog')).status()).toBe(401);
  expect(
    (
      await request.post('/api/v1/demo/chat', {
        data: { sessionId: crypto.randomUUID(), text: 'hola' },
      })
    ).status(),
  ).toBe(401);

  await page.goto('/probar');
  await expect(page.getByRole('heading', { name: 'Pedime acceso' })).toBeVisible();
  for (const name of [/Mail/, /Instagram/, /LinkedIn/, /GitHub/]) {
    await expect(page.getByRole('link', { name })).toBeVisible();
  }
  await expect(page.getByRole('img', { name: /Vista doble/ })).toBeVisible();
  await expectAccessible(page);

  const code = page.getByLabel('Código de invitación');
  await code.fill('FT-0000-0000-0000');
  await page.getByRole('button', { name: 'Entrar a la demo' }).click();
  await expect(page.getByText('El código no es válido')).toBeVisible();

  await code.fill(DEMO_CODE.toLowerCase());
  await page.getByRole('button', { name: 'Entrar a la demo' }).click();
  await expect(page.getByRole('button', { name: 'Ver catálogo' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('button', { name: 'Ver catálogo' })).toBeVisible();
});
