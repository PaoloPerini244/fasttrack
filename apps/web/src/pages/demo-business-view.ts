import { ORDER_STATUS_LABELS, type DemoBusinessOrder } from '@fasttrack/shared';
import dayjs from 'dayjs';

// Vista doble de la demo, sin React: qué filas cambiaron entre dos lecturas del panel del negocio
// y el aviso corto de cada cambio («Reserva #12 confirmada»).

const day = (d: string) => dayjs(d).format('ddd DD/MM');
const kind = (o: DemoBusinessOrder) => (o.fulfillment === 'pickup' ? 'Reserva' : 'Pedido');

/** El estado como lo ve el negocio: el carrito todavía no es un pedido. */
export function statusText(o: Pick<DemoBusinessOrder, 'status' | 'fulfillment'>): string {
  if (o.status === 'cart') return 'Armando carrito';
  if (o.status === 'confirmed' && o.fulfillment === 'pickup') return 'Reservado';
  return (ORDER_STATUS_LABELS as Record<string, string | undefined>)[o.status] ?? o.status;
}

const linesKey = (o: DemoBusinessOrder) =>
  o.lines.map((l) => `${l.productId}:${String(l.quantity)}`).join('|');

/** El aviso de un pedido nuevo o cambiado, o `null` si no cambió nada que se vea. */
export function orderNotice(
  before: DemoBusinessOrder | undefined,
  after: DemoBusinessOrder,
): string | null {
  const n = `#${String(after.number)}`;
  const statusNotice = () => {
    switch (after.status) {
      case 'cart':
        return `Carrito ${n} armado`;
      case 'confirmed':
        return `${kind(after)} ${n} ${after.fulfillment === 'pickup' ? 'confirmada' : 'confirmado'}`;
      case 'cancelled':
        return `${kind(after)} ${n} ${after.fulfillment === 'pickup' ? 'cancelada' : 'cancelado'}`;
      case 'expired':
        return `Reserva ${n} vencida`;
      default:
        return `${kind(after)} ${n}: ${statusText(after)}`;
    }
  };
  if (!before || before.status !== after.status) return statusNotice();
  if (before.scheduledFor !== after.scheduledFor && after.scheduledFor)
    return `${kind(after)} ${n} pasó al ${day(after.scheduledFor)}`;
  if (linesKey(before) !== linesKey(after) || before.fulfillment !== after.fulfillment)
    return after.status === 'cart' ? `Carrito ${n} actualizado` : `${kind(after)} ${n} actualizado`;
  return null;
}

/** Ids de los pedidos nuevos o cambiados y sus avisos. La primera lectura no resalta nada. */
export function diffOrders(
  before: DemoBusinessOrder[] | undefined,
  after: DemoBusinessOrder[],
): { changed: string[]; notices: string[] } {
  if (!before) return { changed: [], notices: [] };
  const byId = new Map(before.map((o) => [o.id, o]));
  const changed: string[] = [];
  const notices: string[] = [];
  for (const o of after) {
    const notice = orderNotice(byId.get(o.id), o);
    if (notice) {
      changed.push(o.id);
      notices.push(notice);
    }
  }
  return { changed, notices };
}

/** Productos de los pedidos cambiados: su fila de stock también se resalta. */
export const changedProducts = (orders: DemoBusinessOrder[], changed: string[]) =>
  new Set(
    orders.filter((o) => changed.includes(o.id)).flatMap((o) => o.lines.map((l) => l.productId)),
  );
