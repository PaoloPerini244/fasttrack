import { ORDER_STATUS_LABELS, type OrderSummary, type PanelOrderStatus } from '@fasttrack/shared';
import {
  App,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Grid,
  Input,
  Modal,
  Segmented,
  Table,
  Tag,
  Timeline,
  Typography,
} from 'antd';
import { QueryError, QueryHandoff } from '../components/query-handoff.js';
import { ScrollRegion } from '../components/scroll-region.js';
import { ProgressButton, progressFooter } from '../craft/index.js';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useCan } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { useOrder, useOrderAction, useOrders, type OrderAction } from '../api/orders.js';
import { formatMoney, formatQty } from './stock-forms.js';

const money = (n: number) => formatMoney(String(n));
const qty = (n: number) => formatQty(String(n));

const STATUS_COLOR: Record<PanelOrderStatus, string> = {
  confirmed: 'default',
  payment_reported: 'warning',
  paid: 'processing',
  preparing: 'processing',
  on_the_way: 'processing',
  delivered: 'success',
  cancelled: 'error',
  expired: 'default',
};

const statusTag = (s: PanelOrderStatus) => (
  <Tag color={STATUS_COLOR[s]}>{ORDER_STATUS_LABELS[s]}</Tag>
);
const eventLabel = (s: string) =>
  (ORDER_STATUS_LABELS as Record<string, string | undefined>)[s] ?? s;
const useIsPhone = () => Grid.useBreakpoint().md === false;

/**
 * Pedidos del bot (Hito 9): el pago por transferencia lo confirma una persona («Marcar pagado»);
 * después, preparar, despachar y entregar (descuenta el stock) o cancelar (libera la reserva).
 */
