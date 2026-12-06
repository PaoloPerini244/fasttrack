import { PlusOutlined, SettingOutlined } from '@ant-design/icons';
import {
  COUNT_SCOPE_LABELS,
  COUNT_SCOPES,
  COUNT_STATUS_LABELS,
  type Count,
  type CountStatus,
  type StockSettings,
} from '@fasttrack/shared';
import {
  Alert,
  App,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Form,
  Grid,
  Input,
  InputNumber,
  Modal,
  Select,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { ScrollRegion } from '../components/scroll-region.js';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useCan, useMe } from '../api/auth.js';
import { useCategories } from '../api/catalog.js';
import { errorMessage } from '../api/client.js';
import {
  lookupCode,
  useCount,
  useCountAction,
  useCounts,
  useSaveStockSettings,
  useStartCount,
  useStockSettings,
} from '../api/operations.js';
import { newIdempotencyKey } from '../api/stock.js';
import { ScanInput } from '../components/scan-input.js';
import { formatMoney, formatQty, LocationSelect } from './stock-forms.js';

const STATUS_COLOR: Record<CountStatus, string> = {
  counting: 'processing',
  recount: 'warning',
  review: 'purple',
  approved: 'success',
  cancelled: 'default',
};
export const countLabel = (n: number) => `INV-${String(n).padStart(5, '0')}`;

/** Inventario físico ciego: se cuenta escaneando y el encargado o el dueño aprueba el ajuste. */
export function CountsPage() {
  const counts = useCounts();
  const canApprove = useCan('counts.approve');
  const isOwner = useMe().data?.role === 'owner';
  const [starting, setStarting] = useState(false);
  const [settings, setSettings] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" wrap gap="small">
        <Typography.Title level={2} style={{ margin: 0 }}>
          Inventario físico
        </Typography.Title>
        <Flex gap="small" wrap>
          {isOwner && (
            <Button
              icon={<SettingOutlined />}
              onClick={() => {
                setSettings(true);
              }}
            >
              Umbrales
            </Button>
          )}
          {canApprove && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setStarting(true);
              }}
            >
              Nuevo conteo
            </Button>
          )}
        </Flex>
      </Flex>
      <Table
        rowKey="id"
        loading={counts.isLoading}
        dataSource={counts.data ?? []}
        scroll={{ x: 600 }}
        onRow={(c) => ({
          onClick: () => {
            setOpenId(c.id);
          },
          style: { cursor: 'pointer' },
        })}
        locale={{ emptyText: <Empty description="Todavía no hay conteos" /> }}
        columns={[
          {
            title: 'Conteo',
            dataIndex: 'number',
            render: (n: number, c) => (
              // Botón y no enlace: abre el detalle sin navegar y se alcanza con el teclado.
              <Button
                type="link"
                style={{ padding: 0, height: 'auto' }}
                onClick={() => {
                  setOpenId(c.id);
                }}
              >
                {countLabel(n)}
              </Button>
            ),
          },
          { title: 'Ubicación', dataIndex: 'locationName' },
          {
            title: 'Alcance',
            key: 'scope',
            render: (_, c) => (c.scope === 'cycle' ? (c.categoryName ?? 'Cíclico') : 'Total'),
          },
          {
            title: 'Estado',
            dataIndex: 'status',
            render: (s: CountStatus) => <Tag color={STATUS_COLOR[s]}>{COUNT_STATUS_LABELS[s]}</Tag>,
          },
          {
            title: 'Inicio',
            dataIndex: 'createdAt',
            render: (d: Date) => dayjs(d).format('DD/MM/YYYY HH:mm'),
          },
        ]}
      />
      {starting && (
        <StartCountModal
          onClose={(id) => {
            setStarting(false);
            if (id) setOpenId(id);
          }}
        />
      )}
      {settings && (
        <SettingsModal
          onClose={() => {
            setSettings(false);
          }}
        />
      )}
      {openId && (
        <CountDrawer
          id={openId}
          onClose={() => {
            setOpenId(null);
          }}
        />
      )}
    </Flex>
  );
}

interface StartForm {
  locationId: string;
  scope: (typeof COUNT_SCOPES)[number];
  categoryId?: string;
  notes?: string;
}

