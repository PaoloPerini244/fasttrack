import { MinusCircleOutlined, PlusOutlined } from '@ant-design/icons';
import {
  PURCHASE_STATUS_LABELS,
  PURCHASE_STATUSES,
  type PurchaseOrder,
  type PurchaseStatus,
} from '@fasttrack/shared';
import {
  Alert,
  App,
  Button,
  Card,
  DatePicker,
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
  Table,
  Tag,
  Typography,
} from 'antd';
import { ScrollRegion } from '../components/scroll-region.js';
import dayjs from 'dayjs';
import { useState } from 'react';
import { useCan } from '../api/auth.js';
import { SupplierDrafts } from './supplier-drafts.js';
import { useSuppliers } from '../api/catalog.js';
import { errorMessage } from '../api/client.js';
import {
  lookupCode,
  useCreatePurchaseOrder,
  useFinishOrder,
  usePurchaseOrder,
  usePurchaseOrders,
  useReceiveOrder,
} from '../api/operations.js';
import { newIdempotencyKey } from '../api/stock.js';
import { ScanInput } from '../components/scan-input.js';
import { formatMoney, formatQty, LocationSelect, ProductPicker } from './stock-forms.js';

const STATUS_COLOR: Record<PurchaseStatus, string> = {
  open: 'processing',
  partial: 'warning',
  received: 'success',
  closed: 'default',
  cancelled: 'error',
};
export const orderLabel = (n: number) => `OC-${String(n).padStart(5, '0')}`;
const useIsPhone = () => Grid.useBreakpoint().md === false;

/** Órdenes de compra: se crean desde el panel y se reciben escaneando, también desde el celular. */
export function PurchasesPage() {
  const [status, setStatus] = useState<PurchaseStatus | undefined>();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const orders = usePurchaseOrders(status);
  const canReceive = useCan('stock.receive');
  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" wrap gap="small">
        <Typography.Title level={2} style={{ margin: 0 }}>
          Compras
        </Typography.Title>
        <Flex gap="small" wrap>
          <Select
            allowClear
            aria-label="Estado"
            placeholder="Todos los estados"
            style={{ minWidth: 200 }}
            value={status}
            onChange={setStatus}
            options={PURCHASE_STATUSES.map((s) => ({ value: s, label: PURCHASE_STATUS_LABELS[s] }))}
          />
          {canReceive && (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setCreating(true);
              }}
            >
              Nueva orden
            </Button>
          )}
        </Flex>
      </Flex>
      <SupplierDrafts canReceive={canReceive} />
      <Table
        rowKey="id"
        loading={orders.isLoading}
        dataSource={orders.data ?? []}
        scroll={{ x: 640 }}
        onRow={(o) => ({
          onClick: () => {
            setOpenId(o.id);
          },
          style: { cursor: 'pointer' },
        })}
        locale={{ emptyText: <Empty description="Todavía no hay órdenes de compra" /> }}
        columns={[
          {
            title: 'Orden',
            dataIndex: 'number',
            render: (n: number, o) => (
              // Botón y no enlace: abre el detalle sin navegar y se alcanza con el teclado.
              <Button
                type="link"
                style={{ padding: 0, height: 'auto' }}
                onClick={() => {
                  setOpenId(o.id);
                }}
              >
                {orderLabel(n)}
              </Button>
            ),
          },
          { title: 'Proveedor', dataIndex: 'supplierName' },
          { title: 'Destino', dataIndex: 'locationName' },
          {
            title: 'Estado',
            dataIndex: 'status',
            render: (s: PurchaseStatus) => (
              <Tag color={STATUS_COLOR[s]}>{PURCHASE_STATUS_LABELS[s]}</Tag>
            ),
          },
          { title: 'Total', dataIndex: 'total', align: 'right', render: formatMoney },
          {
            title: 'Fecha',
            dataIndex: 'createdAt',
            render: (d: Date) => dayjs(d).format('DD/MM/YYYY'),
          },
        ]}
      />
      {creating && (
        <NewOrderModal
          onClose={(id) => {
            setCreating(false);
            if (id) setOpenId(id);
          }}
        />
      )}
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

interface OrderForm {
  supplierId: string;
  locationId: string;
  notes?: string;
  lines: { productId: string; quantity: number; unitCost: number }[];
}