export function OrdersPage() {
  const [view, setView] = useState<'open' | 'closed'>('open');
  const [openId, setOpenId] = useState<string | null>(null);
  const orders = useOrders(view);

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" wrap gap="small">
        <Typography.Title level={2} style={{ margin: 0 }}>
          Pedidos
        </Typography.Title>
        <Segmented<'open' | 'closed'>
          aria-label="Pedidos"
          value={view}
          onChange={setView}
          options={[
            { value: 'open', label: 'Abiertos' },
            { value: 'closed', label: 'Cerrados' },
          ]}
        />
      </Flex>
      <QueryHandoff query={orders}>
        <ScrollRegion label="Pedidos" minWidth={640}>
          <Table<OrderSummary>
            rowKey="id"
            dataSource={orders.data ?? []}
            locale={{ emptyText: <Empty description="No hay pedidos" /> }}
            onRow={(o) => ({
              onClick: () => {
                setOpenId(o.id);
              },
              style: { cursor: 'pointer' },
            })}
            columns={[
              {
                title: 'Pedido',
                dataIndex: 'number',
                render: (n: number, o) => (
                  // Botón: la fila sola no se puede abrir con el teclado.
                  <Button
                    type="link"
                    style={{ paddingInline: 0 }}
                    onClick={() => {
                      setOpenId(o.id);
                    }}
                  >
                    #{n}
                  </Button>
                ),
              },
              {
                title: 'Cliente',
                render: (_, o) => (
                  <Flex vertical>
                    <span>{o.customerName ?? 'Sin nombre'}</span>
                  </Flex>
                ),
              },
              { title: 'Zona', dataIndex: 'zone' },
              { title: 'Total', dataIndex: 'total', align: 'right', render: money },
              {
                title: 'Estado',
                render: (_, o) => statusTag(o.status),
              },
              {
                title: 'Actualizado',
                dataIndex: 'updatedAt',
                render: (d: Date) => dayjs(d).format('DD/MM HH:mm'),
              },
            ]}
          />
        </ScrollRegion>
      </QueryHandoff>
      {openId && (
        <OrderDrawer
          id={openId}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
    </Flex>
  );
}

function OrderDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const order = useOrder(id);
  const action = useOrderAction(id);
  const canManage = useCan('orders.manage');
  const isPhone = useIsPhone();
  const { message } = App.useApp();
  const [asking, setAsking] = useState<{
    title: string;
    run: (reason: string) => OrderAction;
  } | null>(null);
  const [reason, setReason] = useState('');
  const data = order.data;

  const run = (a: OrderAction, done: string, after?: () => void) => {
    action.mutate(a, {
      onSuccess: () => {
        void message.success(done);
        after?.();
      },
      onError: (e) => void message.error(errorMessage(e)),
    });
  };

  const steps: {
    kind: 'paid' | 'prepare' | 'dispatch' | 'deliver';
    label: string;
    from: PanelOrderStatus[];
  }[] = [
    { kind: 'paid', label: 'Marcar pagado', from: ['confirmed', 'payment_reported'] },
    { kind: 'prepare', label: 'Preparando', from: ['paid'] },
    { kind: 'dispatch', label: 'En camino', from: ['paid', 'preparing'] },
    { kind: 'deliver', label: 'Entregado', from: ['paid', 'preparing', 'on_the_way'] },
  ];
  const cancellable: PanelOrderStatus[] = [
    'confirmed',
    'payment_reported',
    'paid',
    'preparing',
    'on_the_way',
  ];

  return (
    <Drawer
      open
      onClose={onClose}
      size={isPhone ? '100%' : 720}
      title={data ? `Pedido #${data.number}` : 'Pedido'}
      loading={order.isLoading}
      extra={data && statusTag(data.status)}
    >
      <QueryError query={order} />
      {data && (
        <Flex vertical gap="middle">
          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'c',
                label: 'Cliente',
                children: data.customerName ?? 'Sin nombre',
              },
              ...(data.address ? [{ key: 'a', label: 'Dirección', children: data.address }] : []),
              { key: 'z', label: 'Zona', children: data.zone ?? '—' },
              {
                key: 't',
                label: 'Total',
                children: `${money(data.total)} (envío ${money(data.deliveryFee ?? 0)})`,
              },
              ...(data.status === 'confirmed' && data.reservedUntil
                ? [
                    {
                      key: 'r',
                      label: 'Reserva hasta',
                      children: dayjs(data.reservedUntil).format('DD/MM HH:mm'),
                    },
                  ]
                : []),
              ...(data.cancelReason
                ? [{ key: 'm', label: 'Motivo de cancelación', children: data.cancelReason }]
                : []),
            ]}
          />

          <Table
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={data.lines}
            columns={[
              { title: 'Producto', dataIndex: 'product' },
              { title: 'Cantidad', dataIndex: 'quantity', align: 'right', render: qty },
              {
                title: 'Precio',
                dataIndex: 'unitPrice',
                align: 'right',
                render: (p: number | null) => (p === null ? '—' : money(p)),
              },
            ]}
          />

          {canManage && (
            <Flex gap="small" wrap>
              {steps
                .filter((s) => s.from.includes(data.status))
                .map((s) => (
                  <ProgressButton
                    key={s.kind}
                    type={s.kind === 'deliver' ? 'primary' : 'default'}
                    busy={action.isPending && action.variables.kind === s.kind}
                    disabled={action.isPending && action.variables.kind !== s.kind}
                    onClick={() => {
                      run(
                        { kind: s.kind },
                        s.kind === 'paid' ? 'Pago registrado' : `Pedido ${s.label.toLowerCase()}`,
                      );
                    }}
                  >
                    {s.label}
                  </ProgressButton>
                ))}
              {cancellable.includes(data.status) && (
                <Button
                  danger
                  onClick={() => {
                    setAsking({
                      title: 'Cancelar el pedido',
                      run: (why) => ({ kind: 'cancel', reason: why }),
                    });
                  }}
                >
                  Cancelar pedido
                </Button>
              )}
            </Flex>
          )}

          <Card size="small" title="Historial">
            <Timeline
              items={data.events.map((e) => ({
                key: e.id,
                content: (
                  <Flex vertical>
                    <span>
                      {eventLabel(e.status)} · {dayjs(e.createdAt).format('DD/MM HH:mm')}
                      {e.userName ? ` · ${e.userName}` : ''}
                    </span>
                    {e.note && <Typography.Text type="secondary">{e.note}</Typography.Text>}
                  </Flex>
                ),
              }))}
            />
          </Card>
        </Flex>
      )}
      <Modal
        open={asking !== null}
        title={asking?.title}
        cancelText="Volver"
        onCancel={() => {
          setAsking(null);
          setReason('');
        }}
        footer={progressFooter({
          busy: action.isPending,
          okText: 'Confirmar',
          danger: true,
          disabled: reason.trim().length < 3,
          onOk: () => {
            if (!asking) return;
            run(asking.run(reason.trim()), 'Pedido cancelado', () => {
              setAsking(null);
              setReason('');
            });
          },
        })}
      >
        <Input.TextArea
          aria-label="Motivo"
          placeholder="Motivo (queda en el historial del pedido)"
          maxLength={200}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
      </Modal>
    </Drawer>
  );
}
