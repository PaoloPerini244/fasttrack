import { DeleteOutlined, PlusOutlined, StarOutlined, UploadOutlined } from '@ant-design/icons';
import {
  PRODUCT_UNIT_LABELS,
  PRODUCT_UNITS,
  type CatalogProduct,
  type Product,
  type ProductDetail,
  type ProductInput,
  type ProductQuery,
} from '@fasttrack/shared';
import {
  Alert,
  App,
  Button,
  DatePicker,
  Divider,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Spin,
  Switch,
  Table,
  Tag,
  Typography,
  Upload,
} from 'antd';
import {
  confirmHold,
  Handoff,
  ProgressButton,
  progressFooter,
  TableSkeleton,
} from '../craft/index.js';
import dayjs, { type Dayjs } from 'dayjs';
import { useEffect, useState } from 'react';
import { useCan } from '../api/auth.js';
import {
  useBrands,
  useCategories,
  useImportCatalog,
  usePriceLists,
  useProduct,
  useProductChanges,
  useProducts,
  useSaveProduct,
  useSuppliers,
} from '../api/catalog.js';
import { ApiError, errorMessage, showFieldErrors } from '../api/client.js';
import { availableCell, BranchStockTable } from './catalog-stock.js';

const money = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });
export const formatMoney = (n: number | null) => (n === null ? '—' : money.format(n));
const VAT_RATES = [0, 10.5, 21, 27];
const activeTag = (active: boolean) =>
  active ? <Tag color="success">Activo</Tag> : <Tag>Inactivo</Tag>;

export function ProductsTab() {
  const canManage = useCan('catalog.manage');
  const categories = useCategories();
  const brands = useBrands();
  const [query, setQuery] = useState<ProductQuery>({ page: 1, pageSize: 20 });
  const products = useProducts(query);
  // Id del producto abierto, 'new' para el alta o null.
  const [open, setOpen] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const update = (patch: Partial<ProductQuery>) => {
    setQuery((q) => ({ ...q, page: 1, ...patch }));
  };

  return (
    <Flex vertical gap="middle">
      <Flex gap="small" wrap align="center">
        <Input.Search
          aria-label="Buscar por nombre o código"
          placeholder="Buscar por nombre o código (o escaneá)"
          allowClear
          enterButton="Buscar"
          style={{ maxWidth: 420 }}
          onSearch={(q) => {
            update({ q: q.trim() || undefined });
          }}
        />
        <Select
          aria-label="Categoría"
          placeholder="Categoría"
          allowClear
          showSearch={{ optionFilterProp: 'label' }}
          style={{ minWidth: 170 }}
          options={(categories.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
          onChange={(categoryId?: string) => {
            update({ categoryId });
          }}
        />
        <Select
          aria-label="Marca"
          placeholder="Marca"
          allowClear
          showSearch={{ optionFilterProp: 'label' }}
          style={{ minWidth: 170 }}
          options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))}
          onChange={(brandId?: string) => {
            update({ brandId });
          }}
        />
        <Select
          aria-label="Estado"
          placeholder="Estado"
          allowClear
          style={{ minWidth: 130 }}
          options={[
            { value: 'true', label: 'Activos' },
            { value: 'false', label: 'Inactivos' },
          ]}
          onChange={(active?: 'true' | 'false') => {
            update({ active });
          }}
        />
        <Select
          aria-label="Stock"
          placeholder="Stock"
          allowClear
          style={{ minWidth: 150 }}
          options={[
            { value: 'out', label: 'Sin stock' },
            { value: 'low', label: 'Bajo mínimo' },
          ]}
          onChange={(stock?: 'out' | 'low') => {
            update({ stock });
          }}
        />
        {canManage && (
          <Flex gap="small" style={{ marginInlineStart: 'auto' }}>
            <Button
              icon={<UploadOutlined />}
              onClick={() => {
                setImporting(true);
              }}
            >
              Importar CSV
            </Button>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setOpen('new');
              }}
            >
              Nuevo producto
            </Button>
          </Flex>
        )}
      </Flex>
      {products.data?.matchedBy === 'code' && (
        <Typography.Text type="secondary">Encontrado por código exacto</Typography.Text>
      )}
      {products.isError && <Alert type="error" showIcon title={errorMessage(products.error)} />}
      <Handoff loading={products.isPending} skeleton={<TableSkeleton />}>
        <Table<CatalogProduct>
          rowKey="id"
          loading={products.isFetching}
          dataSource={products.data?.items}
          scroll={{ x: 900 }}
          pagination={{
            current: query.page ?? 1,
            pageSize: query.pageSize ?? 20,
            total: products.data?.total ?? 0,
            showSizeChanger: true,
            showTotal: (total) => `${total} productos`,
          }}
          onChange={(p) => {
            setQuery((q) => ({ ...q, page: p.current ?? 1, pageSize: p.pageSize ?? 20 }));
          }}
          columns={[
            { title: 'SKU', dataIndex: 'sku', width: 120 },
            {
              title: 'Nombre',
              dataIndex: 'name',
              render: (name: string, p) => (
                <Button
                  type="link"
                  style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'start' }}
                  onClick={() => {
                    setOpen(p.id);
                  }}
                >
                  {name}
                </Button>
              ),
            },
            {
              title: 'Categoría',
              dataIndex: 'categoryName',
              render: (c: string | null) => c ?? '—',
            },
            { title: 'Marca', dataIndex: 'brandName', render: (b: string | null) => b ?? '—' },
            {
              title: 'Unidad',
              dataIndex: 'unit',
              render: (u: Product['unit'], p) => (
                <>
                  {PRODUCT_UNIT_LABELS[u]}
                  {p.isWeighable && (
                    <Tag style={{ marginInlineStart: 8 }}>Pesable · PLU {p.plu}</Tag>
                  )}
                </>
              ),
            },
            {
              title: 'Precio',
              dataIndex: 'price',
              align: 'end',
              render: (n: number | null) => formatMoney(n),
            },
            {
              title: 'Disponible',
              dataIndex: 'available',
              align: 'end',
              render: (n: number, p) => availableCell(n, p.stockStatus),
            },
            {
              title: 'Códigos',
              dataIndex: 'barcodes',
              render: (codes: string[]) =>
                codes.length === 0
                  ? '—'
                  : codes.length === 1
                    ? codes[0]
                    : `${codes[0]} +${codes.length - 1}`,
            },
            { title: 'Estado', dataIndex: 'isActive', render: activeTag },
          ]}
        />
      </Handoff>
      {open && (
        <ProductDrawer
          productId={open === 'new' ? null : open}
          canManage={canManage}
          onCreated={setOpen}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {importing && (
        <ImportModal
          onClose={() => {
            setImporting(false);
          }}
        />
      )}
    </Flex>
  );
}

