import { PlusOutlined } from '@ant-design/icons';
import type { Category, PriceList, Supplier } from '@fasttrack/shared';
import {
  App,
  Button,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  type TableColumnsType,
} from 'antd';
import { progressFooter } from '../craft/index.js';
import { useState, type ReactNode } from 'react';
import { useCan } from '../api/auth.js';
import {
  useBrands,
  useCategories,
  usePriceLists,
  useSaveBrand,
  useSaveCategory,
  useSavePriceList,
  useSaveSupplier,
  useSuppliers,
} from '../api/catalog.js';
import { errorMessage, showFieldErrors } from '../api/client.js';
import { ProductsTab } from './catalog-products.js';

const activeTag = (active: boolean) =>
  active ? <Tag color="success">Activo</Tag> : <Tag>Inactivo</Tag>;

export function CatalogPage() {
  return (
    <Flex vertical gap="middle">
      <Typography.Title level={2} style={{ margin: 0 }}>
        Catálogo
      </Typography.Title>
      <Tabs
        items={[
          { key: 'productos', label: 'Productos', children: <ProductsTab /> },
          { key: 'categorias', label: 'Categorías', children: <CategoriesTab /> },
          { key: 'marcas', label: 'Marcas', children: <BrandsTab /> },
          { key: 'proveedores', label: 'Proveedores', children: <SuppliersTab /> },
          { key: 'listas', label: 'Listas de precios', children: <PriceListsTab /> },
        ]}
      />
    </Flex>
  );
}

interface Named {
  id: string;
  name: string;
  isActive: boolean;
}

/** Tabla filtrable por nombre con alta y edición en un modal. */
function NamedTab<T extends Named>({
  noun,
  rows,
  loading,
  canManage,
  extraColumns = [],
  fields,
  save,
  initialValues,
}: {
  noun: string;
  rows: T[] | undefined;
  loading: boolean;
  canManage: boolean;
  extraColumns?: TableColumnsType<T>;
  fields?: ReactNode;
  save: { mutateAsync: (v: Record<string, unknown>) => Promise<unknown>; isPending: boolean };
  initialValues?: Record<string, unknown>;
}) {
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<T | 'new' | null>(null);
  const [form] = Form.useForm<Record<string, unknown>>();
  const { message } = App.useApp();
  const needle = filter.trim().toLowerCase();
  const shown = rows?.filter((r) => r.name.toLowerCase().includes(needle));

  const onFinish = async (values: Record<string, unknown>) => {
    try {
      await save.mutateAsync({
        ...values,
        ...(editing !== 'new' && editing && { id: editing.id }),
      });
      message.success('Guardado');
      setEditing(null);
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Flex vertical gap="middle">
      <Flex gap="small" wrap justify="space-between">
        <Input.Search
          aria-label={`Filtrar ${noun}`}
          placeholder="Filtrar por nombre"
          allowClear
          style={{ maxWidth: 320 }}
          onChange={(e) => {
            setFilter(e.target.value);
          }}
        />
        {canManage && (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditing('new');
            }}
          >
            Agregar
          </Button>
        )}
      </Flex>
      <Table<T>
        rowKey="id"
        loading={loading}
        dataSource={shown}
        pagination={{ pageSize: 20, hideOnSinglePage: true }}
        scroll={{ x: 560 }}
        columns={[
          { title: 'Nombre', dataIndex: 'name' },
          ...extraColumns,
          { title: 'Estado', dataIndex: 'isActive', render: activeTag },
          ...(canManage
            ? [
                {
                  title: 'Acciones',
                  key: 'acciones',
                  render: (_: unknown, r: T) => (
                    <Button
                      size="small"
                      aria-label={`Editar ${r.name}`}
                      onClick={() => {
                        setEditing(r);
                      }}
                    >
                      Editar
                    </Button>
                  ),
                },
              ]
            : []),
        ]}
      />
      {editing && (
        <Modal
          open
          title={editing === 'new' ? `Agregar ${noun}` : `Editar ${editing.name}`}
          cancelText="Cancelar"
          footer={progressFooter({
            busy: save.isPending,
            okText: 'Guardar',
            onOk: () => {
              form.submit();
            },
          })}
          onCancel={() => {
            setEditing(null);
          }}
          destroyOnHidden
        >
          <Form
            form={form}
            layout="vertical"
            requiredMark={false}
            onFinish={(v) => void onFinish(v)}
            initialValues={editing === 'new' ? { isActive: true, ...initialValues } : editing}
          >
            <Form.Item
              label="Nombre"
              name="name"
              rules={[{ required: true, message: 'Obligatorio' }]}
            >
              <Input autoComplete="off" />
            </Form.Item>
            {fields}
            <Form.Item label="Activo" name="isActive" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Form>
        </Modal>
      )}
    </Flex>
  );
}