function NewOrderModal({ onClose }: { onClose: (id?: string) => void }) {
  const [form] = Form.useForm<OrderForm>();
  const suppliers = useSuppliers();
  const create = useCreatePurchaseOrder();
  const { message } = App.useApp();
  const onFinish = async (values: OrderForm) => {
    try {
      const order = await create.mutateAsync(values);
      message.success(`Orden ${orderLabel(order.number)} creada`);
      onClose(order.id);
    } catch (err) {
      message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title="Nueva orden de compra"
      okText="Crear orden"
      cancelText="Cancelar"
      width={720}
      confirmLoading={create.isPending}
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
        initialValues={{ lines: [{}] }}
        onFinish={(v) => void onFinish(v)}
      >
        <Form.Item name="supplierId" label="Proveedor" rules={[{ required: true }]}>
          <Select
            showSearch={{ optionFilterProp: 'label' }}
            loading={suppliers.isLoading}
            options={(suppliers.data ?? [])
              .filter((s) => s.isActive)
              .map((s) => ({ value: s.id, label: s.name }))}
          />
        </Form.Item>
        <Form.Item name="locationId" label="Se recibe en" rules={[{ required: true }]}>
          <LocationSelect />
        </Form.Item>
        <Form.List name="lines">
          {(fields, { add, remove }) => (
            <Flex vertical gap="small">
              {fields.map((field) => (
                <Flex key={field.key} gap="small" wrap align="start">
                  <Form.Item
                    name={[field.name, 'productId']}
                    label="Producto"
                    rules={[{ required: true, message: 'Elegí el producto' }]}
                    style={{ flex: '1 1 240px', marginBottom: 0 }}
                  >
                    <ProductPicker />
                  </Form.Item>
                  <Form.Item
                    name={[field.name, 'quantity']}
                    label="Cantidad"
                    rules={[{ required: true, message: 'Obligatoria' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <InputNumber min={0.001} precision={3} style={{ width: 110 }} />
                  </Form.Item>
                  <Form.Item
                    name={[field.name, 'unitCost']}
                    label="Costo unitario"
                    rules={[{ required: true, message: 'Obligatorio' }]}
                    style={{ marginBottom: 0 }}
                  >
                    <InputNumber min={0} precision={2} style={{ width: 130 }} />
                  </Form.Item>
                  {fields.length > 1 && (
                    <Button
                      type="text"
                      icon={<MinusCircleOutlined />}
                      aria-label="Quitar línea"
                      onClick={() => {
                        remove(field.name);
                      }}
                      style={{ marginTop: 30 }}
                    />
                  )}
                </Flex>
              ))}
              <Button
                type="dashed"
                icon={<PlusOutlined />}
                onClick={() => {
                  add();
                }}
              >
                Agregar producto
              </Button>
            </Flex>
          )}
        </Form.List>
        <Form.Item name="notes" label="Notas" style={{ marginTop: 16 }}>
          <Input.TextArea rows={2} maxLength={500} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function OrderDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const order = usePurchaseOrder(id);
  const finish = useFinishOrder(id);
  const canReceive = useCan('stock.receive');
  const [receiving, setReceiving] = useState(false);
  const isPhone = useIsPhone();
  const { message, modal } = App.useApp();
  const data = order.data;
  const act = (action: 'close' | 'cancel') =>
    modal.confirm({
      title: action === 'close' ? '¿Cerrar con faltantes?' : '¿Anular la orden?',
      content:
        action === 'close'
          ? 'Lo pendiente queda como faltante y la orden ya no se puede recibir.'
          : 'La orden no tiene recepciones; queda anulada.',
      okText: action === 'close' ? 'Cerrar orden' : 'Anular',
      cancelText: 'Volver',
      onOk: async () => {
        try {
          await finish.mutateAsync(action);
          message.success(action === 'close' ? 'Orden cerrada' : 'Orden anulada');
        } catch (err) {
          message.error(errorMessage(err));
        }
      },
    });
  const receivable = data?.status === 'open' || data?.status === 'partial';
  return (
    <Drawer
      open
      onClose={onClose}
      size={isPhone ? '100%' : 760}
      title={data ? `${orderLabel(data.number)} · ${data.supplierName}` : 'Orden de compra'}
      loading={order.isLoading}
      extra={
        canReceive &&
        receivable && (
          <Button
            type="primary"
            onClick={() => {
              setReceiving(true);
            }}
          >
            Recibir
          </Button>
        )
      }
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
                  <Tag color={STATUS_COLOR[data.status]}>{PURCHASE_STATUS_LABELS[data.status]}</Tag>
                ),
              },
              { key: 'destino', label: 'Destino', children: data.locationName },
              { key: 'total', label: 'Total', children: formatMoney(data.total) },
              {
                key: 'fecha',
                label: 'Fecha',
                children: dayjs(data.createdAt).format('DD/MM/YYYY HH:mm'),
              },
            ]}
          />
          <ScrollRegion label="Líneas de la orden" minWidth={560}>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={data.lines}
              columns={[
                { title: 'Producto', dataIndex: 'productName' },
                { title: 'Pedido', dataIndex: 'quantity', align: 'right', render: formatQty },
                {
                  title: 'Recibido',
                  dataIndex: 'receivedQuantity',
                  align: 'right',
                  render: formatQty,
                },
                {
                  title: 'Diferencia',
                  key: 'diff',
                  render: (_, l) => <DifferenceTags line={l} closed={data.status === 'closed'} />,
                },
              ]}
            />
          </ScrollRegion>
          <Typography.Title level={5} style={{ margin: 0 }}>
            Recepciones
          </Typography.Title>
          {data.receipts.length === 0 ? (
            <Typography.Text type="secondary">Todavía no se recibió nada.</Typography.Text>
          ) : (
            data.receipts.map((r) => (
              <Card
                key={r.id}
                size="small"
                title={`${dayjs(r.createdAt).format('DD/MM/YYYY HH:mm')} · ${r.userName ?? '—'}`}
              >
                {r.lines.map((l, i) => (
                  <Typography.Paragraph key={i} style={{ marginBottom: 4 }}>
                    {l.productName}: {formatQty(l.quantity)}
                    {Number(l.damaged) > 0 && ` (+${formatQty(l.damaged)} dañado)`}
                    {l.lotCode && ` · lote ${l.lotCode}`}
                    {l.expiresOn && ` · vence ${dayjs(l.expiresOn).format('DD/MM/YYYY')}`}
                    {!l.orderLineId && ' · no estaba en la orden'}
                  </Typography.Paragraph>
                ))}
              </Card>
            ))
          )}
          {canReceive && (
            <Flex gap="small" wrap>
              {data.status === 'partial' && (
                <Button onClick={() => void act('close')}>Cerrar con faltantes</Button>
              )}
              {data.status === 'open' && (
                <Button danger onClick={() => void act('cancel')}>
                  Anular orden
                </Button>
              )}
            </Flex>
          )}
        </Flex>
      )}
      {receiving && data && (
        <ReceiveModal
          order={data}
          onClose={() => {
            setReceiving(false);
          }}
        />
      )}
    </Drawer>
  );
}

