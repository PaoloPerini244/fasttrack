import { PlusOutlined, SwapOutlined } from '@ant-design/icons';
import {
  MOVEMENT_TYPE_LABELS,
  type KardexEntry,
  type StockBalance,
  type Transfer,
} from '@fasttrack/shared';
import {
  App,
  Button,
  Flex,
  Input,
  Modal,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  type TableColumnsType,
} from 'antd';
import { QueryError, QueryHandoff } from '../components/query-handoff.js';
import { progressFooter } from '../craft/index.js';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCan } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import {
  newIdempotencyKey,
  useBalances,
  useKardex,
  useReverseOperation,
  useTransfers,
} from '../api/stock.js';
import {
  AdjustModal,
  formatMoney,
  formatQty,
  LocationSelect,
  MovementModal,
  ProductPicker,
  ReceiveModal,
  TransferModal,
} from './stock-forms.js';

interface Picked {
  value: string;
  label: string;
}

export function StockPage() {
  const [tab, setTab] = useState('saldos');
  const [product, setProduct] = useState<Picked>();
  return (
    <Flex vertical gap="middle">
      <Typography.Title level={2} style={{ margin: 0 }}>
        Stock
      </Typography.Title>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          {
            key: 'saldos',
            label: 'Saldos',
            children: (
              <BalancesTab
                onKardex={(p) => {
                  setProduct(p);
                  setTab('kardex');
                }}
              />
            ),
          },
          {
            key: 'kardex',
            label: 'Kardex',
            children: <KardexTab product={product} onProduct={setProduct} />,
          },
          { key: 'transferencias', label: 'Transferencias', children: <TransfersTab /> },
        ]}
      />
    </Flex>
  );
}

function BalancesTab({ onKardex }: { onKardex: (p: Picked) => void }) {
  const [locationId, setLocationId] = useState<string>();
  const [q, setQ] = useState('');
  const [onlyWithStock, setOnlyWithStock] = useState(true);
  const [page, setPage] = useState(1);
  const [moving, setMoving] = useState(false);
  const [adjusting, setAdjusting] = useState<StockBalance>();
  const canAdjust = useCan('stock.adjust');
  const canMove = [useCan('stock.receive'), useCan('stock.scan'), useCan('stock.adjust')].some(
    Boolean,
  );
  const balances = useBalances({ locationId, q, onlyWithStock, page, pageSize: 25 });
  const canSeeReservations = useCan('orders.read');

  const columns: TableColumnsType<StockBalance> = [
    {
      title: 'Producto',
      key: 'product',
      render: (_, b) => (
        <Flex vertical>
          <Typography.Text>{b.productName}</Typography.Text>
          <Typography.Text type="secondary">{b.sku}</Typography.Text>
        </Flex>
      ),
    },
    {
      title: 'Ubicación',
      key: 'location',
      render: (_, b) => `${b.branchName} · ${b.locationName}`,
    },
    {
      title: 'Físico',
      dataIndex: 'onHand',
      align: 'right',
      render: (v: string, b) => (
        <Flex gap={4} justify="end" wrap>
          {b.needsReview && <Tag color="error">Negativo</Tag>}
          {formatQty(v)}
        </Flex>
      ),
    },
    {
      title: 'Reservado',
      dataIndex: 'reserved',
      align: 'right',
      // Lleva a Reservados con las reservas de ese producto.
      render: (v: string, b) =>
        canSeeReservations && Number(v) > 0 ? (
          <Link
            to={`/reservados?producto=${b.productId}`}
            aria-label={`${formatQty(v)} reservado de ${b.productName}: ver reservas`}
          >
            {formatQty(v)}
          </Link>
        ) : (
          formatQty(v)
        ),
    },
    {
      title: 'Disponible',
      dataIndex: 'available',
      align: 'right',
      // El mínimo es de la sucursal: se compara con lo disponible en todas sus ubicaciones.
      render: (v: string, b) => (
        <Flex gap={4} justify="end" wrap>
          {b.minStock !== null &&
            Number(b.branchAvailable) < Number(b.minStock) &&
            !b.needsReview && <Tag color="warning">Bajo mínimo</Tag>}
          {formatQty(v)}
        </Flex>
      ),
    },
    { title: 'Costo prom.', dataIndex: 'avgCost', align: 'right', render: formatMoney },
    { title: 'Valor', dataIndex: 'value', align: 'right', render: formatMoney },
    {
      title: 'Lotes',
      key: 'lots',
      render: (_, b) =>
        b.lots.length === 0
          ? '—'
          : b.lots.map((l) => (
              <Tag key={l.lotId}>
                {l.code}
                {l.expiresOn && l.expiresOn !== l.code ? ` · vence ${l.expiresOn}` : ''}:{' '}
                {formatQty(l.onHand)}
              </Tag>
            )),
    },
    {
      title: 'Acciones',
      key: 'actions',
      render: (_, b) => (
        <Flex gap={0}>
          <Button
            type="link"
            onClick={() => {
              onKardex({ value: b.productId, label: `${b.productName} · ${b.sku}` });
            }}
          >
            Kardex
          </Button>
          {canAdjust && (
            <Button
              type="link"
              aria-label={`Ajustar stock de ${b.productName} en ${b.locationName}`}
              onClick={() => {
                setAdjusting(b);
              }}
            >
              Ajustar stock
            </Button>
          )}
        </Flex>
      ),
    },
  ];

  return (
    <Flex vertical gap="middle">
      <Flex gap="small" wrap align="center">
        <Input.Search
          allowClear
          placeholder="Buscar producto"
          aria-label="Buscar producto"
          style={{ maxWidth: 280 }}
          onSearch={(v) => {
            setQ(v);
            setPage(1);
          }}
        />
        <LocationSelect
          all
          allowClear
          placeholder="Todas las ubicaciones"
          aria-label="Ubicación"
          style={{ minWidth: 220 }}
          value={locationId}
          onChange={(v) => {
            setLocationId(v);
            setPage(1);
          }}
        />
        <Flex gap={6} align="center">
          <Switch
            id="solo-con-stock"
            checked={onlyWithStock}
            onChange={(v) => {
              setOnlyWithStock(v);
              setPage(1);
            }}
          />
          <label htmlFor="solo-con-stock">Solo con stock</label>
        </Flex>
        {canMove && (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            style={{ marginLeft: 'auto' }}
            onClick={() => {
              setMoving(true);
            }}
          >
            Registrar movimiento
          </Button>
        )}
      </Flex>
      <QueryHandoff query={balances}>
        <Table
          rowKey={(b) => `${b.locationId}:${b.productId}`}
          columns={columns}
          dataSource={balances.data?.items}
          loading={balances.isFetching}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: 'Todavía no hay stock: registrá un ingreso' }}
          pagination={{
            current: page,
            pageSize: 25,
            total: balances.data?.total ?? 0,
            showSizeChanger: false,
            onChange: setPage,
          }}
        />
      </QueryHandoff>
      {adjusting && (
        <AdjustModal
          // Siempre el saldo más nuevo de la lista, no el de cuando se abrió.
          balance={
            balances.data?.items.find(
              (b) => b.locationId === adjusting.locationId && b.productId === adjusting.productId,
            ) ?? adjusting
          }
          onStale={() => void balances.refetch()}
          onClose={() => {
            setAdjusting(undefined);
          }}
        />
      )}
      {moving && (
        <MovementModal
          onClose={() => {
            setMoving(false);
          }}
        />
      )}
    </Flex>
  );
}

