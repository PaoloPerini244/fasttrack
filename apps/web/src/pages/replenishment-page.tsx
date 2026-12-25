import {
  MAIL_STATUS_LABELS,
  REPLENISHMENT_FREQUENCIES,
  REPLENISHMENT_FREQUENCY_LABELS,
  REPLENISHMENT_HOURS,
  WEEKDAY_LABELS,
  type ReplenishmentFrequency,
  type ReplenishmentItem,
  type ReplenishmentOrder,
  type ReplenishmentSettings,
  type ReplenishmentSettingsData,
} from '@fasttrack/shared';
import {
  Alert,
  App,
  Button,
  Card,
  Flex,
  Segmented,
  Select,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { Handoff, ProgressButton, SavedPulse, TableSkeleton } from '../craft/index.js';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useCan } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import {
  useExcludeItem,
  useReplenishmentItems,
  useReplenishmentOrders,
  useReplenishmentSettings,
  useSaveReplenishmentSettings,
} from '../api/replenishment.js';
import { DemoMailCard } from './demo-mail.js';
import { SupplierDrafts } from './supplier-drafts.js';

const fmtQty = (q: string) => Number(q).toLocaleString('es-AR', { maximumFractionDigits: 3 });
const hours = Array.from(
  { length: REPLENISHMENT_HOURS.max - REPLENISHMENT_HOURS.min + 1 },
  (_, i) => REPLENISHMENT_HOURS.min + i,
);
const MAIL_COLORS: Record<string, string> = {
  queued: 'processing',
  sent: 'success',
  blocked: 'warning',
  failed: 'error',
};

/**
 * Reposición automática (Hito R4): cada cuánto se le pide a los proveedores, lo que se acumula para
 * el próximo pedido, el historial de lo enviado y las recepciones que mandó el proveedor por revisar.
 */
export function ReplenishmentPage() {
  const canReceive = useCan('stock.receive');
  const demoMail = useReplenishmentSettings().data?.demoMail ?? false;
  return (
    <Flex vertical gap={16}>
      <div>
        <Typography.Title level={3} style={{ margin: 0 }}>
          Reposición
        </Typography.Title>
        <Typography.Text type="secondary">
          Lo que queda bajo el mínimo se anota solo y, cuando toca, sale un mail a cada proveedor
          pidiendo hasta el máximo.
        </Typography.Text>
      </div>
      {demoMail && <DemoMailCard />}
      <SettingsCard />
      <Tabs
        items={[
          { key: 'pendiente', label: 'Próximo pedido', children: <ItemsTab /> },
          { key: 'historial', label: 'Pedidos enviados', children: <HistoryTab /> },
          {
            key: 'recepciones',
            label: 'Recepciones por revisar',
            children: <SupplierDrafts canReceive={canReceive} />,
          },
        ]}
      />
    </Flex>
  );
}

function SettingsCard() {
  const settings = useReplenishmentSettings();
  if (settings.isError && !settings.data)
    return <Alert type="error" showIcon title={errorMessage(settings.error)} />;
  if (!settings.data) return <Card size="small" loading />;
  return <SettingsForm settings={settings.data} />;
}

function SettingsForm({ settings }: { settings: ReplenishmentSettings }) {
  const save = useSaveReplenishmentSettings();
  const canManage = useCan('replenishment.manage');
  const { message } = App.useApp();
  // Solo lo que se cambió: si la consulta se refresca, lo guardado se pone al día sin pisar lo editado.
  const [edits, setEdits] = useState<Partial<ReplenishmentSettingsData>>({});
  const { enabled, frequency, weekday, monthday, hour } = settings;
  const draft: ReplenishmentSettingsData = {
    enabled,
    frequency,
    weekday,
    monthday,
    hour,
    ...edits,
  };
  const set = (patch: Partial<ReplenishmentSettingsData>) => {
    setEdits((e) => ({ ...e, ...patch }));
  };
  const [savedAt, setSavedAt] = useState(0);
  const next = settings.nextRunAt;
  const onSave = () => {
    save.mutate(draft, {
      onSuccess: () => {
        setEdits((e) => (e === edits ? {} : e));
        setSavedAt(Date.now());
      },
      onError: (e) => void message.error(errorMessage(e)),
    });
  };

  return (
    <Card size="small" title="Cada cuánto se pide">
      <Flex vertical gap={12}>
        <Flex gap={12} wrap align="center">
          <Switch
            aria-label="Pedidos automáticos"
            checked={draft.enabled}
            disabled={!canManage}
            onChange={(enabled) => {
              set({ enabled });
            }}
          />
          <Typography.Text>
            {draft.enabled ? 'Pedidos automáticos activos' : 'Apagado'}
          </Typography.Text>
        </Flex>
        <Flex gap={12} wrap align="center">
          <Segmented<ReplenishmentFrequency>
            value={draft.frequency}
            disabled={!canManage}
            options={REPLENISHMENT_FREQUENCIES.map((f) => ({
              value: f,
              label: REPLENISHMENT_FREQUENCY_LABELS[f],
            }))}
            onChange={(frequency) => {
              set({ frequency });
            }}
          />
          {draft.frequency === 'weekly' && (
            <Select
              aria-label="Día de la semana"
              style={{ width: 140 }}
              value={draft.weekday}
              disabled={!canManage}
              options={WEEKDAY_LABELS.map((label, i) => ({ value: i + 1, label }))}
              onChange={(weekday) => {
                set({ weekday });
              }}
            />
          )}
          {draft.frequency === 'monthly' && (
            <Select
              aria-label="Día del mes"
              style={{ width: 140 }}
              value={draft.monthday}
              disabled={!canManage}
              options={Array.from({ length: 31 }, (_, i) => ({
                value: i + 1,
                label: i === 30 ? 'Día 31 (o el último)' : `Día ${String(i + 1)}`,
              }))}
              onChange={(monthday) => {
                set({ monthday });
              }}
            />
          )}
          <Select
            aria-label="Hora"
            style={{ width: 110 }}
            value={draft.hour}
            disabled={!canManage}
            options={hours.map((h) => ({ value: h, label: `${String(h).padStart(2, '0')}:00` }))}
            onChange={(hour) => {
              set({ hour });
            }}
          />
          {canManage && (
            <ProgressButton type="primary" busy={save.isPending} onClick={onSave}>
              Guardar
            </ProgressButton>
          )}
          <SavedPulse at={savedAt} />
        </Flex>
        <Typography.Text type="secondary">
          {next
            ? `Próximo envío: ${dayjs(next).format('dddd D/M [a las] HH:mm')}.`
            : 'Activalo para que los pedidos salgan solos.'}{' '}
          {!canManage && 'Solo el dueño cambia la frecuencia.'}
        </Typography.Text>
      </Flex>
    </Card>
  );
}

