import { SearchOutlined, ShoppingCartOutlined } from '@ant-design/icons';
import type { DemoCatalogItem } from '@fasttrack/shared';
import {
  Alert,
  Button,
  Card,
  Drawer,
  Empty,
  Flex,
  Grid,
  Input,
  InputNumber,
  Pagination,
  Select,
  Skeleton,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { errorMessage } from '../api/client.js';
import { useDemoCatalog } from '../api/demo-chat.js';
import { Handoff } from '../craft/index.js';
import {
  fullName,
  isWeighed,
  orderText,
  qtyStep,
  UNIT_LABELS,
  validQty,
} from './chat-catalog-view.js';
import { formatMoney } from './stock-forms.js';

const PAGE_SIZE = 24;

interface ChatCatalogProps {
  open: boolean;
  /** Sin mensajes o con el bot respondiendo: no se puede pedir. */
  disabled: boolean;
  onClose: () => void;
  /** Le escribe el pedido al bot, como si lo tipeara el cliente. */
  onOrder: (text: string) => void;
}

/** «Ver catálogo»: productos y precios del negocio, sin stock (el stock se consulta en el chat). */
export function ChatCatalog({ open, disabled, onClose, onOrder }: ChatCatalogProps) {
  const isPhone = Grid.useBreakpoint().md === false;
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [categoryId, setCategoryId] = useState<string>();
  const [page, setPage] = useState(1);
  const catalog = useDemoCatalog({ q, categoryId, page, pageSize: PAGE_SIZE }, open);
  const data = catalog.data;

  // La búsqueda sale sola al dejar de escribir.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [search]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size={isPhone ? '100%' : 520}
      title="Catálogo"
      extra={data && <Typography.Text type="secondary">{data.total} productos</Typography.Text>}
    >
      <Flex vertical gap="middle">
        <Typography.Text type="secondary">
          Precios vigentes. Para saber si hay stock, preguntale al bot.
        </Typography.Text>
        <Flex gap="small" wrap>
          <Input
            allowClear
            aria-label="Buscar en el catálogo"
            placeholder="Buscar producto o marca"
            prefix={<SearchOutlined />}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
            }}
            style={{ flex: '1 1 200px' }}
          />
          <Select
            allowClear
            aria-label="Categoría"
            placeholder="Todas las categorías"
            value={categoryId}
            options={(data?.categories ?? []).map((c) => ({ value: c.id, label: c.name }))}
            onChange={(v: string | undefined) => {
              setCategoryId(v);
              setPage(1);
            }}
            style={{ flex: '1 1 160px' }}
          />
        </Flex>
        {catalog.isError && <Alert type="error" showIcon title={errorMessage(catalog.error)} />}
        <Handoff loading={catalog.isPending} skeleton={<CatalogSkeleton />}>
          {data?.items.length === 0 ? (
            <Empty description="No hay productos con esa búsqueda" />
          ) : (
            <Flex vertical gap="small" aria-busy={catalog.isFetching}>
              {data?.items.map((item) => (
                <CatalogRow
                  key={item.id}
                  item={item}
                  disabled={disabled}
                  onOrder={(qty) => {
                    onOrder(orderText(item, qty));
                  }}
                />
              ))}
            </Flex>
          )}
        </Handoff>
        {data && data.total > PAGE_SIZE && (
          <Pagination
            align="center"
            simple
            current={page}
            pageSize={PAGE_SIZE}
            total={data.total}
            onChange={setPage}
          />
        )}
      </Flex>
    </Drawer>
  );
}

/** Esqueleto con la forma de las filas del catálogo (nombre, etiquetas y precio; cantidad y «Pedir»). */
function CatalogSkeleton() {
  return (
    <Flex vertical gap="small">
      {Array.from({ length: 5 }, (_, i) => (
        <Card key={i} size="small">
          <Flex justify="space-between" align="center" gap="middle">
            <Skeleton active title={false} paragraph={{ rows: 3, width: ['55%', '40%', '25%'] }} />
            <Skeleton.Button active style={{ width: 140 }} />
          </Flex>
        </Card>
      ))}
    </Flex>
  );
}

function CatalogRow({
  item,
  disabled,
  onOrder,
}: {
  item: DemoCatalogItem;
  disabled: boolean;
  onOrder: (qty: number) => void;
}) {
  const [qty, setQty] = useState<number | null>(1);
  const valid = validQty(item.unit, qty);
  const name = fullName(item);
  return (
    <Card size="small">
      <Flex justify="space-between" align="center" gap="middle" wrap>
        <Flex vertical gap={2} style={{ minWidth: 0, flex: '1 1 180px' }}>
          <Typography.Text strong>{item.name}</Typography.Text>
          <Space size={4} wrap>
            {item.brand && <Typography.Text type="secondary">{item.brand}</Typography.Text>}
            {item.category && <Tag>{item.category}</Tag>}
            <Tag>{UNIT_LABELS[item.unit] ?? item.unit}</Tag>
          </Space>
          <Typography.Text>
            {formatMoney(String(item.price))}
            {isWeighed(item.unit) && (
              <Typography.Text type="secondary"> / {item.unit}</Typography.Text>
            )}
          </Typography.Text>
        </Flex>
        <Space.Compact>
          <InputNumber
            aria-label={`Cantidad de ${name}`}
            min={qtyStep(item.unit)}
            max={99}
            step={qtyStep(item.unit)}
            precision={isWeighed(item.unit) ? 1 : 0}
            value={qty}
            onChange={setQty}
            style={{ width: 72 }}
          />
          <Button
            type="primary"
            icon={<ShoppingCartOutlined />}
            disabled={disabled || valid === null}
            aria-label={`Pedir ${name}`}
            onClick={() => {
              if (valid !== null) onOrder(valid);
            }}
          >
            Pedir
          </Button>
        </Space.Compact>
      </Flex>
    </Card>
  );
}
