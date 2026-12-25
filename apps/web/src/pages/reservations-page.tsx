import {
  FULFILLMENT_LABELS,
  ORDER_STATUS_LABELS,
  type Reservation,
  type ReservationView,
} from '@fasttrack/shared';
import {
  App,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Grid,
  Input,
  InputNumber,
  Modal,
  Select,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { QueryHandoff } from '../components/query-handoff.js';
import { ScrollRegion } from '../components/scroll-region.js';
import { ProgressButton, progressFooter } from '../craft/index.js';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useCan } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import {
  useReservationAction,
  useReservationDays,
  useReservations,
  useReservationsSummary,
  type ReservationAction,
} from '../api/reservations.js';
import {
  expiresIn,
  isUrgent,
  partialLines,
  productName,
  withProduct,
} from './reservations-view.js';
import { formatMoney, formatQty } from './stock-forms.js';

const money = (n: number) => formatMoney(String(n));
const qty = (n: number) => formatQty(String(n));
const day = (d: string | null) => (d ? dayjs(d).format('ddd DD/MM') : '—');
const statusLabel = (s: string) =>
  (ORDER_STATUS_LABELS as Record<string, string | undefined>)[s] ?? s;
const useIsPhone = () => Grid.useBreakpoint().md === false;

/** La hora actual, puesta al día cada `ms`: mueve la cuenta regresiva de «vence en». */
function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, ms);
    return () => {
      clearInterval(timer);
    };
  }, [ms]);
  return now;
}

const VIEWS: { key: ReservationView; label: string }[] = [
  { key: 'pickup', label: 'Para retirar' },
  { key: 'delivery', label: 'Para enviar' },
  { key: 'expired', label: 'Vencidas' },
];

/**
 * Reservados (Hito 13): lo que el bot guardó para retirar en el local o enviar. Retirado vende lo
 * reservado (total o parcial), Extender cambia el día, Liberar devuelve el stock con un motivo y
 * Reactivar vuelve a reservar una vencida. Los envíos se gestionan en Pedidos (pago y entrega).
 */
