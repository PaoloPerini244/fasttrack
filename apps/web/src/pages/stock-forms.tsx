import {
  MANUAL_MOVEMENT_TYPES,
  MOVEMENT_PERMISSION,
  MOVEMENT_TYPE_LABELS,
  REASON_REQUIRED,
  type ManualMovementType,
  type StockBalance,
  type Transfer,
} from '@fasttrack/shared';
import { App, Form, Input, InputNumber, Modal, Select, Table, Typography } from 'antd';
import { progressFooter } from '../craft/index.js';
import { useState } from 'react';
import { useMe } from '../api/auth.js';
import { useProducts } from '../api/catalog.js';
import { ApiError, errorMessage, showFieldErrors } from '../api/client.js';
import {
  newIdempotencyKey,
  useReceiveTransfer,
  useRecordMovement,
  useSendTransfer,
  useStockLocations,
} from '../api/stock.js';
import { adjustmentDelta, formatDelta } from './stock-adjust.js';

/** Buscador de productos del catálogo (por nombre, con errores de tipeo, o por código). */
export function ProductPicker({
  value,
  onChange,
  initial,
  id,
  'aria-label': ariaLabel,
}: {
  value?: string | undefined;
  onChange?: (value: string | undefined, label?: string) => void;
  initial?: { value: string; label: string } | undefined;
  id?: string;
  'aria-label'?: string;
}) {
  const [q, setQ] = useState('');
  const products = useProducts({ q, pageSize: 20 });
  const options = (products.data?.items ?? []).map((p) => ({
    value: p.id,
    label: `${p.name} · ${p.sku}`,
  }));
  if (initial && !options.some((o) => o.value === initial.value)) options.unshift(initial);
  return (
    <Select
      {...(id !== undefined && { id })}
      {...(ariaLabel !== undefined && { 'aria-label': ariaLabel })}
      value={value}
      allowClear
      placeholder="Buscá por nombre o código"
      showSearch={{ filterOption: false, onSearch: setQ }}
      loading={products.isFetching}
      options={options}
      onChange={(v: string | undefined, option) => {
        const label = option && !Array.isArray(option) ? option.label : undefined;
        onChange?.(v, label);
      }}
      notFoundContent={q ? 'Sin resultados' : 'Escribí para buscar'}
    />
  );
}

/** Ubicaciones donde puede operar (`own`) o, para destinos de transferencia, todas. */
export function LocationSelect({
  all = false,
  ...props
}: {
  all?: boolean;
  value?: string | undefined;
  onChange?: (v: string | undefined) => void;
  id?: string;
  allowClear?: boolean;
  placeholder?: string;
  'aria-label'?: string;
  style?: React.CSSProperties;
}) {
  const locations = useStockLocations();
  return (
    <Select
      {...props}
      loading={locations.isLoading}
      options={(locations.data ?? [])
        .filter((l) => all || l.own)
        .map((l) => ({ value: l.id, label: `${l.branchName} · ${l.name}` }))}
    />
  );
}

interface MovementForm {
  type: ManualMovementType;
  locationId: string;
  productId: string;
  quantity: number;
  unitCost?: number;
  lotCode?: string;
  expiresOn?: string;
  reason?: string;
  documentRef?: string;
}