function DifferenceTags({
  line,
  closed,
}: {
  line: PurchaseOrder['lines'][number];
  closed: boolean;
}) {
  const pending = Number(line.quantity) - Number(line.receivedQuantity);
  const damaged = Number(line.damagedQuantity);
  const tags = [];
  if (pending > 0) {
    tags.push(
      <Tag key="p" color={closed ? 'error' : 'warning'}>
        {closed ? 'Faltan' : 'Pendiente'} {formatQty(String(pending))}
      </Tag>,
    );
  }
  if (pending < 0) tags.push(<Tag key="s">Sobran {formatQty(String(-pending))}</Tag>);
  if (damaged > 0)
    tags.push(
      <Tag key="d" color="error">
        Dañado {formatQty(String(damaged))}
      </Tag>,
    );
  return tags.length ? (
    <Flex gap={4} wrap>
      {tags}
    </Flex>
  ) : (
    <Tag color="success">Completo</Tag>
  );
}

interface ReceiveRow {
  key: string;
  productId: string;
  productName: string;
  orderLineId: string | null;
  pending: number;
  tracksLots: boolean;
  quantity: number;
  damaged: number;
  unitCost: number | null;
  lotCode: string;
  expiresOn: string | null;
}

/** Recepción escaneando: cada lectura suma a su línea (con el factor de la presentación). */
function ReceiveModal({ order, onClose }: { order: PurchaseOrder; onClose: () => void }) {
  const [key] = useState(newIdempotencyKey);
  const [rows, setRows] = useState<ReceiveRow[]>(() =>
    order.lines.map((l) => ({
      key: l.id,
      productId: l.productId,
      productName: l.productName,
      orderLineId: l.id,
      pending: Math.max(0, Number(l.quantity) - Number(l.receivedQuantity)),
      tracksLots: l.tracksLots || l.tracksExpiry,
      quantity: 0,
      damaged: 0,
      unitCost: null,
      lotCode: '',
      expiresOn: null,
    })),
  );
  const [lastScan, setLastScan] = useState<{ ok: boolean; text: string } | null>(null);
  const receive = useReceiveOrder(order.id);
  const isPhone = useIsPhone();
  const { message } = App.useApp();
  const update = (rowKey: string, patch: Partial<ReceiveRow>) => {
    setRows((rs) => rs.map((r) => (r.key === rowKey ? { ...r, ...patch } : r)));
  };

  const onScan = async (code: string) => {
    try {
      const found = await lookupCode(code);
      const lotCode = found.lotCode ?? '';
      setRows((rs) => {
        const same = rs.find(
          (r) =>
            r.productId === found.product.id &&
            (!r.tracksLots || r.lotCode === lotCode || (r.lotCode === '' && r.quantity === 0)),
        );
        if (same) {
          return rs.map((r) =>
            r === same
              ? {
                  ...r,
                  quantity: Math.round((r.quantity + found.quantity) * 1000) / 1000,
                  lotCode: r.lotCode || lotCode,
                  expiresOn: r.expiresOn ?? found.expiresOn,
                }
              : r,
          );
        }
        const orderLine = order.lines.find((l) => l.productId === found.product.id);
        return [
          ...rs,
          {
            key: `${found.product.id}-${lotCode}-${rs.length}`,
            productId: found.product.id,
            productName: found.product.name,
            orderLineId: orderLine?.id ?? null,
            pending: 0,
            tracksLots: found.product.tracksLots || found.product.tracksExpiry,
            quantity: found.quantity,
            damaged: 0,
            unitCost: null,
            lotCode,
            expiresOn: found.expiresOn,
          },
        ];
      });
      setLastScan({ ok: true, text: `+${found.quantity} ${found.product.name}` });
    } catch (err) {
      setLastScan({ ok: false, text: errorMessage(err) });
    }
  };

  const onOk = async () => {
    const lines = rows.filter((r) => r.quantity + r.damaged > 0);
    if (lines.length === 0) {
      message.warning('Escaneá o cargá lo que llegó');
      return;
    }
    try {
      const result = await receive.mutateAsync({
        idempotencyKey: key,
        lines: lines.map((r) => ({
          ...(r.orderLineId && { orderLineId: r.orderLineId }),
          productId: r.productId,
          quantity: r.quantity,
          damaged: r.damaged,
          ...(r.unitCost !== null && { unitCost: r.unitCost }),
          ...(r.lotCode && { lotCode: r.lotCode }),
          ...(r.expiresOn && { expiresOn: r.expiresOn }),
        })),
      });
      message.success(
        result.status === 'received' ? 'Orden recibida completa' : 'Recepción parcial guardada',
      );
      onClose();
    } catch (err) {
      message.error(errorMessage(err));
    }
  };

  return (
    <Modal
      open
      title={`Recibir ${orderLabel(order.number)}`}
      okText="Confirmar recepción"
      cancelText="Cancelar"
      width={isPhone ? '100%' : 760}
      style={isPhone ? { top: 0, maxWidth: '100%', paddingBottom: 0 } : {}}
      confirmLoading={receive.isPending}
      onOk={() => void onOk()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Flex vertical gap="small">
        <ScanInput onScan={(c) => void onScan(c)} />
        {lastScan && (
          <Alert
            type={lastScan.ok ? 'success' : 'error'}
            showIcon
            title={lastScan.text}
            role="status"
          />
        )}
        {rows.map((r) => (
          <Card key={r.key} size="small" title={r.productName}>
            <Flex vertical gap="small">
              <Typography.Text type="secondary">
                {r.orderLineId
                  ? `Pendiente: ${formatQty(String(r.pending))}`
                  : 'No estaba en la orden: cargá el costo'}
              </Typography.Text>
              <Flex gap="small" wrap>
                <Field label="Recibido">
                  <InputNumber
                    aria-label={`Recibido de ${r.productName}`}
                    min={0}
                    precision={3}
                    value={r.quantity}
                    onChange={(v) => {
                      update(r.key, { quantity: v ?? 0 });
                    }}
                  />
                </Field>
                <Field label="Dañado">
                  <InputNumber
                    aria-label={`Dañado de ${r.productName}`}
                    min={0}
                    precision={3}
                    value={r.damaged}
                    onChange={(v) => {
                      update(r.key, { damaged: v ?? 0 });
                    }}
                  />
                </Field>
                {!r.orderLineId && (
                  <Field label="Costo unitario">
                    <InputNumber
                      aria-label={`Costo de ${r.productName}`}
                      min={0}
                      precision={2}
                      value={r.unitCost}
                      onChange={(v) => {
                        update(r.key, { unitCost: v });
                      }}
                    />
                  </Field>
                )}
                {r.tracksLots && (
                  <>
                    <Field label="Lote">
                      <Input
                        aria-label={`Lote de ${r.productName}`}
                        value={r.lotCode}
                        maxLength={60}
                        style={{ width: 140 }}
                        onChange={(e) => {
                          update(r.key, { lotCode: e.target.value.trim() });
                        }}
                      />
                    </Field>
                    <Field label="Vencimiento">
                      <DatePicker
                        aria-label={`Vencimiento de ${r.productName}`}
                        format="DD/MM/YYYY"
                        inputReadOnly={isPhone}
                        value={r.expiresOn ? dayjs(r.expiresOn) : null}
                        onChange={(d) => {
                          update(r.key, { expiresOn: d ? d.format('YYYY-MM-DD') : null });
                        }}
                      />
                    </Field>
                  </>
                )}
              </Flex>
            </Flex>
          </Card>
        ))}
      </Flex>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Flex vertical gap={2}>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {label}
      </Typography.Text>
      {children}
    </Flex>
  );
}