const asMutation = (m: { mutateAsync: unknown; isPending: boolean }) =>
  m as { mutateAsync: (v: Record<string, unknown>) => Promise<unknown>; isPending: boolean };

function CategoriesTab() {
  const categories = useCategories();
  const save = useSaveCategory();
  const canManage = useCan('catalog.manage');
  const nameOf = (id: string | null) => categories.data?.find((c) => c.id === id)?.name ?? '—';
  return (
    <NamedTab<Category>
      noun="categoría"
      rows={categories.data}
      loading={categories.isPending}
      canManage={canManage}
      save={asMutation(save)}
      initialValues={{ parentId: null }}
      extraColumns={[{ title: 'Dentro de', dataIndex: 'parentId', render: nameOf }]}
      fields={
        <Form.Item label="Dentro de" name="parentId">
          <Select
            allowClear
            showSearch={{ optionFilterProp: 'label' }}
            placeholder="Ninguna (categoría principal)"
            options={(categories.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
          />
        </Form.Item>
      }
    />
  );
}

function BrandsTab() {
  const brands = useBrands();
  const save = useSaveBrand();
  const canManage = useCan('catalog.manage');
  return (
    <NamedTab
      noun="marca"
      rows={brands.data}
      loading={brands.isPending}
      canManage={canManage}
      save={asMutation(save)}
    />
  );
}

function SuppliersTab() {
  const suppliers = useSuppliers();
  const save = useSaveSupplier();
  const canManage = useCan('catalog.manage');
  const dash = (v: string | null) => v ?? '—';
  return (
    <NamedTab<Supplier>
      noun="proveedor"
      rows={suppliers.data}
      loading={suppliers.isPending}
      canManage={canManage}
      save={asMutation(save)}
      extraColumns={[
        { title: 'CUIT', dataIndex: 'taxId', render: dash },
        { title: 'Teléfono', dataIndex: 'phone', render: dash },
        { title: 'Mail', dataIndex: 'email', render: dash },
      ]}
      fields={
        <>
          <Form.Item label="CUIT" name="taxId">
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item label="Teléfono" name="phone">
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item label="Mail" name="email">
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item label="Notas" name="notes">
            <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
          </Form.Item>
        </>
      }
    />
  );
}

function PriceListsTab() {
  const lists = usePriceLists();
  const save = useSavePriceList();
  const canManage = useCan('prices.manage');
  return (
    <NamedTab<PriceList>
      noun="lista de precios"
      rows={lists.data}
      loading={lists.isPending}
      canManage={canManage}
      save={asMutation(save)}
      initialValues={{ isDefault: false }}
      extraColumns={[
        { title: 'Código', dataIndex: 'code' },
        {
          title: 'Por defecto',
          dataIndex: 'isDefault',
          render: (d: boolean) => (d ? <Tag color="processing">Por defecto</Tag> : '—'),
        },
      ]}
      fields={
        <>
          <Form.Item
            label="Código"
            name="code"
            rules={[{ required: true, message: 'Obligatorio' }]}
          >
            <Input autoComplete="off" />
          </Form.Item>
          <Form.Item label="Por defecto" name="isDefault" valuePropName="checked">
            <Switch />
          </Form.Item>
        </>
      }
    />
  );
}
