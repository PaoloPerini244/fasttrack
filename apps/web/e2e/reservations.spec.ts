import { expect, test, type APIRequestContext } from '@playwright/test';
import { expectAccessible, login, OWNER, withDemoCode } from './helpers.js';

// Reservados (Hito 13): un visitante reserva para retirar por el chat web (bot falso), la reserva
// aparece en Reservados (también desde «Reservado» en Stock) y Retirado baja el físico.

async function post<T>(request: APIRequestContext, path: string, data: object): Promise<T> {
  const res = await request.post(`/api/v1${path}`, { data });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

async function stockOf(request: APIRequestContext, sku: string) {
  const res = await request.get(`/api/v1/stock/balances?q=${sku}`);
  const page = (await res.json()) as { items: { onHand: string; reserved: string }[] };
  const row = page.items[0];
  return { onHand: Number(row?.onHand ?? 0), reserved: Number(row?.reserved ?? 0) };
}

test('una reserva del chat aparece en Reservados y Retirado baja el stock', async ({
  page,
  browser,
  baseURL,
}) => {
  const suffix = Date.now().toString(36);
  const sku = `GAS-${suffix}`;
  const name = `Gaseosa e2e ${suffix}`;

  // El dueño carga un producto con precio en la lista por defecto y 5 unidades.
  await login(page, OWNER.email, OWNER.password);
  const api = page.request;
  const product = await post<{ id: string }>(api, '/catalog/products', {
    sku,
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
  await post(api, `/catalog/products/${product.id}/prices`, { priceListId: list.id, price: 1500 });
  const locations = (await (await api.get('/api/v1/stock/locations')).json()) as {
    id: string;
    own: boolean;
  }[];
  const location = locations.find((l) => l.own);
  if (!location) throw new Error('No hay ubicaciones en el seed');
  await post(api, '/stock/movements', {
    idempotencyKey: `e2e-res-${suffix}`,
    type: 'RECEIPT',
    locationId: location.id,
    lines: [{ productId: product.id, quantity: 5, unitCost: 700 }],
  });

  // Un visitante (sin login, otra pestaña) pide guardarlo para retirar y confirma con el botón.
  const visitorContext = await browser.newContext(baseURL ? { baseURL } : {});
  const visitor = await visitorContext.newPage();
  await withDemoCode(visitor);
  await visitor.goto('/probar');
  await visitor.getByLabel('Tu mensaje').fill(`${name}, lo retiro`);
  await visitor.getByRole('button', { name: 'Enviar' }).click();
  await visitor.getByRole('button', { name: 'Confirmar' }).click();
  await expect(visitor.getByText(/Pagás al retirar en el mostrador/)).toBeVisible();
  await visitorContext.close();
  await expect.poll(() => stockOf(api, sku)).toEqual({ onHand: 5, reserved: 1 });

  // En Stock, «Reservado» lleva a Reservados filtrado por el producto.
  await page.goto('/stock');
  await page.getByLabel('Buscar producto').fill(sku);
  await page.getByRole('link', { name: `1 reservado de ${name}: ver reservas` }).click();
  await expect(page).toHaveURL(new RegExp(`/reservados\\?producto=${product.id}`));
  await expect(page.getByRole('heading', { name: 'Reservados' })).toBeVisible();
  await expect(page.getByText(`Con ${name}`)).toBeVisible();
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText(/vence en/);
  await expectAccessible(page);

  // Retirado: venta por lo reservado; el físico baja y la reserva sale de la lista.
  await row.click();
  const drawer = page.getByRole('dialog', { name: /Reserva #\d+/ });
  await drawer.getByRole('button', { name: 'Retirado', exact: true }).click();
  await page.getByRole('button', { name: 'Sí, retirado' }).click();
  await expect(page.getByText('Retirado: venta registrada')).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect.poll(() => stockOf(api, sku)).toEqual({ onHand: 4, reserved: 0 });
});