function ItemsTab() {
  const items = useReplenishmentItems();
  const exclude = useExcludeItem();
  const canManage = useCan('replenishment.manage');
  const { message } = App.useApp();
  const missing = (items.data ?? []).filter((i) => !i.supplierEmail && !i.excluded);
  return (
    <Flex vertical gap={12}>
      {items.isError && <Alert type="error" showIcon title={errorMessage(items.error)} />}
      {missing.length > 0 && (
        <Alert
          type="warning"
          showIcon
          title={`${String(missing.length)} producto(s) no se van a pedir: no tienen proveedor principal con mail.`}
          description="Cargá el proveedor principal en Catálogo y el mail del proveedor."
        />
      )}
      <Handoff loading={items.isPending} skeleton={<TableSkeleton />}>
        <Table<ReplenishmentItem>
          rowKey="id"
          size="small"
          dataSource={items.data ?? []}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: 'No hay nada bajo el mínimo' }}
          columns={[
            {
              title: 'Producto',
              render: (_, r) => (
                <Typography.Text delete={r.excluded}>
                  {r.productName} <Typography.Text type="secondary">{r.sku}</Typography.Text>
                </Typography.Text>
              ),
            },
            { title: 'Sucursal', dataIndex: 'branchName' },
            {
              title: 'Proveedor',
              render: (_, r) =>
                r.supplierEmail ? (
                  r.supplierName
                ) : (
                  <Tag color="warning">Sin proveedor con mail</Tag>
                ),
            },
            { title: 'Disponible', align: 'right', render: (_, r) => fmtQty(r.available) },
            { title: 'Ya pedido', align: 'right', render: (_, r) => fmtQty(r.onOrder) },
            { title: 'A pedir', align: 'right', render: (_, r) => <b>{fmtQty(r.suggested)}</b> },
            {
              title: 'Desde',
              render: (_, r) => dayjs(r.firstSeenAt).format('D/M HH:mm'),
            },
            ...(canManage
              ? [
                  {
                    title: '',
                    key: 'action',
                    render: (_: unknown, r: ReplenishmentItem) => (
                      <Button
                        size="small"
                        type="link"
                        onClick={() => {
                          exclude.mutate(
                            { id: r.id, excluded: !r.excluded },
                            { onError: (e) => void message.error(errorMessage(e)) },
                          );
                        }}
                      >
                        {r.excluded ? 'Volver a sumar' : 'Sacar de este pedido'}
                      </Button>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </Handoff>
    </Flex>
  );
}

function HistoryTab() {
  const orders = useReplenishmentOrders();
  return (
    <Flex vertical gap={12}>
      {orders.isError && <Alert type="error" showIcon title={errorMessage(orders.error)} />}
      <Handoff loading={orders.isPending} skeleton={<TableSkeleton />}>
        <Table<ReplenishmentOrder>
          rowKey="id"
          size="small"
          dataSource={orders.data ?? []}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: 'Todavía no salió ningún pedido automático' }}
          columns={[
            { title: 'Orden', render: (_, o) => `OC-${String(o.number).padStart(5, '0')}` },
            { title: 'Enviado', render: (_, o) => dayjs(o.sentAt).format('D/M/YYYY HH:mm') },
            { title: 'Proveedor', dataIndex: 'supplierName' },
            { title: 'A', render: (_, o) => o.to ?? '—' },
            { title: 'Sucursal', dataIndex: 'branchName' },
            {
              title: 'Qué',
              render: (_, o) =>
                o.lines.map((l) => `${l.productName} × ${fmtQty(l.quantity)}`).join(', '),
            },
            {
              title: 'Mail',
              render: (_, o) =>
                o.mailStatus ? (
                  <Tag color={MAIL_COLORS[o.mailStatus] ?? 'default'}>
                    {MAIL_STATUS_LABELS[o.mailStatus] ?? o.mailStatus}
                  </Tag>
                ) : (
                  '—'
                ),
            },
          ]}
        />
      </Handoff>
    </Flex>
  );
}
