import { ApiOutlined, PlusOutlined } from '@ant-design/icons';
import {
  POS_SCOPE_LABELS,
  POS_SCOPES,
  type PosCredentials,
  type PosIntegration,
  type PosIntegrationInput,
} from '@fasttrack/shared';
import {
  Alert,
  App,
  Button,
  Checkbox,
  Empty,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { QueryHandoff } from '../components/query-handoff.js';
import { useBranches, useLocations } from '../api/admin.js';
import { usePriceLists } from '../api/catalog.js';
import { errorMessage, showFieldErrors } from '../api/client.js';
import {
  useCreateIntegration,
  useIntegrationAction,
  useIntegrations,
} from '../api/integrations.js';
import { progressFooter } from '../craft/index.js';

const dateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString('es-AR', { dateStyle: 'short', timeStyle: 'short' }) : 'Nunca';

/** Configuración › Integraciones: cajas (Berry u otro punto de venta) que venden contra el stock. */
export function IntegrationsPage() {
  const integrations = useIntegrations();
  const action = useIntegrationAction();
  const { message } = App.useApp();
  const [creating, setCreating] = useState(false);
  const [shown, setShown] = useState<PosCredentials | null>(null);

  const run = async (row: PosIntegration, kind: 'rotate-key' | 'rotate-secret' | 'revoke') => {
    try {
      const result = await action.mutateAsync({ id: row.id, action: kind });
      if (kind === 'revoke') message.success(`${row.name} revocada`);
      else setShown(result);
    } catch (err) {
      message.error(errorMessage(err));
    }
  };

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" gap="middle" wrap>
        <Typography.Title level={2} style={{ margin: 0 }}>
          Integraciones
        </Typography.Title>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setCreating(true);
          }}
        >
          Nueva integración de caja
        </Button>
      </Flex>
      <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
        Una caja conectada (por ejemplo, Berry) lee el catálogo y los precios de una lista y
        descuenta el stock de una ubicación con cada venta. La clave y el secreto de firma se
        muestran una sola vez.
      </Typography.Paragraph>
      <QueryHandoff query={integrations}>
        <Table<PosIntegration>
          rowKey="id"
          dataSource={integrations.data}
          pagination={false}
          scroll={{ x: 860 }}
          locale={{
            emptyText: (
              <Empty
                image={<ApiOutlined style={{ fontSize: 32 }} />}
                description="Todavía no hay cajas conectadas"
              />
            ),
          }}
          columns={[
            {
              title: 'Nombre',
              dataIndex: 'name',
              render: (name: string, row) => (
                <Flex vertical>
                  <Typography.Text strong>{name}</Typography.Text>
                  <Typography.Text type="secondary" code>
                    {row.keyPrefix}
                  </Typography.Text>
                </Flex>
              ),
            },
            {
              title: 'Vende desde',
              render: (_, row) => (
                <Flex vertical>
                  <span>
                    {row.branchName} · {row.locationName}
                  </span>
                  <Typography.Text type="secondary">Lista {row.priceListName}</Typography.Text>
                </Flex>
              ),
            },
            {
              title: 'Permisos',
              dataIndex: 'scopes',
              render: (scopes: PosIntegration['scopes']) => (
                <Flex gap={4} wrap>
                  {scopes.map((s) => (
                    <Tag key={s}>{s}</Tag>
                  ))}
                </Flex>
              ),
            },
            { title: 'Último uso', dataIndex: 'lastUsedAt', render: dateTime },
            {
              title: 'Estado',
              dataIndex: 'status',
              render: (status: PosIntegration['status']) =>
                status === 'active' ? <Tag color="success">Activa</Tag> : <Tag>Revocada</Tag>,
            },
            {
              title: '',
              align: 'right',
              render: (_, row) =>
                row.status === 'active' && (
                  <Space size={4} wrap>
                    <Popconfirm
                      title="¿Rotar la clave?"
                      description="La clave actual deja de funcionar ya: pegá la nueva en la caja."
                      okText="Rotar"
                      cancelText="Cancelar"
                      onConfirm={() => void run(row, 'rotate-key')}
                    >
                      <Button size="small">Rotar clave</Button>
                    </Popconfirm>
                    <Popconfirm
                      title="¿Rotar el secreto de firma?"
                      description="El secreto actual deja de funcionar ya: pegá el nuevo en la caja."
                      okText="Rotar"
                      cancelText="Cancelar"
                      onConfirm={() => void run(row, 'rotate-secret')}
                    >
                      <Button size="small">Rotar secreto</Button>
                    </Popconfirm>
                    <Popconfirm
                      title={`¿Revocar ${row.name}?`}
                      description="La caja no podrá vender contra el stock ni leer el catálogo. No se deshace."
                      okText="Revocar"
                      okButtonProps={{ danger: true }}
                      cancelText="Cancelar"
                      onConfirm={() => void run(row, 'revoke')}
                    >
                      <Button size="small" danger>
                        Revocar
                      </Button>
                    </Popconfirm>
                  </Space>
                ),
            },
          ]}
        />
      </QueryHandoff>
      {creating && (
        <CreateModal
          onClose={() => {
            setCreating(false);
          }}
          onCreated={(credentials) => {
            setCreating(false);
            setShown(credentials);
          }}
        />
      )}
      {shown && (
        <CredentialsModal
          credentials={shown}
          onClose={() => {
            setShown(null);
          }}
        />
      )}
    </Flex>
  );
}