/** Ingreso, egreso, merma, vencimiento o ajuste de un producto en una ubicación. */
export function MovementModal({ onClose }: { onClose: () => void }) {
  const [form] = Form.useForm<MovementForm>();
  const [key] = useState(newIdempotencyKey);
  const record = useRecordMovement();
  const permissions = useMe().data?.permissions ?? [];
  const { message } = App.useApp();
  const type = Form.useWatch('type', form);
  const allowed = MANUAL_MOVEMENT_TYPES.filter((t) => permissions.includes(MOVEMENT_PERMISSION[t]));
  const quantity = Form.useWatch('quantity', form);
  const inbound = type === 'RECEIPT' || type === 'CUSTOMER_RETURN';

  const onFinish = async (v: MovementForm) => {
    try {
      const result = await record.mutateAsync({
        idempotencyKey: key,
        type: v.type,
        locationId: v.locationId,
        reason: v.reason || undefined,
        documentRef: v.documentRef || undefined,
        lines: [
          {
            productId: v.productId,
            quantity: v.quantity,
            unitCost: v.unitCost ?? undefined,
            lotCode: v.lotCode || undefined,
            expiresOn: v.expiresOn || undefined,
          },
        ],
      });
      const review = result.movements.some((m) => m.needsReview);
      message.success(review ? 'Registrado: quedó en negativo, para revisar' : 'Registrado');
      onClose();
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Modal
      open
      title="Registrar movimiento"
      cancelText="Cancelar"
      footer={progressFooter({
        busy: record.isPending,
        okText: 'Registrar',
        onOk: () => {
          form.submit();
        },
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form<MovementForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{ type: allowed[0] }}
        onFinish={(v) => void onFinish(v)}
      >
        <Form.Item label="Tipo" name="type" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Select options={allowed.map((t) => ({ value: t, label: MOVEMENT_TYPE_LABELS[t] }))} />
        </Form.Item>
        <Form.Item
          label="Ubicación"
          name="locationId"
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <LocationSelect placeholder="Elegí la ubicación" />
        </Form.Item>
        <Form.Item
          label="Producto"
          name="productId"
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <ProductPicker />
        </Form.Item>
        <Form.Item
          label="Cantidad"
          name="quantity"
          extra={type === 'ADJUSTMENT' ? 'Positiva si entra, negativa si sale' : undefined}
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <InputNumber
            style={{ width: '100%' }}
            {...(type !== 'ADJUSTMENT' && { min: 0.001 })}
            step={1}
            precision={3}
          />
        </Form.Item>
        {inbound && (
          <>
            <Form.Item
              label="Costo unitario sin IVA"
              name="unitCost"
              extra={
                type === 'CUSTOMER_RETURN' ? 'Si lo dejás vacío, usa el costo promedio' : undefined
              }
              rules={[{ required: type === 'RECEIPT', message: 'Obligatorio en una compra' }]}
            >
              <InputNumber style={{ width: '100%' }} min={0} precision={4} prefix="$" />
            </Form.Item>
          </>
        )}
        {(inbound || (type === 'ADJUSTMENT' && quantity > 0)) && (
          <>
            <Typography.Paragraph type="secondary" style={{ marginTop: -8 }}>
              Lote y vencimiento, solo si el producto los lleva.
            </Typography.Paragraph>
            <Form.Item label="Lote" name="lotCode">
              <Input autoComplete="off" />
            </Form.Item>
            <Form.Item label="Vence" name="expiresOn">
              <Input type="date" />
            </Form.Item>
          </>
        )}
        <Form.Item
          label="Motivo"
          name="reason"
          rules={[
            {
              required: REASON_REQUIRED.includes(type),
              message: 'Obligatorio en mermas, vencimientos y ajustes',
            },
          ]}
        >
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item label="Comprobante" name="documentRef">
          <Input autoComplete="off" placeholder="Remito, factura, ticket…" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

interface AdjustForm {
  counted: number;
  reason: string;
  lotCode?: string;
  expiresOn?: string;
}

/**
 * Corrige el saldo de un producto en una ubicación: se carga lo que hay de verdad y se registra un
 * ajuste por la diferencia (queda en el kardex con su motivo). Reemplaza a los conteos.
 */
export function AdjustModal({
  balance,
  onClose,
  onStale,
}: {
  balance: StockBalance;
  onClose: () => void;
  /** El saldo mostrado quedó viejo: hay que volver a pedirlo. */
  onStale: () => void;
}) {
  const [form] = Form.useForm<AdjustForm>();
  const [key] = useState(newIdempotencyKey);
  const record = useRecordMovement();
  const { message } = App.useApp();
  const counted = Form.useWatch('counted', form);
  const delta = typeof counted === 'number' ? adjustmentDelta(balance.onHand, counted) : null;
  // Lo que entra de un producto con lotes necesita lote o vencimiento, aunque hoy esté en 0.
  const entering = delta !== null && delta > 0;
  const withLot = entering && (balance.tracksLots || balance.tracksExpiry);

  const onFinish = async (v: AdjustForm) => {
    if (delta === null) {
      message.info('No hay diferencia: el saldo queda igual');
      onClose();
      return;
    }
    try {
      await record.mutateAsync({
        idempotencyKey: key,
        type: 'ADJUSTMENT',
        locationId: balance.locationId,
        reason: v.reason,
        lines: [
          {
            productId: balance.productId,
            quantity: delta,
            // Si el saldo cambió desde que se mostró, la API no aplica nada (409 `stock_changed`).
            expectedOnHand: Number(balance.onHand),
            lotCode: v.lotCode || undefined,
            expiresOn: v.expiresOn || undefined,
          },
        ],
      });
      message.success(`Stock ajustado (${formatDelta(delta)})`);
      onClose();
    } catch (err) {
      // El saldo nuevo llega por `balance` y la diferencia se recalcula: queda a la vista antes de reintentar.
      if (err instanceof ApiError && err.code === 'stock_changed') onStale();
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Modal
      open
      title="Ajustar stock"
      cancelText="Cancelar"
      footer={progressFooter({
        busy: record.isPending,
        okText: 'Ajustar',
        onOk: () => {
          form.submit();
        },
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph>
        <Typography.Text strong>{balance.productName}</Typography.Text> en {balance.branchName} ·{' '}
        {balance.locationName}. Físico en el sistema: {formatQty(balance.onHand)}.
      </Typography.Paragraph>
      <Form<AdjustForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{ counted: Number(balance.onHand) }}
        onFinish={(v) => void onFinish(v)}
      >
        <Form.Item
          label="Cantidad real"
          name="counted"
          extra={
            delta === null
              ? 'Lo que hay ahora en la ubicación'
              : `Diferencia: ${formatDelta(delta)}`
          }
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <InputNumber style={{ width: '100%' }} min={0} step={1} precision={3} autoFocus />
        </Form.Item>
        <Form.Item
          label="Motivo"
          name="reason"
          rules={[{ required: true, min: 3, message: 'Contá por qué (al menos 3 letras)' }]}
        >
          <Input autoComplete="off" placeholder="Conteo, rotura, error de carga…" />
        </Form.Item>
        {withLot && (
          <>
            <Form.Item
              label="Lote"
              name="lotCode"
              rules={[{ required: balance.tracksLots, message: 'El producto lleva lote' }]}
            >
              <Input autoComplete="off" />
            </Form.Item>
            <Form.Item
              label="Vence"
              name="expiresOn"
              rules={[{ required: balance.tracksExpiry, message: 'El producto lleva vencimiento' }]}
            >
              <Input type="date" />
            </Form.Item>
          </>
        )}
      </Form>
    </Modal>
  );
}

interface TransferForm {
  fromLocationId: string;
  toLocationId: string;
  productId: string;
  quantity: number;
}

export function TransferModal({ onClose }: { onClose: () => void }) {
  const [form] = Form.useForm<TransferForm>();
  const [key] = useState(newIdempotencyKey);
  const send = useSendTransfer();
  const { message } = App.useApp();
  const onFinish = async (v: TransferForm) => {
    try {
      await send.mutateAsync({
        idempotencyKey: key,
        fromLocationId: v.fromLocationId,
        toLocationId: v.toLocationId,
        lines: [{ productId: v.productId, quantity: v.quantity }],
      });
      message.success('Transferencia registrada');
      onClose();
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title="Nueva transferencia"
      cancelText="Cancelar"
      footer={progressFooter({
        busy: send.isPending,
        okText: 'Enviar',
        onOk: () => {
          form.submit();
        },
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">
        Dentro de la misma sucursal entra al destino en el acto; entre sucursales queda en tránsito
        hasta que se recibe.
      </Typography.Paragraph>
      <Form<TransferForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(v) => void onFinish(v)}
      >
        <Form.Item
          label="Desde"
          name="fromLocationId"
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <LocationSelect placeholder="Origen" />
        </Form.Item>
        <Form.Item
          label="Hacia"
          name="toLocationId"
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <LocationSelect all placeholder="Destino" />
        </Form.Item>
        <Form.Item
          label="Producto"
          name="productId"
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <ProductPicker />
        </Form.Item>
        <Form.Item
          label="Cantidad"
          name="quantity"
          rules={[{ required: true, message: 'Obligatorio' }]}
        >
          <InputNumber style={{ width: '100%' }} min={0.001} precision={3} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** Recepción: por defecto llegó todo; si llegó menos, la diferencia queda como merma. */
export function ReceiveModal({ transfer, onClose }: { transfer: Transfer; onClose: () => void }) {
  const [key] = useState(newIdempotencyKey);
  const [received, setReceived] = useState<Record<string, number | null>>({});
  const receive = useReceiveTransfer();
  const { message } = App.useApp();
  const onOk = async () => {
    try {
      await receive.mutateAsync({
        id: transfer.id,
        idempotencyKey: key,
        lines: Object.entries(received)
          .filter((e): e is [string, number] => e[1] !== null)
          .map(([lineId, receivedQuantity]) => ({ lineId, receivedQuantity })),
      });
      message.success('Transferencia recibida');
      onClose();
    } catch (err) {
      message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title={`Recibir de ${transfer.fromName}`}
      cancelText="Cancelar"
      footer={progressFooter({
        busy: receive.isPending,
        okText: 'Recibir',
        onOk: () => void onOk(),
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={transfer.lines}
        columns={[
          { title: 'Producto', dataIndex: 'productName' },
          { title: 'Enviado', dataIndex: 'quantity', align: 'right', render: formatQty },
          {
            title: 'Recibido',
            key: 'received',
            render: (_, line) => (
              <InputNumber
                aria-label={`Recibido de ${line.productName}`}
                min={0}
                max={Number(line.quantity)}
                precision={3}
                value={received[line.id] ?? Number(line.quantity)}
                onChange={(v) => {
                  setReceived((r) => ({ ...r, [line.id]: v }));
                }}
              />
            ),
          },
        ]}
      />
    </Modal>
  );
}

/** "12.500" → "12,5"; "3.000" → "3". */
export function formatQty(value: string | null): string {
  if (value === null) return '—';
  return Number(value).toLocaleString('es-AR', { maximumFractionDigits: 3 });
}

export function formatMoney(value: string): string {
  return Number(value).toLocaleString('es-AR', {
    style: 'currency',
    currency: 'ARS',
    maximumFractionDigits: 2,
  });
}