function StartCountModal({ onClose }: { onClose: (id?: string) => void }) {
  const [form] = Form.useForm<StartForm>();
  const scope = Form.useWatch('scope', form);
  const categories = useCategories();
  const start = useStartCount();
  const { message } = App.useApp();
  const onFinish = async (values: StartForm) => {
    try {
      const count = await start.mutateAsync(values);
      message.success(`Conteo ${countLabel(count.number)} iniciado`);
      onClose(count.id);
    } catch (err) {
      message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title="Nuevo conteo"
      okText="Iniciar conteo"
      cancelText="Cancelar"
      confirmLoading={start.isPending}
      onOk={() => {
        form.submit();
      }}
      onCancel={() => {
        onClose();
      }}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={{ scope: 'cycle' }}
        onFinish={(v) => void onFinish(v)}
      >
        <Form.Item name="locationId" label="Ubicación" rules={[{ required: true }]}>
          <LocationSelect />
        </Form.Item>
        <Form.Item name="scope" label="Alcance" rules={[{ required: true }]}>
          <Select options={COUNT_SCOPES.map((s) => ({ value: s, label: COUNT_SCOPE_LABELS[s] }))} />
        </Form.Item>
        {scope === 'cycle' && (
          <Form.Item name="categoryId" label="Categoría" rules={[{ required: true }]}>
            <Select
              showSearch={{ optionFilterProp: 'label' }}
              loading={categories.isLoading}
              options={(categories.data ?? [])
                .filter((c) => c.isActive)
                .map((c) => ({ value: c.id, label: c.name }))}
            />
          </Form.Item>
        )}
        <Form.Item name="notes" label="Notas">
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>
        <Typography.Text type="secondary">
          Se toma una foto del saldo teórico. Quien cuenta no lo ve.
        </Typography.Text>
      </Form>
    </Modal>
  );
}

function SettingsModal({ onClose }: { onClose: () => void }) {
  const settings = useStockSettings();
  const save = useSaveStockSettings();
  const [form] = Form.useForm<StockSettings>();
  const { message } = App.useApp();
  const onFinish = async (values: StockSettings) => {
    try {
      await save.mutateAsync(values);
      message.success('Umbrales guardados');
      onClose();
    } catch (err) {
      message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title="Umbrales de conteo y ajuste"
      okText="Guardar"
      cancelText="Cancelar"
      loading={settings.isLoading}
      confirmLoading={save.isPending}
      onOk={() => {
        form.submit();
      }}
      onCancel={onClose}
      destroyOnHidden
    >
      {settings.data && (
        <Form
          form={form}
          layout="vertical"
          initialValues={settings.data}
          onFinish={(v) => void onFinish(v)}
        >
          <Form.Item
            name="recountQuantity"
            label="Recontar si la diferencia pasa (unidades)"
            rules={[{ required: true }]}
          >
            <InputNumber min={0} precision={3} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="recountValue"
            label="Recontar si la diferencia pasa (valor $)"
            rules={[{ required: true }]}
          >
            <InputNumber min={0} precision={2} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="managerAdjustLimit"
            label="El encargado ajusta y aprueba hasta ($)"
            extra="Más arriba, solo el dueño."
            rules={[{ required: true }]}
          >
            <InputNumber min={0} precision={2} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      )}
    </Modal>
  );
}

function CountDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const count = useCount(id);
  const action = useCountAction(id);
  const canScan = useCan('stock.scan');
  const canApprove = useCan('counts.approve');
  const isPhone = Grid.useBreakpoint().md === false;
  const [approveKey] = useState(newIdempotencyKey);
  const [lastScan, setLastScan] = useState<{ ok: boolean; text: string } | null>(null);
  const { message, modal } = App.useApp();
  const data = count.data;
  const counting = data?.status === 'counting' || data?.status === 'recount';

  const run = async (a: Parameters<typeof action.mutateAsync>[0], ok?: string) => {
    try {
      await action.mutateAsync(a);
      if (ok) message.success(ok);
      return true;
    } catch (err) {
      message.error(errorMessage(err));
      return false;
    }
  };
  const onScan = async (code: string) => {
    try {
      const found = await lookupCode(code);
      await action.mutateAsync({
        kind: 'entry',
        body: { productId: found.product.id, quantity: found.quantity, mode: 'add' },
      });
      setLastScan({ ok: true, text: `+${found.quantity} ${found.product.name}` });
    } catch (err) {
      setLastScan({ ok: false, text: errorMessage(err) });
    }
  };
  const submit = () =>
    modal.confirm({
      title: '¿Cerrar el conteo?',
      content: 'Lo que no se contó cuenta como 0.',
      okText: 'Cerrar conteo',
      cancelText: 'Seguir contando',
      onOk: () => run({ kind: 'submit' }),
    });

  return (
    <Drawer
      open
      onClose={onClose}
      size={isPhone ? '100%' : 760}
      title={data ? `${countLabel(data.number)} · ${data.locationName}` : 'Conteo'}
      loading={count.isLoading}
    >
      {data && (
        <Flex vertical gap="middle">
          <Descriptions
            size="small"
            column={isPhone ? 1 : 2}
            items={[
              {
                key: 'estado',
                label: 'Estado',
                children: (
                  <Tag color={STATUS_COLOR[data.status]}>{COUNT_STATUS_LABELS[data.status]}</Tag>
                ),
              },
              {
                key: 'alcance',
                label: 'Alcance',
                children: data.scope === 'cycle' ? (data.categoryName ?? 'Cíclico') : 'Total',
              },
              { key: 'inicio', label: 'Inició', children: data.createdBy ?? '—' },
              ...(data.approvedBy
                ? [{ key: 'aprobo', label: 'Aprobó', children: data.approvedBy }]
                : []),
            ]}
          />
          {counting && canScan && (
            <>
              {data.status === 'recount' && (
                <Alert
                  type="warning"
                  showIcon
                  title="Hay diferencias grandes: recontá los productos marcados"
                />
              )}
              <ScanInput onScan={(c) => void onScan(c)} />
              {lastScan && (
                <Alert
                  type={lastScan.ok ? 'success' : 'error'}
                  showIcon
                  title={lastScan.text}
                  role="status"
                />
              )}
            </>
          )}
          {counting ? (
            <CountingTable
              count={data}
              editable={canScan}
              onSet={(productId, quantity) =>
                void run({ kind: 'entry', body: { productId, quantity, mode: 'set' } })
              }
            />
          ) : (
            <ReviewTable count={data} />
          )}
          <Flex gap="small" wrap>
            {counting && canScan && (
              <Button type="primary" onClick={() => void submit()} loading={action.isPending}>
                Cerrar conteo
              </Button>
            )}
            {data.status === 'review' && canApprove && (
              <Button
                type="primary"
                loading={action.isPending}
                onClick={() =>
                  void run({ kind: 'approve', idempotencyKey: approveKey }, 'Ajuste aprobado')
                }
              >
                Aprobar ajuste
              </Button>
            )}
            {data.status === 'review' && !canApprove && (
              <Typography.Text type="secondary">
                Espera la aprobación del encargado.
              </Typography.Text>
            )}
            {(counting || data.status === 'review') && canApprove && (
              <Button danger onClick={() => void run({ kind: 'cancel' }, 'Conteo anulado')}>
                Anular
              </Button>
            )}
          </Flex>
        </Flex>
      )}
    </Drawer>
  );
}

/** Mientras se cuenta: solo lo contado (ciego). En recuento, solo los productos marcados. */
function CountingTable({
  count,
  editable,
  onSet,
}: {
  count: Count;
  editable: boolean;
  onSet: (productId: string, quantity: number) => void;
}) {
  const recount = count.status === 'recount';
  const lines = recount ? count.lines.filter((l) => l.needsRecount) : count.lines;
  return (
    <Table
      rowKey="productId"
      size="small"
      pagination={false}
      dataSource={lines}
      columns={[
        {
          title: 'Producto',
          key: 'name',
          render: (_, l) => (
            <Flex vertical>
              {l.productName}
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {l.sku}
              </Typography.Text>
            </Flex>
          ),
        },
        {
          title: recount ? 'Recuento' : 'Contado',
          key: 'counted',
          align: 'right',
          render: (_, l) => {
            const value = recount ? l.recount : l.counted;
            return editable ? (
              <InputNumber
                key={value ?? 'vacío'}
                aria-label={`${recount ? 'Recuento' : 'Contado'} de ${l.productName}`}
                min={0}
                precision={l.unit === 'unit' ? 0 : 3}
                {...(value !== null && { defaultValue: Number(value) })}
                placeholder="—"
                style={{ width: 100 }}
                onBlur={(e) => {
                  const n = e.target.value === '' ? null : Number(e.target.value.replace(',', '.'));
                  if (n !== null && Number.isFinite(n) && String(n) !== String(Number(value)))
                    onSet(l.productId, n);
                }}
              />
            ) : (
              formatQty(value)
            );
          },
        },
      ]}
    />
  );
}

function ReviewTable({ count }: { count: Count }) {
  const visible = count.totalDifferenceValue !== null;
  return (
    <Flex vertical gap="small">
      {visible && (
        <Statistic
          title="Diferencia valorizada (en valor absoluto)"
          value={formatMoney(count.totalDifferenceValue ?? '0')}
        />
      )}
      <ScrollRegion label="Líneas del conteo" minWidth={520}>
        <Table
          rowKey="productId"
          size="small"
          pagination={false}
          dataSource={count.lines}
          columns={[
            { title: 'Producto', dataIndex: 'productName' },
            ...(visible
              ? [
                  {
                    title: 'Teórico',
                    dataIndex: 'expected',
                    align: 'right' as const,
                    render: formatQty,
                  },
                ]
              : []),
            {
              title: 'Contado',
              key: 'final',
              align: 'right',
              render: (_, l) => formatQty(l.recount ?? l.counted),
            },
            ...(visible
              ? [
                  {
                    title: 'Diferencia',
                    key: 'diff',
                    align: 'right' as const,
                    render: (_: unknown, l: Count['lines'][number]) => {
                      const d = Number(l.difference);
                      return (
                        <Tag color={d === 0 ? 'success' : d < 0 ? 'error' : 'warning'}>
                          {d > 0 ? '+' : ''}
                          {formatQty(l.difference)} · {formatMoney(l.differenceValue ?? '0')}
                        </Tag>
                      );
                    },
                  },
                ]
              : []),
          ]}
        />
      </ScrollRegion>
    </Flex>
  );
}
