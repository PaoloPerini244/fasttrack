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
import { QueryHandoff, type QueryState } from '../components/query-handoff.js';
import { progressFooter, SearchExpand } from '../craft/index.js';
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

/** Un Select vaciado da `undefined` y el JSON lo descarta: para borrar el dato va `null`. */
const emptyToNull = (v: unknown) => v ?? null;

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

interface SaveNamed {
  mutateAsync: (v: Record<string, unknown>) => Promise<unknown>;
  isPending: boolean;
}

/** Tabla filtrable por nombre con alta y edición en un modal. */
function NamedTab<T extends Named>({
  noun,
  query,
  canManage,
  extraColumns = [],
  fields,
  save,
  initialValues,
}: {
  noun: string;
  query: QueryState & { data: T[] | undefined };
  canManage: boolean;
  extraColumns?: TableColumnsType<T>;
  fields?: ReactNode;
  save: SaveNamed;
  initialValues?: Record<string, unknown>;
}) {
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<T | 'new' | null>(null);
  const needle = filter.trim().toLowerCase();
  const shown = query.data?.filter((r) => r.name.toLowerCase().includes(needle));

  return (
    <Flex vertical gap="middle">
      <Flex gap="small" wrap justify="space-between">
        <SearchExpand placeholder={`Filtrar ${noun}`} onSearch={setFilter} />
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
      <QueryHandoff query={query}>
        <Table<T>
          rowKey="id"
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
      </QueryHandoff>
      {editing && (
        <NamedModal
          noun={noun}
          editing={editing === 'new' ? null : editing}
          fields={fields}
          save={save}
          initialValues={initialValues}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </Flex>
  );
}

/** Alta y edición: el formulario nace con cada apertura, así nunca arrastra lo de otro ítem. */
function NamedModal({
  noun,
  editing,
  fields,
  save,
  initialValues,
  onClose,
}: {
  noun: string;
  editing: Named | null;
  fields: ReactNode;
  save: SaveNamed;
  initialValues: Record<string, unknown> | undefined;
  onClose: () => void;
}) {
  const [form] = Form.useForm<Record<string, unknown>>();
  const { message } = App.useApp();

  const onFinish = async (values: Record<string, unknown>) => {
    try {
      await save.mutateAsync({ ...values, ...(editing && { id: editing.id }) });
      message.success('Guardado');
      onClose();
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Modal
      open
      title={editing ? `Editar ${editing.name}` : `Agregar ${noun}`}
      cancelText="Cancelar"
      footer={progressFooter({
        busy: save.isPending,
        okText: 'Guardar',
        onOk: () => {
          form.submit();
        },
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(v) => void onFinish(v)}
        initialValues={editing ? { ...editing } : { isActive: true, ...initialValues }}
      >
        <Form.Item label="Nombre" name="name" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        {fields}
        <Form.Item label="Activo" name="isActive" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}

const asMutation = (m: { mutateAsync: unknown; isPending: boolean }) => m as SaveNamed;

function CategoriesTab() {
  const categories = useCategories();
  const save = useSaveCategory();
  const canManage = useCan('catalog.manage');
  const nameOf = (id: string | null) => categories.data?.find((c) => c.id === id)?.name ?? '—';
  return (
    <NamedTab<Category>
      noun="categoría"
      query={categories}
      canManage={canManage}
      save={asMutation(save)}
      initialValues={{ parentId: null }}
      extraColumns={[{ title: 'Dentro de', dataIndex: 'parentId', render: nameOf }]}
      fields={
        <Form.Item label="Dentro de" name="parentId" normalize={emptyToNull}>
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
  return <NamedTab noun="marca" query={brands} canManage={canManage} save={asMutation(save)} />;
}

function SuppliersTab() {
  const suppliers = useSuppliers();
  const save = useSaveSupplier();
  const canManage = useCan('catalog.manage');
  const dash = (v: string | null) => v ?? '—';
  return (
    <NamedTab<Supplier>
      noun="proveedor"
      query={suppliers}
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
      query={lists}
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