function KardexTab({
  product,
  onProduct,
}: {
  product: Picked | undefined;
  onProduct: (p: Picked | undefined) => void;
}) {
  const [locationId, setLocationId] = useState<string>();
  const kardex = useKardex(product?.value, { locationId });
  const canReverse = useCan('stock.adjust');
  const [reversing, setReversing] = useState<KardexEntry>();

  const columns: TableColumnsType<KardexEntry> = [
    {
      title: 'Fecha',
      dataIndex: 'createdAt',
      render: (d: Date) => d.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }),
    },
    {
      title: 'Tipo',
      key: 'type',
      render: (_, e) => (
        <Flex gap={4} wrap>
          {MOVEMENT_TYPE_LABELS[e.type]}
          {e.reversesMovementId && <Tag>Contramovimiento</Tag>}
          {e.reversedBy && <Tag color="default">Revertido</Tag>}
          {e.needsReview && <Tag color="error">Revisar</Tag>}
        </Flex>
      ),
    },
    { title: 'Ubicación', dataIndex: 'locationName' },
    { title: 'Lote', dataIndex: 'lotCode', render: (v: string | null) => v ?? '—' },
    {
      title: 'Cantidad',
      dataIndex: 'quantity',
      align: 'right',
      render: (v: string) => (
        <Typography.Text type={Number(v) < 0 ? 'danger' : 'success'}>
          {Number(v) > 0 ? '+' : ''}
          {formatQty(v)}
        </Typography.Text>
      ),
    },
    { title: 'Costo', dataIndex: 'unitCost', align: 'right', render: formatMoney },
    { title: 'Saldo', dataIndex: 'balance', align: 'right', render: formatQty },
    {
      title: 'Motivo',
      key: 'reason',
      render: (_, e) => [e.reason, e.documentRef].filter(Boolean).join(' · ') || '—',
    },
    { title: 'Usuario', dataIndex: 'userName', render: (v: string | null) => v ?? '—' },
    ...(canReverse
      ? [
          {
            title: 'Acciones',
            key: 'actions',
            render: (_: unknown, e: KardexEntry) =>
              e.reversedBy || e.reversesMovementId || e.type === 'TRANSFER_IN' ? null : (
                <Button
                  type="link"
                  danger
                  onClick={() => {
                    setReversing(e);
                  }}
                >
                  Revertir
                </Button>
              ),
          },
        ]
      : []),
  ];

  return (
    <Flex vertical gap="middle">
      <Flex gap="small" wrap>
        <div style={{ minWidth: 300, flex: '0 1 420px' }}>
          <ProductPicker
            id="kardex-producto"
            aria-label="Producto"
            value={product?.value}
            initial={product}
            onChange={(value, label) => {
              onProduct(value ? { value, label: label ?? value } : undefined);
            }}
          />
        </div>
        <LocationSelect
          all
          allowClear
          placeholder="Todas las ubicaciones"
          aria-label="Ubicación"
          style={{ minWidth: 220 }}
          value={locationId}
          onChange={setLocationId}
        />
      </Flex>
      <QueryError query={kardex} />
      {product && kardex.isError && !kardex.data ? null : product ? (
        <Table
          rowKey="id"
          columns={columns}
          dataSource={kardex.data}
          loading={kardex.isFetching}
          scroll={{ x: 'max-content' }}
          pagination={false}
          locale={{ emptyText: 'Sin movimientos' }}
        />
      ) : (
        <Typography.Text type="secondary">
          Elegí un producto para ver sus movimientos con el saldo acumulado.
        </Typography.Text>
      )}
      {reversing && (
        <ReverseModal
          entry={reversing}
          onClose={() => {
            setReversing(undefined);
          }}
        />
      )}
    </Flex>
  );
}

