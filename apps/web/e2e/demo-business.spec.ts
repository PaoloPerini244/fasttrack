import { expect, test, type APIRequestContext } from '@playwright/test';
import { expectAccessible, login, OWNER, withDemoCode } from './helpers.js';

// Vista doble (Hito F): el visitante pide desde el catálogo del chat (bot falso), confirma y, al
// lado, el sistema del negocio muestra el pedido y el stock reservado en ≤ 1 s.

async function post<T>(request: APIRequestContext, path: string, data: object): Promise<T> {
  const res = await request.post(`/api/v1${path}`, { data });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('lo que pide el cliente desde el catálogo se ve en el sistema del negocio', async ({
  page,
  browser,
  baseURL,
}) => {
  const suffix = Date.now().toString(36);
  const name = `Galletitas e2e ${suffix}`;

  // El dueño carga un producto con precio y 5 unidades.
  await login(page, OWNER.email, OWNER.password);
  const api = page.request;
  const product = await post<{ id: string }>(api, '/catalog/products', {
    sku: `GAL-${suffix}`,
    name,
    categoryId: null,
  });
  const lists = (await (await api.get('/api/v1/catalog/price-lists')).json()) as {
    id: string;
    isDefault: boolean;
  }[];
  const list =
    lists.find((l) => l.isDefault) ??
    (await post<{ id: string }>(api, '/catalog/price-lists', {
      code: `GEN-${suffix}`,
      name: 'General',
      isDefault: true,
    }));
  await post(api, `/catalog/products/${product.id}/prices`, { priceListId: list.id, price: 3000 });
  const locations = (await (await api.get('/api/v1/stock/locations')).json()) as {
    id: string;
    own: boolean;
  }[];
  const location = locations.find((l) => l.own);
  if (!location) throw new Error('No hay ubicaciones en el seed');
  await post(api, '/stock/movements', {
    idempotencyKey: `e2e-vista-${suffix}`,
    type: 'RECEIPT',
    locationId: location.id,
    lines: [{ productId: product.id, quantity: 5, unitCost: 1500 }],
  });

  // El visitante (sin login) ve las dos vistas y pide 3 desde el catálogo.
  const visitorContext = await browser.newContext(baseURL ? { baseURL } : {});
  const visitor = await visitorContext.newPage();
  await withDemoCode(visitor);
  await visitor.goto('/probar');
  const business = visitor.getByRole('region', { name: 'Sistema del negocio' });
  await expect(business).toContainText('Todavía no pediste nada');
  await visitor.getByRole('button', { name: 'Ver catálogo' }).click();
  const drawer = visitor.getByRole('dialog', { name: 'Catálogo' });
  await drawer.getByLabel('Buscar en el catálogo').fill(name);
  await drawer.getByLabel(`Cantidad de ${name}`).fill('3');
  await drawer.getByRole('button', { name: `Pedir ${name}` }).click();

  // El carrito ya aparece del lado del negocio.
  const log = visitor.getByRole('log', { name: 'Conversación con el bot' });
  await expect(log.getByRole('button', { name: 'Confirmar' })).toBeVisible();
  const orders = business.getByRole('table').first();
  await expect(orders).toContainText('Armando carrito', { timeout: 1_000 });
  await expect(orders).toContainText(`3 × ${name}`);
  await expectAccessible(visitor);

  // Confirma: la reserva y el stock reservado se ven en ≤ 1 s después de la respuesta del bot.
  await log.getByRole('button', { name: 'Confirmar' }).click();
  await expect(log).toContainText(/confirmado/);
  await expect(orders).toContainText('Esperando pago', { timeout: 1_000 });
  await expect(visitor.locator('.ant-message').getByText(/Pedido #\d+ confirmado/)).toBeVisible({
    timeout: 1_000,
  });
  const stockRow = business.getByRole('row', { name: new RegExp(name) }).last();
  await expect(stockRow).toContainText(/5\s*3\s*2/, { timeout: 1_000 });
  await visitorContext.close();
});

test('en el celular, «Cliente» y «Negocio» son dos pestañas', async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    ...(baseURL ? { baseURL } : {}),
  });
  const phone = await context.newPage();
  await withDemoCode(phone);
  await phone.goto('/probar');
  await expect(phone.getByRole('tab', { name: 'Cliente' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(phone.getByRole('log', { name: 'Conversación con el bot' })).toBeVisible();
  await phone.getByRole('tab', { name: 'Negocio' }).click();
  await expect(phone.getByRole('region', { name: 'Sistema del negocio' })).toBeVisible();
  await expectAccessible(phone);
  await context.close();
});
