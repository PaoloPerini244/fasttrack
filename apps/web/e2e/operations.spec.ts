// Hito 5 · Terminado cuando: desde el celular se recibe una orden de compra escaneando y se hace un
// conteo cíclico que genera un ajuste aprobado. El lector USB escribe el código y Enter.
import { gs1CheckDigit } from '@fasttrack/shared';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { expectAccessible, login, OWNER } from './helpers.js';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

async function post<T>(request: APIRequestContext, path: string, data: object): Promise<T> {
  const res = await request.post(`/api/v1${path}`, { data });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('recibe una orden escaneando y aprueba un conteo cíclico desde el celular', async ({
  page,
}) => {
  await login(page, OWNER.email, OWNER.password);
  const suffix = Date.now().toString(36);
  const body = `779${String(Date.now()).slice(-9)}`;
  const ean = `${body}${gs1CheckDigit(body)}`;
  const api = page.request;

  const category = await post<{ id: string }>(api, '/catalog/categories', {
    name: `Lácteos e2e ${suffix}`,
  });
  const supplier = await post<{ id: string }>(api, '/catalog/suppliers', {
    name: `Proveedor e2e ${suffix}`,
  });
  const leche = await post<{ id: string }>(api, '/catalog/products', {
    sku: `LECHE-${suffix}`,
    name: `Leche e2e ${suffix}`,
    categoryId: category.id,
    tracksExpiry: true,
  });
  await post(api, `/catalog/products/${leche.id}/barcodes`, { code: ean });
  const locations = (await (await api.get('/api/v1/stock/locations')).json()) as {
    id: string;
    own: boolean;
  }[];
  const location = locations.find((l) => l.own);
  if (!location) throw new Error('No hay ubicaciones en el seed');
  const order = await post<{ number: number }>(api, '/purchases/orders', {
    supplierId: supplier.id,
    locationId: location.id,
    lines: [{ productId: leche.id, quantity: 3, unitCost: 800 }],
  });
  const label = `OC-${String(order.number).padStart(5, '0')}`;

  // Recepción: dos lecturas del GS1-128 (con lote y vencimiento) y una del EAN-13.
  await page.goto('/compras');
  await page.getByRole('button', { name: label }).click();
  await page.getByRole('button', { name: 'Recibir' }).click();
  const dialog = page.getByRole('dialog', { name: `Recibir ${label}` });
  const scan = dialog.getByLabel('Código a escanear');
  const gs1 = `(01)0${ean}(17)271231(10)L-${suffix}`;
  for (const code of [gs1, gs1]) {
    await scan.fill(code);
    await scan.press('Enter');
  }
  await expect(dialog.getByLabel(`Recibido de Leche e2e ${suffix}`)).toHaveValue('2.000');
  await expect(dialog.getByLabel(`Lote de Leche e2e ${suffix}`)).toHaveValue(`L-${suffix}`);
  await expectAccessible(page, '.ant-modal-wrap');
  await dialog.getByRole('button', { name: 'Confirmar recepción' }).click();
  await expect(page.getByText('Recepción parcial guardada')).toBeVisible();
  await expect(page.getByText('Pendiente 1')).toBeVisible();

  // Conteo cíclico de la categoría: hay 2 y se cuenta 1 escaneando.
  const count = await post<{ number: number }>(api, '/counts', {
    locationId: location.id,
    scope: 'cycle',
    categoryId: category.id,
  });
  const countName = `INV-${String(count.number).padStart(5, '0')}`;
  await page.goto('/conteos');
  await page.getByRole('button', { name: countName }).click();
  const drawer = page.getByRole('dialog', { name: new RegExp(countName) });
  await drawer.getByLabel('Código a escanear').fill(ean);
  await drawer.getByLabel('Código a escanear').press('Enter');
  await expect(drawer.getByLabel(`Contado de Leche e2e ${suffix}`)).toHaveValue('1');
  await expect(drawer.getByText('Teórico')).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Cerrar conteo' }).click();
  await page.getByRole('button', { name: 'Cerrar conteo' }).last().click();
  await expect(drawer.getByRole('button', { name: 'Aprobar ajuste' })).toBeVisible();
  await expect(drawer.getByRole('row', { name: /Leche e2e/ })).toContainText('-1');
  await drawer.getByRole('button', { name: 'Aprobar ajuste' }).click();
  await expect(page.getByText('Ajuste aprobado')).toBeVisible();
  await expect(drawer.getByText('Aprobado', { exact: true })).toBeVisible();
  await expectAccessible(page);
});