/** Contramovimiento de una operación: pide el motivo (3 letras, como la API) y cierra si salió bien. */
function ReverseModal({ entry, onClose }: { entry: KardexEntry; onClose: () => void }) {
  const [key] = useState(newIdempotencyKey);
  const [reason, setReason] = useState('');
  const reverse = useReverseOperation();
  const { message } = App.useApp();
  const onOk = async () => {
    try {
      await reverse.mutateAsync({
        operationId: entry.operationId,
        idempotencyKey: key,
        reason: reason.trim(),
      });
      void message.success('Operación revertida');
      onClose();
    } catch (err) {
      void message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title="Revertir la operación"
      cancelText="Cancelar"
      onCancel={onClose}
      footer={progressFooter({
        busy: reverse.isPending,
        okText: 'Revertir',
        danger: true,
        disabled: reason.trim().length < 3,
        onOk: () => void onOk(),
      })}
    >
      <Flex vertical gap="small">
        <Typography.Text>
          Se registran movimientos inversos de toda la operación (el original no se borra).
        </Typography.Text>
        <Input
          aria-label="Motivo"
          placeholder="Motivo (al menos 3 letras)"
          maxLength={300}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
      </Flex>
    </Modal>
  );
}

const STATUS: Record<Transfer['status'], { label: string; color: string }> = {
  in_transit: { label: 'En tránsito', color: 'processing' },
  received: { label: 'Recibida', color: 'success' },
  cancelled: { label: 'Cancelada', color: 'default' },
};

function TransfersTab() {
  const transfers = useTransfers();
  const canTransfer = useCan('stock.transfer');
  const [creating, setCreating] = useState(false);
  const [receiving, setReceiving] = useState<Transfer>();

  const columns: TableColumnsType<Transfer> = [
    {
      title: 'Fecha',
      dataIndex: 'createdAt',
      render: (d: Date) => d.toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }),
    },
    { title: 'Desde', dataIndex: 'fromName' },
    { title: 'Hacia', dataIndex: 'toName' },
    {
      title: 'Productos',
      key: 'lines',
      render: (_, t) =>
        t.lines.map((l) => (
          <div key={l.id}>
            {l.productName}: {formatQty(l.quantity)}
            {l.receivedQuantity !== null && l.receivedQuantity !== l.quantity
              ? ` (llegó ${formatQty(l.receivedQuantity)})`
              : ''}
          </div>
        )),
    },
    {
      title: 'Estado',
      dataIndex: 'status',
      render: (s: Transfer['status']) => <Tag color={STATUS[s].color}>{STATUS[s].label}</Tag>,
    },
    ...(canTransfer
      ? [
          {
            title: 'Acciones',
            key: 'actions',
            render: (_: unknown, t: Transfer) =>
              t.status === 'in_transit' ? (
                <Button
                  type="link"
                  onClick={() => {
                    setReceiving(t);
                  }}
                >
                  Recibir
                </Button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <Flex vertical gap="middle">
      {canTransfer && (
        <Flex justify="end">
          <Button
            type="primary"
            icon={<SwapOutlined />}
            onClick={() => {
              setCreating(true);
            }}
          >
            Nueva transferencia
          </Button>
        </Flex>
      )}
      <QueryHandoff query={transfers}>
        <Table
          rowKey="id"
          columns={columns}
          dataSource={transfers.data}
          loading={transfers.isFetching}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: 'Sin transferencias' }}
        />
      </QueryHandoff>
      {creating && (
        <TransferModal
          onClose={() => {
            setCreating(false);
          }}
        />
      )}
      {receiving && (
        <ReceiveModal
          transfer={receiving}
          onClose={() => {
            setReceiving(undefined);
          }}
        />
      )}
    </Flex>
  );
}
