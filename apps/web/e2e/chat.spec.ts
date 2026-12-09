import { expect, test } from '@playwright/test';
import { expectAccessible, withDemoCode } from './helpers.js';

// «Probá el bot»: sin login, el visitante escribe y el bot contesta (en el CI, con el LLM falso
// de BOT_FAKE_LLM; el pedido completo lo cubre la integración de demo-chat).
test('un visitante sin login le escribe al bot y recibe respuesta', async ({ page }) => {
  await withDemoCode(page);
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

// «Ver catálogo»: productos y precios sin stock; «Pedir» le escribe el pedido al bot. El catálogo
// se simula para no depender de lo que haya importado otro spec en la base del CI.
test('el catálogo del chat muestra precios sin stock y «Pedir» le escribe al bot', async ({
  page,
}) => {
  const category = { id: '00000000-0000-4000-8000-000000000001', name: 'Almacén' };
  await page.route('**/demo/catalog?*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: '00000000-0000-4000-8000-000000000002',
            name: 'Yerba 1 kg',
            brand: 'Playadito',
            category: category.name,
            unit: 'unit',
            price: 3500,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 24,
        categories: [category],
      },
    }),
  );
  await withDemoCode(page);
  await page.goto('/probar');
  await page.getByRole('button', { name: 'Ver catálogo' }).click();
  const drawer = page.getByRole('dialog', { name: 'Catálogo' });
  await expect(drawer.getByText('Yerba 1 kg')).toBeVisible();
  await expect(drawer).toContainText('3.500');
  await expect(drawer).not.toContainText(/stock disponible|agotado/i);
  await expectAccessible(page);
  await drawer.getByLabel('Cantidad de Yerba 1 kg Playadito').fill('2');
  await drawer.getByRole('button', { name: 'Pedir Yerba 1 kg Playadito' }).click();
  await expect(drawer).toBeHidden();
  const log = page.getByRole('log', { name: 'Conversación con el bot' });
  await expect(log).toContainText('quiero 2 Yerba 1 kg Playadito');
  await expect(page.getByText(/Te quedan \d+ mensajes/)).toBeVisible();
});
