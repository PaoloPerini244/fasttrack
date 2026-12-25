import { ShopOutlined } from '@ant-design/icons';
import type { DemoBusinessOrder, DemoBusinessStock } from '@fasttrack/shared';
import { Alert, App, Card, Flex, Table, Tag, Typography, theme } from 'antd';
import dayjs from 'dayjs';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api/client.js';
import { useDemoBusinessView } from '../api/demo-chat.js';
import { ScrollRegion } from '../components/scroll-region.js';
import { Handoff, TableSkeleton } from '../craft/index.js';
import { changedProducts, diffOrders, statusText } from './demo-business-view.js';
import { expiresIn, isUrgent } from './reservations-view.js';
import { formatMoney, formatQty } from './stock-forms.js';

const HIGHLIGHT_MS = 4_000;
const STATUS_COLOR: Record<string, string> = {
  cart: 'default',
  confirmed: 'processing',
  paid: 'success',
  delivered: 'success',
  cancelled: 'error',
  expired: 'warning',
};

const qty = (n: number) => formatQty(String(n));

/** La hora actual cada 30 s: mueve la cuenta regresiva de «vence en». */
function useNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/**
 * El sistema del negocio en la vista doble de la demo, de solo lectura: los pedidos y reservas de
 * esta sesión del chat y el stock de sus productos. Resalta lo nuevo o cambiado y lo avisa.
 */
export function DemoBusinessPanel({ sessionId }: { sessionId: string }) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const view = useDemoBusinessView(sessionId);
  const now = useNow();
  const previous = useRef<DemoBusinessOrder[] | undefined>(undefined);
  const [highlighted, setHighlighted] = useState<string[]>([]);
  const [lastNotice, setLastNotice] = useState('');
  const orders = view.data?.orders;
  // Aparte del efecto de los pedidos: cada consulta trae un arreglo nuevo y cancelaría el apagado.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    if (!orders) return;
    const { changed, notices } = diffOrders(previous.current, orders);
    previous.current = orders;
    if (!changed.length) return;
    setHighlighted(changed);
    setLastNotice(notices.join('. '));
    for (const n of notices) void message.info(n);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setHighlighted([]);
    }, HIGHLIGHT_MS);
  }, [orders, message]);

  const products = changedProducts(orders ?? [], highlighted);
  const rowStyle = (on: boolean) => ({
    style: {
      background: on ? token.colorWarningBg : undefined,
      transition: 'background 0.6s',
    },
  });

  return (
    <Flex vertical gap="middle" role="region" aria-label="Sistema del negocio">
      <div>
        <Typography.Title level={3} style={{ marginBottom: 4 }}>
          <ShopOutlined /> Sistema del negocio
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          Lo que ve el almacén mientras chateás, en tiempo real y de solo lectura: tus pedidos y el
          stock de lo que pediste.
        </Typography.Paragraph>
      </div>
      <span
        aria-live="polite"
        style={{
          position: 'absolute',
          width: 1,
          height: 1,
          overflow: 'hidden',
          clipPath: 'inset(50%)',
        }}
      >
        {lastNotice}
      </span>
      {view.isError && <Alert type="error" showIcon title={errorMessage(view.error)} />}
      <Handoff loading={view.isPending} skeleton={<TableSkeleton rows={3} />}>
        <Flex vertical gap="middle">
          <Card size="small" title="Reservados y pedidos">
            <ScrollRegion label="Reservados y pedidos" minWidth={640}>
              <Table<DemoBusinessOrder>
                size="small"
                rowKey="id"
                dataSource={orders ?? []}
                pagination={false}
                locale={{
                  emptyText: 'Todavía no pediste nada: probá desde el chat o el catálogo.',
                }}
                onRow={(o) => rowStyle(highlighted.includes(o.id))}
                columns={[
                  { title: 'Pedido', key: 'number', render: (_, o) => `#${String(o.number)}` },
                  {
                    title: 'Estado',
                    key: 'status',
                    render: (_, o) => (
                      <Tag color={STATUS_COLOR[o.status] ?? 'blue'}>{statusText(o)}</Tag>
                    ),
                  },
                  {
                    title: 'Entrega',
                    key: 'fulfillment',
                    render: (_, o) =>
                      o.fulfillment === 'pickup'
                        ? 'Retiro'
                        : `Envío${o.zone ? ` · ${o.zone}` : ''}`,
                  },
                  {
                    title: 'Día',
                    key: 'day',
                    render: (_, o) =>
                      o.scheduledFor ? dayjs(o.scheduledFor).format('ddd DD/MM') : '—',
                  },
                  {
                    title: 'Vence',
                    key: 'until',
                    render: (_, o) => {
                      const open = o.status === 'confirmed' && o.fulfillment === 'pickup';
                      const text = open ? expiresIn(o.reservedUntil, now) : null;
                      if (!text) return '—';
                      return isUrgent(o.reservedUntil, now) ? (
                        <Typography.Text type="warning">{text}</Typography.Text>
                      ) : (
                        text
                      );
                    },
                  },
                  {
                    title: 'Productos',
                    key: 'lines',
                    render: (_, o) =>
                      o.lines.map((l) => `${qty(l.quantity)} × ${l.product}`).join(', '),
                  },
                  {
                    title: 'Total',
                    key: 'total',
                    align: 'right',
                    render: (_, o) => (o.total === null ? '—' : formatMoney(String(o.total))),
                  },
                ]}
              />
            </ScrollRegion>
          </Card>
          <Card size="small" title="Stock de tu pedido">
            <ScrollRegion label="Stock de tu pedido" minWidth={420}>
              <Table<DemoBusinessStock>
                size="small"
                rowKey="productId"
                dataSource={view.data?.stock ?? []}
                pagination={false}
                locale={{ emptyText: 'Acá vas a ver el stock de los productos que pidas.' }}
                onRow={(s) => rowStyle(products.has(s.productId))}
                columns={[
                  { title: 'Producto', dataIndex: 'product' },
                  {
                    title: 'En mano',
                    key: 'onHand',
                    align: 'right',
                    render: (_, s) => qty(s.onHand),
                  },
                  {
                    title: 'Reservado',
                    key: 'reserved',
                    align: 'right',
                    render: (_, s) => qty(s.reserved),
                  },
                  {
                    title: 'Disponible',
                    key: 'available',
                    align: 'right',
                    render: (_, s) => <strong>{qty(s.available)}</strong>,
                  },
                ]}
              />
            </ScrollRegion>
          </Card>
        </Flex>
      </Handoff>
    </Flex>
  );
}