function LocationSelect({ branchId }: { branchId: string }) {
  const locations = useLocations(branchId);
  return (
    <Form.Item
      label="Ubicación de donde sale la mercadería"
      name="locationId"
      rules={[{ required: true, message: 'Elegí la ubicación' }]}
      extra="Normalmente, el salón de ventas."
    >
      <Select
        loading={locations.isPending}
        options={(locations.data ?? [])
          .filter((l) => l.isActive)
          .map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))}
      />
    </Form.Item>
  );
}

function CreateModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (credentials: PosCredentials) => void;
}) {
  const [form] = Form.useForm<PosIntegrationInput>();
  const branchId = Form.useWatch('branchId', form);
  const branches = useBranches();
  const priceLists = usePriceLists();
  const defaultList = priceLists.data?.find((l) => l.isDefault)?.id;
  // Las listas pueden llegar con el modal ya abierto: ahí se elige la de siempre.
  useEffect(() => {
    if (defaultList && !form.getFieldValue('priceListId'))
      form.setFieldValue('priceListId', defaultList);
  }, [defaultList, form]);
  const create = useCreateIntegration();
  const { message } = App.useApp();

  const onFinish = async (values: PosIntegrationInput) => {
    try {
      onCreated(await create.mutateAsync(values));
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Modal
      open
      title="Nueva integración de caja"
      cancelText="Cancelar"
      footer={progressFooter({
        busy: create.isPending,
        okText: 'Crear',
        onOk: () => {
          form.submit();
        },
      })}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form<PosIntegrationInput>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void onFinish(values)}
        onValuesChange={(changed: Partial<PosIntegrationInput>) => {
          if ('branchId' in changed) form.setFieldValue('locationId', undefined);
        }}
        initialValues={{
          name: 'Berry',
          scopes: [...POS_SCOPES],
          priceListId: defaultList,
        }}
      >
        <Form.Item label="Nombre" name="name" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item
          label="Sucursal"
          name="branchId"
          rules={[{ required: true, message: 'Elegí la sucursal' }]}
        >
          <Select
            loading={branches.isPending}
            options={(branches.data ?? [])
              .filter((b) => b.isActive)
              .map((b) => ({ value: b.id, label: b.name }))}
          />
        </Form.Item>
        {branchId && <LocationSelect branchId={branchId} />}
        <Form.Item
          label="Lista de precios"
          name="priceListId"
          rules={[{ required: true, message: 'Elegí la lista' }]}
        >
          <Select
            loading={priceLists.isPending}
            options={(priceLists.data ?? []).map((l) => ({ value: l.id, label: l.name }))}
          />
        </Form.Item>
        <Form.Item
          label="Permisos"
          name="scopes"
          rules={[{ required: true, message: 'Elegí al menos uno' }]}
        >
          <Checkbox.Group
            style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
            options={POS_SCOPES.map((s) => ({ value: s, label: POS_SCOPE_LABELS[s] }))}
          />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function CredentialsModal({
  credentials,
  onClose,
}: {
  credentials: PosCredentials;
  onClose: () => void;
}) {
  return (
    <Modal
      open
      title={`Credenciales de ${credentials.integration.name}`}
      okText="Ya las guardé"
      cancelButtonProps={{ style: { display: 'none' } }}
      onOk={onClose}
      onCancel={onClose}
      mask={{ closable: false }}
    >
      <Flex vertical gap="middle">
        <Alert
          type="warning"
          showIcon
          title="Copialas ahora: no se vuelven a mostrar"
          description="Pegalas en la caja (en Berry: Configuración › Fasttrack). Si se pierden, rotalas."
        />
        {credentials.apiKey && (
          <div>
            <Typography.Text type="secondary">Clave de API</Typography.Text>
            <Typography.Paragraph code copyable style={{ wordBreak: 'break-all', margin: 0 }}>
              {credentials.apiKey}
            </Typography.Paragraph>
          </div>
        )}
        {credentials.signingSecret && (
          <div>
            <Typography.Text type="secondary">Secreto de firma</Typography.Text>
            <Typography.Paragraph code copyable style={{ wordBreak: 'break-all', margin: 0 }}>
              {credentials.signingSecret}
            </Typography.Paragraph>
          </div>
        )}
        <Typography.Text type="secondary">
          URL de Fasttrack para la caja:{' '}
          <Typography.Text code>{window.location.origin}</Typography.Text>
        </Typography.Text>
      </Flex>
    </Modal>
  );
}
