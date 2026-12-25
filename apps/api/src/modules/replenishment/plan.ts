import type { ProductUnit } from '@fasttrack/shared';
import { html, mailLayout } from '../mail/html.js';

export interface NeedInput {
  unit: ProductUnit;
  available: number;
  onOrder: number;
  minStock: number | null;
  reorderPoint: number | null;
  maxStock: number | null;
}

/**
 * Cuánto pedir: hasta el máximo (o, sin máximo, el doble del punto de pedido o del mínimo),
 * descontando lo disponible y lo ya pedido que no llegó. Por unidades, redondea para arriba.
 * Es la misma regla que la sugerencia de Reportes (📦 § 9).
 */
export function suggestedQuantity(n: NeedInput): number {
  const target = n.maxStock ?? Math.max(n.reorderPoint ?? 0, n.minStock ?? 0) * 2;
  const raw = Math.max(target - n.available - n.onOrder, 0);
  const q = n.unit === 'unit' ? Math.ceil(raw - 1e-9) : Math.round(raw * 1000) / 1000;
  return q > 0 ? q : 0;
}

/** Redondea para arriba a bultos enteros del proveedor (`packSize` = unidades por bulto). */
export function roundToPack(quantity: number, packSize: number): number {
  if (quantity <= 0 || packSize <= 0 || packSize === 1) return quantity;
  const milli = Math.round(packSize * 1000);
  return (Math.ceil(Math.round(quantity * 1000) / milli) * milli) / 1000;
}

export interface PlanLine {
  itemId: string;
  productId: string;
  sku: string;
  productName: string;
  supplierCode: string | null;
  unit: ProductUnit;
  unitCost: number;
  branchId: string;
  branchName: string;
  supplierId: string;
  supplierName: string;
  supplierEmail: string;
  quantity: number;
}

export interface SupplierPlan {
  supplierId: string;
  supplierName: string;
  supplierEmail: string;
  /** Una orden de compra por sucursal. */
  branches: { branchId: string; branchName: string; lines: PlanLine[] }[];
}

/** Agrupa las líneas a pedir: un mail por proveedor, una orden por proveedor y sucursal. */
export function groupBySupplier(lines: PlanLine[]): SupplierPlan[] {
  const bySupplier = new Map<string, SupplierPlan>();
  for (const line of lines) {
    if (line.quantity <= 0) continue;
    let plan = bySupplier.get(line.supplierId);
    if (!plan) {
      plan = {
        supplierId: line.supplierId,
        supplierName: line.supplierName,
        supplierEmail: line.supplierEmail,
        branches: [],
      };
      bySupplier.set(line.supplierId, plan);
    }
    let branch = plan.branches.find((b) => b.branchId === line.branchId);
    if (!branch) {
      branch = { branchId: line.branchId, branchName: line.branchName, lines: [] };
      plan.branches.push(branch);
    }
    branch.lines.push(line);
  }
  return [...bySupplier.values()];
}

const UNIT_SHORT: Record<ProductUnit, string> = { unit: 'u.', kg: 'kg', l: 'l' };
const fmt = (q: number) => q.toLocaleString('es-AR', { maximumFractionDigits: 3 });

/** Mail del pedido a un proveedor: una tabla por orden de compra (sucursal). */
export function orderMail(
  businessName: string,
  plan: SupplierPlan,
  numbers: Map<string, string>,
  /** En la demo: enlace para que el visitante deje de recibir estos mails. */
  unsubscribeUrl?: string,
): { subject: string; html: string; text: string } {
  const subject = `Pedido de ${businessName}`;
  const sections = plan.branches.map((b) => {
    const rows = b.lines.map(
      (l) =>
        html`<tr>
          <td style="padding:4px 8px;border-bottom:1px solid #eee">${l.supplierCode ?? l.sku}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #eee">${l.productName}</td>
          <td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">
            ${fmt(l.quantity)} ${UNIT_SHORT[l.unit]}
          </td>
        </tr>`,
    );
    return html`<h2 style="font-size:15px;margin:16px 0 8px">
        ${numbers.get(b.branchId) ?? ''} · entrega en ${b.branchName}
      </h2>
      <table style="border-collapse:collapse;width:100%;font-size:14px">
        <tr>
          <th style="text-align:left;padding:4px 8px">Código</th>
          <th style="text-align:left;padding:4px 8px">Producto</th>
          <th style="text-align:right;padding:4px 8px">Cantidad</th>
        </tr>
        ${rows}
      </table>`;
  });
  const body = html`<p>Hola ${plan.supplierName}, te pasamos el pedido de ${businessName}:</p>
    ${sections}
    <p>Al despachar, mencioná el número de orden. Gracias.</p>
    ${
      unsubscribeUrl
        ? html`<p style="font-size:12px;color:#888">
            Recibís este mail porque lo pediste en la demo de Fasttrack.
            <a href="${unsubscribeUrl}">Dejar de recibir</a>
          </p>`
        : ''
    }`;
  const text = [
    `Hola ${plan.supplierName}, te pasamos el pedido de ${businessName}:`,
    ...plan.branches.flatMap((b) => [
      '',
      `${numbers.get(b.branchId) ?? ''} · entrega en ${b.branchName}`,
      ...b.lines.map(
        (l) =>
          `- ${l.supplierCode ?? l.sku} ${l.productName}: ${fmt(l.quantity)} ${UNIT_SHORT[l.unit]}`,
      ),
    ]),
    '',
    'Al despachar, mencioná el número de orden. Gracias.',
    ...(unsubscribeUrl
      ? ['', `Recibís este mail porque lo pediste en la demo de Fasttrack: ${unsubscribeUrl}`]
      : []),
  ].join('\n');
  return { subject, html: mailLayout(subject, body), text };
}