export function ReservationsPage() {
  const [params, setParams] = useSearchParams();
  const view = VIEWS.find((v) => v.key === params.get('vista'))?.key ?? 'pickup';
  const productId = params.get('producto');
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useReservations(view);
  const summary = useReservationsSummary(true).data;
  const now = useNow();
  const all = list.data ?? [];
  const rows = withProduct(all, productId);
  const filterName = productId ? (productName(all, productId) ?? 'ese producto') : null;
  const open = all.find((r) => r.id === openId) ?? null;

  const counts: Record<ReservationView, number | undefined> = {
    pickup: summary?.pickup,
    delivery: summary?.delivery,
    expired: summary?.expiredToday,
  };

  const setParam = (key: string, value: string | null) => {
    setParams(
      (p) => {
        if (value === null) p.delete(key);
        else p.set(key, value);
        return p;
      },
      { replace: true },
    );
  };

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={2} style={{ margin: 0 }}>
        Reservados
      </Typography.Title>
      <Tabs
        activeKey={view}
        onChange={(key) => {
          setParam('vista', key === 'pickup' ? null : key);
        }}
        items={VIEWS.map((v) => ({
          key: v.key,
          label: (
            <>
              {v.label}
              {counts[v.key] ? ` (${String(counts[v.key])})` : ''}
            </>
          ),
        }))}
      />
      {filterName && (
        <Flex>
          <Tag
            closable
            onClose={() => {
              setParam('producto', null);
            }}
          >
            Con {filterName}
          </Tag>
        </Flex>
      )}
      <QueryHandoff query={list}>
        <ScrollRegion label="Reservados" minWidth={720}>
          <Table<Reservation>
            rowKey="id"
            dataSource={rows}
            locale={{
              emptyText: (
                <Empty
                  description={view === 'expired' ? 'No hay reservas vencidas' : 'No hay reservas'}
                />
              ),
            }}
            onRow={(r) => ({
              onClick: () => {
                setOpenId(r.id);
              },
              style: { cursor: 'pointer' },
            })}
            columns={[
              {
                title: 'Reserva',
                dataIndex: 'number',
                render: (n: number, r) => (
                  // Botón: la fila sola no se puede abrir con el teclado.
                  <Button
                    type="link"
                    style={{ paddingInline: 0 }}
                    onClick={() => {
                      setOpenId(r.id);
                    }}
                  >
                    #{n}
                  </Button>
                ),
              },
              { title: 'Día', dataIndex: 'scheduledFor', render: day },
              {
                title: view === 'expired' ? 'Venció' : 'Vence',
                key: 'until',
                render: (_, r) =>
                  view === 'expired' ? (
                    dayjs(r.closedAt ?? r.reservedUntil).format('DD/MM HH:mm')
                  ) : r.reservedUntil ? (
                    <Typography.Text
                      {...(isUrgent(r.reservedUntil, now) ? { type: 'danger' } : {})}
                    >
                      {expiresIn(r.reservedUntil, now)}
                    </Typography.Text>
                  ) : (
                    <Typography.Text type="secondary">{statusLabel(r.status)}</Typography.Text>
                  ),
              },
              {
                title: 'Cliente',
                key: 'customer',
                render: (_, r) => (
                  <Flex vertical>
                    <span>{r.customerName ?? 'Sin nombre'}</span>
                  </Flex>
                ),
              },
              {
                title: 'Productos',
                key: 'lines',
                render: (_, r) =>
                  r.lines.map((l) => `${qty(l.quantity)} × ${l.product}`).join(', '),
              },
              { title: 'Total', dataIndex: 'total', align: 'right', render: money },
            ]}
          />
        </ScrollRegion>
      </QueryHandoff>
      {open && (
        <ReservationDrawer
          reservation={open}
          now={now}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
    </Flex>
  );
}

type Asking = 'pickup-partial' | 'extend' | 'reactivate' | 'release' | null;

function ReservationDrawer({
  reservation: r,
  now,
  onClose,
}: {
  reservation: Reservation;
  now: Date;
  onClose: () => void;
}) {
  const canManage = useCan('orders.manage');
  const isPhone = useIsPhone();
  const { message, modal } = App.useApp();
  const action = useReservationAction(r.id);
  const [asking, setAsking] = useState<Asking>(null);
  const days = useReservationDays(asking === 'extend' || asking === 'reactivate');
  const [reason, setReason] = useState('');
  const [newDay, setNewDay] = useState<string | null>(null);
  const [taken, setTaken] = useState<Record<string, number>>({});
  const isPickup = r.fulfillment === 'pickup';
  const isOpen = r.status === 'confirmed';
  const isExpired = r.status === 'expired';

  // Con `mutateAsync`: si la lista se refresca antes, la reserva sale de la vista y este panel se
  // desmonta, y los avisos de `mutate` no correrían.
  const run = async (a: ReservationAction, done: string) => {
    try {
      await action.mutateAsync(a);
    } catch (e) {
      void message.error(errorMessage(e));
      return;
    }
    void message.success(done);
    setAsking(null);
    setReason('');
    setNewDay(null);
    setTaken({});
    if (a.kind === 'pickup' || a.kind === 'release' || a.kind === 'reactivate') onClose();
  };

  const confirmPickup = async () => {
    const ok = await modal.confirm({
      title: `¿Retiró todo lo de la reserva #${r.number}?`,
      content: `Se registra la venta por ${money(r.total)}; se cobra en el mostrador.`,
      okText: 'Sí, retirado',
      cancelText: 'Volver',
    });
    if (ok) await run({ kind: 'pickup' }, 'Retirado: venta registrada');
  };

  const partial = partialLines(r, taken);

  return (
    <Drawer
      open
      onClose={onClose}
      size={isPhone ? '100%' : 640}
      title={`Reserva #${r.number}`}
      extra={<Tag>{FULFILLMENT_LABELS[r.fulfillment]}</Tag>}
    >
      <Flex vertical gap="middle">
        <Descriptions
          size="small"
          column={1}
          items={[
            {
              key: 'c',
              label: 'Cliente',
              children: r.customerName ?? 'Sin nombre',
            },
            { key: 'd', label: 'Día', children: day(r.scheduledFor) },
            ...(r.reservedUntil && !isExpired
              ? [
                  {
                    key: 'v',
                    label: 'Vence',
                    children: `${dayjs(r.reservedUntil).format('DD/MM HH:mm')} (${expiresIn(r.reservedUntil, now) ?? ''})`,
                  },
                ]
              : []),
            ...(r.zone ? [{ key: 'z', label: 'Zona', children: r.zone }] : []),
            {
              key: 's',
              label: 'Estado',
              children: statusLabel(r.status),
            },
            { key: 't', label: 'Total', children: money(r.total) },
          ]}
        />
        <Table
          rowKey="productId"
          size="small"
          pagination={false}
          dataSource={r.lines}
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

        {!isPickup && (
          <Typography.Text>
            El envío (pago, preparación y entrega) se gestiona en <Link to="/pedidos">Pedidos</Link>
            .
          </Typography.Text>
        )}

        {canManage && isPickup && isOpen && (
          <Flex gap="small" wrap>
            <ProgressButton
              type="primary"
              busy={action.isPending}
              onClick={() => void confirmPickup()}
            >
              Retirado
            </ProgressButton>
            <Button
              onClick={() => {
                setAsking('pickup-partial');
              }}
            >
              Retiró una parte
            </Button>
            <Button
              onClick={() => {
                setAsking('extend');
              }}
            >
              Extender
            </Button>
            <Button
              danger
              onClick={() => {
                setAsking('release');
              }}
            >
              Liberar
            </Button>
          </Flex>
        )}
        {canManage && isPickup && isExpired && (
          <Flex gap="small" wrap>
            <Button
              type="primary"
              onClick={() => {
                setAsking('reactivate');
              }}
            >
              Reactivar
            </Button>
          </Flex>
        )}
      </Flex>

      <Modal
        open={asking === 'pickup-partial'}
        title="¿Cuánto se llevó?"
        cancelText="Volver"
        onCancel={() => {
          setAsking(null);
          setTaken({});
        }}
        footer={progressFooter({
          busy: action.isPending,
          okText: 'Registrar retiro',
          onOk: () => {
            void run(
              partial ? { kind: 'pickup', lines: partial } : { kind: 'pickup' },
              'Retirado: venta registrada y el resto liberado',
            );
          },
        })}
      >
        <Flex vertical gap="small">
          <Typography.Text type="secondary">
            Lo que no se lleva vuelve al stock disponible.
          </Typography.Text>
          {r.lines.map((l) => (
            <Flex key={l.productId} justify="space-between" align="center" gap="small">
              <span>{l.product}</span>
              <InputNumber
                aria-label={`Se llevó de ${l.product}`}
                min={0}
                max={l.quantity}
                value={taken[l.productId] ?? l.quantity}
                onChange={(v) => {
                  setTaken((t) => ({ ...t, [l.productId]: v ?? 0 }));
                }}
              />
            </Flex>
          ))}
        </Flex>
      </Modal>

      <Modal
        open={asking === 'extend' || asking === 'reactivate'}
        title={asking === 'reactivate' ? 'Reactivar la reserva' : 'Extender la reserva'}
        cancelText="Volver"
        onCancel={() => {
          setAsking(null);
          setNewDay(null);
        }}
        footer={progressFooter({
          busy: action.isPending,
          okText: asking === 'reactivate' ? 'Reactivar' : 'Extender',
          disabled: newDay === null,
          onOk: () => {
            if (!newDay || (asking !== 'extend' && asking !== 'reactivate')) return;
            void run(
              { kind: asking, scheduledFor: newDay },
              asking === 'reactivate' ? 'Reserva reactivada' : 'Reserva extendida',
            );
          },
        })}
      >
        <Flex vertical gap="small">
          {asking === 'reactivate' && (
            <Typography.Text type="secondary">
              Vuelve a reservar los productos si hay disponible.
            </Typography.Text>
          )}
          <Select
            aria-label="Nuevo día"
            placeholder="Elegí el día"
            loading={days.isLoading}
            value={newDay}
            onChange={setNewDay}
            options={(days.data ?? []).map((d) => ({
              value: d.date,
              label: `${d.label} (hasta las ${d.closesAt})`,
            }))}
          />
        </Flex>
      </Modal>

      <Modal
        open={asking === 'release'}
        title="Liberar la reserva"
        cancelText="Volver"
        onCancel={() => {
          setAsking(null);
          setReason('');
        }}
        footer={progressFooter({
          busy: action.isPending,
          okText: 'Liberar',
          danger: true,
          disabled: reason.trim().length < 3,
          onOk: () => {
            void run(
              { kind: 'release', reason: reason.trim() },
              'Reserva liberada: el stock volvió',
            );
          },
        })}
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
