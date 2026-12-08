import { expect, test } from '@playwright/test';
import { expectAccessible } from './helpers.js';

// «Probá el bot»: sin login, el visitante escribe y el bot contesta (en el CI, con el LLM falso
// de BOT_FAKE_LLM; el pedido completo lo cubre la integración de demo-chat).
test('un visitante sin login le escribe al bot y recibe respuesta', async ({ page }) => {
  await page.goto('/probar');
  await expect(page.getByRole('heading', { name: 'Probá el bot' })).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel('Tu mensaje').fill('algo que no vende el almacén');
  await page.getByRole('button', { name: 'Enviar' }).click();
  const log = page.getByRole('log', { name: 'Conversación con el bot' });
  await expect(log).toContainText('algo que no vende el almacén');
  await expect(log).toContainText('No encontré ese producto');
  await expect(page.getByText(/Te quedan \d+ mensajes/)).toBeVisible();
});