function ProductDrawer({
  productId,
  canManage,
  onCreated,
  onClose,
}: {
  productId: string | null;
  canManage: boolean;
  onCreated: (id: string) => void;
  onClose: () => void;
}) {
  const product = useProduct(productId);
  const title = productId ? (product.data?.name ?? 'Producto') : 'Nuevo producto';
  return (
    <Drawer open title={title} size="large" onClose={onClose} destroyOnHidden>
      {productId && product.isPending ? (
        <Spin description="Cargando" />
      ) : product.isError ? (
        <Alert type="error" showIcon title={errorMessage(product.error)} />
      ) : (
        <Flex vertical gap="small">
          <ProductForm product={product.data ?? null} canManage={canManage} onCreated={onCreated} />
          {product.data && <ProductExtras product={product.data} canManage={canManage} />}
        </Flex>
      )}
    </Drawer>
  );
}

function ProductForm({
  product,
  canManage,
  onCreated,
}: {
  product: ProductDetail | null;
  canManage: boolean;
  onCreated: (id: string) => void;
}) {
  const [form] = Form.useForm<ProductInput>();
  const save = useSaveProduct();
  const categories = useCategories();
  const brands = useBrands();
  const { message } = App.useApp();
  const isWeighable = Form.useWatch('isWeighable', form) ?? false;

  const onFinish = async (values: ProductInput) => {
    try {
      const saved = await save.mutateAsync({
        ...values,
        plu: values.isWeighable ? values.plu || null : null,
        ...(product && { id: product.id }),
      });
      message.success(product ? 'Producto actualizado' : 'Producto creado');
      if (!product) onCreated(saved.id);
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Form<ProductInput>
      form={form}
      layout="vertical"
      requiredMark={false}
      disabled={!canManage}
      onFinish={(values) => void onFinish(values)}
      onValuesChange={(changed: Partial<ProductInput>) => {
        if (changed.isWeighable) form.setFieldValue('unit', 'kg');
      }}
      initialValues={
        product ?? {
          unit: 'unit',
          vatRate: 21,
          isWeighable: false,
          tracksLots: false,
          tracksExpiry: false,
          isActive: true,
        }
      }
    >
      <Flex gap="middle" wrap>
        <Form.Item
          label="SKU"
          name="sku"
          rules={[{ required: true, message: 'Obligatorio' }]}
          style={{ flex: '1 1 140px' }}
        >
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item
          label="Nombre"
          name="name"
          rules={[{ required: true, message: 'Obligatorio' }]}
          style={{ flex: '3 1 260px' }}
        >
          <Input autoComplete="off" />
        </Form.Item>
      </Flex>
      <Form.Item label="Descripción" name="description">
        <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} />
      </Form.Item>
      <Flex gap="middle" wrap>
        <Form.Item
          label="Categoría"
          name="categoryId"
          // Vaciado va como `null`: sin valor, el JSON lo descarta y no se borraría.
          normalize={(v: string | undefined) => v ?? null}
          style={{ flex: '1 1 200px' }}
        >
          <Select
            allowClear
            showSearch={{ optionFilterProp: 'label' }}
            options={(categories.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
          />
        </Form.Item>
        <Form.Item
          label="Marca"
          name="brandId"
          normalize={(v: string | undefined) => v ?? null}
          style={{ flex: '1 1 200px' }}
        >
          <Select
            allowClear
            showSearch={{ optionFilterProp: 'label' }}
            options={(brands.data ?? []).map((b) => ({ value: b.id, label: b.name }))}
          />
        </Form.Item>
      </Flex>
      <Flex gap="middle" wrap>
        <Form.Item label="Unidad" name="unit" style={{ flex: '1 1 120px' }}>
          <Select
            disabled={isWeighable || !canManage}
            options={PRODUCT_UNITS.map((u) => ({ value: u, label: PRODUCT_UNIT_LABELS[u] }))}
          />
        </Form.Item>
        <Form.Item label="IVA" name="vatRate" style={{ flex: '1 1 100px' }}>
          <Select options={VAT_RATES.map((v) => ({ value: v, label: `${v} %` }))} />
        </Form.Item>
        <Form.Item label="Pesable" name="isWeighable" valuePropName="checked">
          <Switch />
        </Form.Item>
        {isWeighable && (
          <Form.Item label="PLU de balanza" name="plu" style={{ flex: '1 1 120px' }}>
            <Input autoComplete="off" inputMode="numeric" maxLength={5} />
          </Form.Item>
        )}
      </Flex>
      <Flex gap="large" wrap>
        <Form.Item label="Controla lotes" name="tracksLots" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item label="Controla vencimiento" name="tracksExpiry" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item label="Activo" name="isActive" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Flex>
      {canManage && (
        <ProgressButton type="primary" htmlType="submit" busy={save.isPending}>
          {product ? 'Guardar cambios' : 'Crear producto'}
        </ProgressButton>
      )}
    </Form>
  );
}

/** Códigos de barras, sinónimos, precios y proveedores de un producto ya creado. */
function ProductExtras({ product, canManage }: { product: ProductDetail; canManage: boolean }) {
  const changes = useProductChanges(product.id);
  const canPrice = useCan('prices.manage');
  const canAdjust = useCan('stock.adjust');
  const priceLists = usePriceLists();
  const suppliers = useSuppliers();
  const { message, modal } = App.useApp();
  const [code, setCode] = useState('');
  const [factor, setFactor] = useState<number | null>(1);
  const [term, setTerm] = useState('');
  const run = async (action: Promise<unknown>, ok: string) => {
    try {
      await action;
      message.success(ok);
      return true;
    } catch (err) {
      message.error(
        err instanceof ApiError && err.issues[0] ? err.issues[0].message : errorMessage(err),
      );
      return false;
    }
  };
  const listName = (id: string) => priceLists.data?.find((l) => l.id === id)?.name ?? '—';

  return (
    <>
      <Divider titlePlacement="start">Códigos de barras</Divider>
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={product.barcodeList}
        locale={{ emptyText: 'Sin códigos' }}
        columns={[
          { title: 'Código', dataIndex: 'code' },
          { title: 'Tipo', dataIndex: 'kind', render: (k: string) => k.toUpperCase() },
          { title: 'Unidades', dataIndex: 'factor' },
          ...(canManage
            ? [
                {
                  title: 'Acciones',
                  key: 'acciones',
                  render: (_: unknown, b: { id: string; code: string }) => (
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={`Quitar ${b.code}`}
                      onClick={() => {
                        confirmHold(modal, {
                          title: `¿Quitar el código ${b.code}?`,
                          okText: 'Quitar',
                          onConfirm: () =>
                            void run(changes.removeBarcode.mutateAsync(b.id), 'Código quitado'),
                        });
                      }}
                    >
                      Quitar
                    </Button>
                  ),
                },
              ]
            : []),
        ]}
      />
      {canManage && (
        <Flex gap="small" wrap>
          <Input
            aria-label="Código nuevo"
            placeholder="Código (escaneá o escribí)"
            value={code}
            style={{ maxWidth: 240 }}
            onChange={(e) => {
              setCode(e.target.value);
            }}
          />
          <InputNumber
            aria-label="Unidades por código"
            min={0.001}
            value={factor}
            suffix="u."
            onChange={setFactor}
          />
          <Button
            icon={<PlusOutlined />}
            onClick={() =>
              void run(
                changes.addBarcode.mutateAsync({ code: code.trim(), factor: factor ?? 1 }),
                'Código agregado',
              ).then((ok) => {
                if (ok) setCode('');
              })
            }
          >
            Agregar código
          </Button>
        </Flex>
      )}

      <Divider titlePlacement="start">Sinónimos (para el bot)</Divider>
      <Flex gap="small" wrap>
        {product.synonyms.length === 0 && (
          <Typography.Text type="secondary">Sin sinónimos</Typography.Text>
        )}
        {product.synonyms.map((s) => (
          <Tag
            key={s.id}
            closable={canManage}
            closeIcon={canManage ? <DeleteOutlined aria-label={`Quitar ${s.term}`} /> : undefined}
            onClose={(e) => {
              e.preventDefault();
              void run(changes.removeSynonym.mutateAsync(s.id), 'Sinónimo quitado');
            }}
          >
            {s.term}
          </Tag>
        ))}
      </Flex>
      {canManage && (
        <Flex gap="small">
          <Input
            aria-label="Sinónimo nuevo"
            placeholder="Ej.: fernet"
            value={term}
            style={{ maxWidth: 240 }}
            onChange={(e) => {
              setTerm(e.target.value);
            }}
          />
          <Button
            icon={<PlusOutlined />}
            onClick={() =>
              void run(changes.addSynonym.mutateAsync(term.trim()), 'Sinónimo agregado').then(
                (ok) => {
                  if (ok) setTerm('');
                },
              )
            }
          >
            Agregar sinónimo
          </Button>
        </Flex>
      )}

      <Divider titlePlacement="start">Precios</Divider>
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        dataSource={product.prices}
        locale={{ emptyText: 'Sin precios' }}
        columns={[
          { title: 'Lista', dataIndex: 'priceListId', render: listName },
          { title: 'Precio', dataIndex: 'price', align: 'end', render: formatMoney },
          {
            title: 'Desde',
            dataIndex: 'validFrom',
            render: (d: Date) => dayjs(d).format('DD/MM/YYYY HH:mm'),
          },
          {
            title: 'Hasta',
            dataIndex: 'validTo',
            render: (d: Date | null) => (d ? dayjs(d).format('DD/MM/YYYY HH:mm') : 'Vigente'),
          },
        ]}
      />
      {canPrice && (
        <PriceForm
          lists={priceLists.data ?? []}
          onSubmit={(v) => run(changes.setPrice.mutateAsync(v), 'Precio guardado')}
        />
      )}

      <Divider titlePlacement="start">Proveedores</Divider>
      <Table
        rowKey="supplierId"
        size="small"
        pagination={false}
        dataSource={product.suppliers}
        locale={{ emptyText: 'Sin proveedores' }}
        columns={[
          {
            title: 'Proveedor',
            dataIndex: 'supplierName',
            render: (name: string, s: ProductDetail['suppliers'][number]) => (
              <Flex gap="small" wrap align="center">
                {name}
                {(s.isPreferred || product.suppliers.length === 1) && (
                  <Tag color="processing">Principal</Tag>
                )}
              </Flex>
            ),
          },
          { title: 'Código', dataIndex: 'supplierCode', render: (c: string | null) => c ?? '—' },
          { title: 'Último costo', dataIndex: 'lastCost', align: 'end', render: formatMoney },
          { title: 'Unidades por bulto', dataIndex: 'purchaseFactor' },
          ...(canManage
            ? [
                {
                  title: 'Acciones',
                  key: 'acciones',
                  render: (_: unknown, s: ProductDetail['suppliers'][number]) => (
                    <Flex gap="small" wrap>
                      {!s.isPreferred && product.suppliers.length > 1 && (
                        <Button
                          size="small"
                          icon={<StarOutlined />}
                          aria-label={`Marcar ${s.supplierName} como principal`}
                          onClick={() =>
                            void run(
                              changes.setPreferredSupplier.mutateAsync(s.supplierId),
                              'Proveedor principal guardado',
                            )
                          }
                        >
                          Principal
                        </Button>
                      )}
                      <Button
                        size="small"
                        danger
                        icon={<DeleteOutlined />}
                        aria-label={`Quitar ${s.supplierName}`}
                        onClick={() => {
                          confirmHold(modal, {
                            title: `¿Quitar a ${s.supplierName} de este producto?`,
                            okText: 'Quitar',
                            onConfirm: () =>
                              void run(
                                changes.removeSupplier.mutateAsync(s.supplierId),
                                'Proveedor quitado',
                              ),
                          });
                        }}
                      >
                        Quitar
                      </Button>
                    </Flex>
                  ),
                },
              ]
            : []),
        ]}
      />
      {canManage && (
        <SupplierLinkForm
          suppliers={suppliers.data?.filter((s) => s.isActive) ?? []}
          onSubmit={(v) => run(changes.setSupplier.mutateAsync(v), 'Proveedor guardado')}
        />
      )}

      <Divider titlePlacement="start">Stock y reposición</Divider>
      <BranchStockTable
        stock={product.stock}
        canEdit={canAdjust}
        onSave={(branchId, limits) =>
          run(
            changes.saveBranchSettings.mutateAsync({ branchId, ...limits }),
            'Mínimo, punto de pedido y máximo guardados',
          )
        }
      />
    </>
  );
}

interface PriceValues {
  priceListId: string;
  price: number;
  validFrom?: Dayjs | null;
}

function PriceForm({
  lists,
  onSubmit,
}: {
  lists: { id: string; name: string; isDefault: boolean }[];
  onSubmit: (v: { priceListId: string; price: number; validFrom?: Date }) => Promise<boolean>;
}) {
  const [form] = Form.useForm<PriceValues>();
  const defaultList = lists.find((l) => l.isDefault)?.id;
  // Las listas pueden llegar después de abrir la ficha: ahí se elige la de siempre.
  useEffect(() => {
    if (defaultList && !form.getFieldValue('priceListId'))
      form.setFieldValue('priceListId', defaultList);
  }, [defaultList, form]);
  return (
    <Form<PriceValues>
      form={form}
      layout="inline"
      requiredMark={false}
      initialValues={{ priceListId: defaultList }}
      onFinish={(v) =>
        void onSubmit({
          priceListId: v.priceListId,
          price: v.price,
          ...(v.validFrom && { validFrom: v.validFrom.toDate() }),
        }).then((ok) => {
          if (ok) form.resetFields(['price', 'validFrom']);
        })
      }
      style={{ rowGap: 8 }}
    >
      <Form.Item name="priceListId" rules={[{ required: true, message: 'Elegí una lista' }]}>
        <Select
          aria-label="Lista de precios"
          placeholder="Lista"
          style={{ minWidth: 140 }}
          options={lists.map((l) => ({ value: l.id, label: l.name }))}
        />
      </Form.Item>
      <Form.Item name="price" rules={[{ required: true, message: 'Obligatorio' }]}>
        <InputNumber aria-label="Precio con IVA" placeholder="Precio con IVA" min={0} prefix="$" />
      </Form.Item>
      <Form.Item name="validFrom">
        <DatePicker
          aria-label="Rige desde"
          placeholder="Desde (ahora)"
          showTime
          format="DD/MM/YYYY HH:mm"
        />
      </Form.Item>
      <Button htmlType="submit" icon={<PlusOutlined />}>
        Nuevo precio
      </Button>
    </Form>
  );
}

interface SupplierLinkValues {
  supplierId: string;
  supplierCode?: string;
  lastCost?: number | null;
  purchaseFactor?: number | null;
}

function SupplierLinkForm({
  suppliers,
  onSubmit,
}: {
  suppliers: { id: string; name: string }[];
  onSubmit: (v: {
    supplierId: string;
    supplierCode: string | null;
    lastCost: number | null;
    purchaseFactor: number;
  }) => Promise<boolean>;
}) {
  const [form] = Form.useForm<SupplierLinkValues>();
  return (
    <Form<SupplierLinkValues>
      form={form}
      layout="inline"
      requiredMark={false}
      style={{ rowGap: 8 }}
      onFinish={(v) =>
        void onSubmit({
          supplierId: v.supplierId,
          supplierCode: v.supplierCode?.trim() || null,
          lastCost: v.lastCost ?? null,
          purchaseFactor: v.purchaseFactor ?? 1,
        }).then((ok) => {
          if (ok) form.resetFields();
        })
      }
    >
      <Form.Item name="supplierId" rules={[{ required: true, message: 'Elegí un proveedor' }]}>
        <Select
          aria-label="Proveedor"
          placeholder="Proveedor"
          showSearch={{ optionFilterProp: 'label' }}
          style={{ minWidth: 160 }}
          options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
        />
      </Form.Item>
      <Form.Item name="supplierCode">
        <Input aria-label="Código del proveedor" placeholder="Código del proveedor" />
      </Form.Item>
      <Form.Item name="lastCost">
        <InputNumber aria-label="Costo" placeholder="Costo" min={0} prefix="$" />
      </Form.Item>
      <Form.Item name="purchaseFactor">
        <InputNumber aria-label="Unidades por bulto" placeholder="Unid. por bulto" min={0.001} />
      </Form.Item>
      <Button htmlType="submit" icon={<PlusOutlined />}>
        Vincular
      </Button>
    </Form>
  );
}

function ImportModal({ onClose }: { onClose: () => void }) {
  const importCsv = useImportCatalog();
  const { message } = App.useApp();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const issues = importCsv.error instanceof ApiError ? importCsv.error.issues : [];

  const onOk = async () => {
    if (!file) return;
    try {
      const r = await importCsv.mutateAsync(file.text);
      message.success(
        `Catálogo importado: ${r.created} nuevos, ${r.updated} actualizados, ${r.prices} precios`,
      );
      onClose();
    } catch {
      // Los errores por línea se muestran en el modal.
    }
  };

  return (
    <Modal
      open
      title="Importar catálogo (CSV)"
      cancelText="Cancelar"
      footer={progressFooter({
        busy: importCsv.isPending,
        okText: 'Importar',
        onOk: () => void onOk(),
        disabled: !file,
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Flex vertical gap="middle">
        <Typography.Paragraph style={{ margin: 0 }}>
          Columnas: <Typography.Text code>sku</Typography.Text> y{' '}
          <Typography.Text code>nombre</Typography.Text> obligatorias; opcionales descripcion,
          categoria, marca, unidad (unidad, kg o l), pesable, plu, iva, codigos (separados por |,
          con las unidades después de *: <Typography.Text code>7790001234567*12</Typography.Text>),
          precio, sinonimos, proveedor, codigo_proveedor y costo. Separador coma o punto y coma. Si
          una fila tiene un error no se importa nada.
        </Typography.Paragraph>
        <Upload
          accept=".csv,text/csv"
          maxCount={1}
          showUploadList={false}
          beforeUpload={async (f) => {
            setFile({ name: f.name, text: await f.text() });
            importCsv.reset();
            return false;
          }}
        >
          <Button icon={<UploadOutlined />}>
            {file ? `Archivo: ${file.name}` : 'Elegir archivo'}
          </Button>
        </Upload>
        {importCsv.isError && (
          <Alert
            type="error"
            showIcon
            title={errorMessage(importCsv.error)}
            description={
              issues.length > 0 && (
                <ul style={{ margin: 0, paddingInlineStart: 18, maxHeight: 200, overflow: 'auto' }}>
                  {issues.slice(0, 50).map((i) => (
                    <li key={`${i.path}-${i.message}`}>
                      {i.path}: {i.message}
                    </li>
                  ))}
                </ul>
              )
            }
          />
        )}
      </Flex>
    </Modal>
  );
}
