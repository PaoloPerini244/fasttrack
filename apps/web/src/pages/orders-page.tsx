import {
  ORDER_STATUS_LABELS,
  type OrderSummary,
  type PanelOrderStatus,
  type PaymentReceipt,
} from '@fasttrack/shared';
import {
  App,
  Badge,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Grid,
  Image,
  Input,
  Modal,
  Segmented,
  Table,
  Tag,
  Timeline,
  Typography,
} from 'antd';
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
 * Pedidos del bot de WhatsApp (Hito 9): el comprobante lo lee Claude pero lo aprueba una persona;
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
      <Table<OrderSummary>
        rowKey="id"
        loading={orders.isLoading}
        dataSource={orders.data ?? []}
        scroll={{ x: 640 }}
        locale={{ emptyText: <Empty description="No hay pedidos" /> }}
        onRow={(o) => ({
          onClick: () => {
            setOpenId(o.id);
          },
          style: { cursor: 'pointer' },
        })}
        columns={[
          { title: 'Pedido', dataIndex: 'number', render: (n: number) => `#${n}` },
          {
            title: 'Cliente',
            render: (_, o) => (
              <Flex vertical>
                <span>{o.customerName ?? 'Sin nombre'}</span>
                <Typography.Text type="secondary">{o.customerPhone}</Typography.Text>
              </Flex>
            ),
          },
          { title: 'Zona', dataIndex: 'zone' },
          { title: 'Total', dataIndex: 'total', align: 'right', render: money },
          {
            title: 'Estado',
            render: (_, o) => (
              <Badge count={o.pendingReceipts} size="small" title="Comprobantes sin revisar">
                {statusTag(o.status)}
              </Badge>
            ),
          },
          {
            title: 'Actualizado',
            dataIndex: 'updatedAt',
            render: (d: Date) => dayjs(d).format('DD/MM HH:mm'),
          },
        ]}
      />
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

  const run = (a: OrderAction, done: string) => {
    action.mutate(a, {
      onSuccess: () => void message.success(done),
      onError: (e) => void message.error(errorMessage(e)),
    });
  };

  const steps: {
    kind: 'prepare' | 'dispatch' | 'deliver';
    label: string;
    from: PanelOrderStatus[];
  }[] = [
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
      {data && (
        <Flex vertical gap="middle">
          <Descriptions
            size="small"
            column={1}
            items={[
              {
                key: 'c',
                label: 'Cliente',
                children: `${data.customerName ?? 'Sin nombre'} · ${data.customerPhone ?? ''}`,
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

          {data.receipts.map((r) => (
            <ReceiptCard
              key={r.id}
              receipt={r}
              total={data.total}
              canReview={canManage && r.status === 'pending'}
              busy={action.isPending}
              onApprove={() => {
                run({ kind: 'approve', receiptId: r.id }, 'Pago aprobado: se le avisa al cliente');
              }}
              onReject={() => {
                setAsking({
                  title: 'Rechazar el comprobante',
                  run: (why) => ({ kind: 'reject', receiptId: r.id, reason: why }),
                });
              }}
            />
          ))}

          {canManage && (
            <Flex gap="small" wrap>
              {steps
                .filter((s) => s.from.includes(data.status))
                .map((s) => (
                  <Button
                    key={s.kind}
                    type={s.kind === 'deliver' ? 'primary' : 'default'}
                    loading={action.isPending}
                    onClick={() => {
                      run({ kind: s.kind }, `Pedido ${s.label.toLowerCase()}`);
                    }}
                  >
                    {s.label}
                  </Button>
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
        okText="Confirmar"
        cancelText="Volver"
        okButtonProps={{ disabled: reason.trim().length < 3, loading: action.isPending }}
        onCancel={() => {
          setAsking(null);
          setReason('');
        }}
        onOk={() => {
          if (!asking) return;
          run(asking.run(reason.trim()), 'Listo: se le avisa al cliente');
          setAsking(null);
          setReason('');
        }}
      >
        <Input.TextArea
          aria-label="Motivo"
          placeholder="Motivo (lo ve el cliente)"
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

function ReceiptCard({
  receipt: r,
  total,
  canReview,
  busy,
  onApprove,
  onReject,
}: {
  receipt: PaymentReceipt;
  total: number;
  canReview: boolean;
  busy: boolean;
  onApprove: () => void;
  onReject: () => void;
}) {
  const status = { pending: 'Sin revisar', approved: 'Aprobado', rejected: 'Rechazado' }[r.status];
  return (
    <Card
      size="small"
      title={`Comprobante · ${dayjs(r.createdAt).format('DD/MM HH:mm')}`}
      extra={
        <Tag
          color={
            r.status === 'approved' ? 'success' : r.status === 'rejected' ? 'error' : 'warning'
          }
        >
          {status}
        </Tag>
      }
      {...(canReview
        ? {
            actions: [
              <Button key="ok" type="primary" loading={busy} onClick={onApprove}>
                Aprobar pago
              </Button>,
              <Button key="no" danger onClick={onReject}>
                Rechazar
              </Button>,
            ],
          }
        : {})}
    >
      <Flex gap="middle" wrap>
        {r.url &&
          (r.contentType === 'application/pdf' ? (
            <Button href={r.url} target="_blank" rel="noreferrer">
              Ver PDF
            </Button>
          ) : (
            <Image src={r.url} width={140} alt="Comprobante de pago" />
          ))}
        <Descriptions
          size="small"
          column={1}
          style={{ flex: 1, minWidth: 220 }}
          items={[
            {
              key: 'm',
              label: 'Monto',
              children:
                r.amount === null
                  ? '—'
                  : `${money(r.amount)}${Math.abs(r.amount - total) >= 0.01 ? ` (pedido ${money(total)})` : ''}`,
            },
            { key: 'f', label: 'Fecha', children: r.paidOn ?? '—' },
            { key: 'd', label: 'Destino', children: r.destination ?? '—' },
            { key: 'o', label: 'Operación', children: r.operationNumber ?? '—' },
            { key: 'p', label: 'Pagó', children: r.payerName ?? '—' },
          ]}
        />
      </Flex>
      {(r.issues.length > 0 || r.rejectReason) && (
        <Flex gap={4} wrap style={{ marginTop: 8 }}>
          {r.issues.map((i) => (
            <Tag key={i} color="warning">
              {i}
            </Tag>
          ))}
          {r.rejectReason && <Tag color="error">Rechazado: {r.rejectReason}</Tag>}
        </Flex>
      )}
    </Card>
  );
}
