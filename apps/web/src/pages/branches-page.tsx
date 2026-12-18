import { PlusOutlined } from '@ant-design/icons';
import {
  LOCATION_KIND_LABELS,
  LOCATION_KINDS,
  type Branch,
  type BranchInput,
  type Location,
  type LocationInput,
} from '@fasttrack/shared';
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
  Tag,
  Typography,
} from 'antd';
import { Handoff, progressFooter, TableSkeleton } from '../craft/index.js';
import { useState } from 'react';
import { useBranches, useLocations, useSaveBranch, useSaveLocation } from '../api/admin.js';
import { useCan } from '../api/auth.js';
import { errorMessage, showFieldErrors } from '../api/client.js';

const activeTag = (active: boolean) =>
  active ? <Tag color="success">Activa</Tag> : <Tag>Inactiva</Tag>;

export function BranchesPage() {
  const branches = useBranches();
  const canManage = useCan('branches.manage');
  const [editing, setEditing] = useState<Branch | 'new' | null>(null);

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" gap="middle" wrap>
        <Typography.Title level={2} style={{ margin: 0 }}>
          Sucursales
        </Typography.Title>
        {canManage && (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditing('new');
            }}
          >
            Nueva sucursal
          </Button>
        )}
      </Flex>
      <Handoff loading={branches.isPending} skeleton={<TableSkeleton />}>
        <Table<Branch>
          rowKey="id"
          dataSource={branches.data}
          pagination={false}
          scroll={{ x: 560 }}
          expandable={{ expandedRowRender: (b) => <Locations branch={b} canManage={canManage} /> }}
          columns={[
            { title: 'Código', dataIndex: 'code' },
            { title: 'Nombre', dataIndex: 'name' },
            { title: 'Dirección', dataIndex: 'address', render: (a: string | null) => a ?? '—' },
            { title: 'Estado', dataIndex: 'isActive', render: activeTag },
            ...(canManage
              ? [
                  {
                    title: 'Acciones',
                    key: 'acciones',
                    render: (_: unknown, b: Branch) => (
                      <Button
                        size="small"
                        aria-label={`Editar ${b.name}`}
                        onClick={() => {
                          setEditing(b);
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
      </Handoff>
      {editing && (
        <BranchModal
          branch={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </Flex>
  );
}

function Locations({ branch, canManage }: { branch: Branch; canManage: boolean }) {
  const locations = useLocations(branch.id);
  const [editing, setEditing] = useState<Location | 'new' | null>(null);
  return (
    <Flex vertical gap="small">
      <Flex justify="space-between" align="center">
        <Typography.Text strong>Ubicaciones de {branch.name}</Typography.Text>
        {canManage && (
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => {
              setEditing('new');
            }}
          >
            Nueva ubicación
          </Button>
        )}
      </Flex>
      <Handoff loading={locations.isPending} skeleton={<TableSkeleton />}>
        <Table<Location>
          rowKey="id"
          size="small"
          dataSource={locations.data}
          pagination={false}
          columns={[
            { title: 'Código', dataIndex: 'code' },
            { title: 'Nombre', dataIndex: 'name' },
            {
              title: 'Tipo',
              dataIndex: 'kind',
              render: (k: Location['kind']) => LOCATION_KIND_LABELS[k],
            },
            { title: 'Estado', dataIndex: 'isActive', render: activeTag },
            ...(canManage
              ? [
                  {
                    title: 'Acciones',
                    key: 'acciones',
                    render: (_: unknown, l: Location) => (
                      <Button
                        size="small"
                        aria-label={`Editar ${l.name}`}
                        onClick={() => {
                          setEditing(l);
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
      </Handoff>
      {editing && (
        <LocationModal
          branchId={branch.id}
          location={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </Flex>
  );
}

function BranchModal({ branch, onClose }: { branch: Branch | null; onClose: () => void }) {
  const [form] = Form.useForm<BranchInput>();
  const save = useSaveBranch();
  const { message } = App.useApp();
  const onFinish = async (values: BranchInput) => {
    try {
      await save.mutateAsync({
        ...values,
        address: values.address || null,
        ...(branch && { id: branch.id }),
      });
      message.success(branch ? 'Sucursal actualizada' : 'Sucursal creada');
      onClose();
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title={branch ? `Editar ${branch.name}` : 'Nueva sucursal'}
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
      <Form<BranchInput>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void onFinish(values)}
        initialValues={branch ?? { isActive: true, allowNegativeStock: false }}
      >
        <Form.Item label="Código" name="code" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item label="Nombre" name="name" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item label="Dirección" name="address">
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item label="Activa" name="isActive" valuePropName="checked">
          <Switch />
        </Form.Item>
        <Form.Item
          label="Permitir stock negativo"
          name="allowNegativeStock"
          valuePropName="checked"
          extra="Para vender en mostrador antes de cargar la recepción; queda marcado para revisar."
        >
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function LocationModal({
  branchId,
  location,
  onClose,
}: {
  branchId: string;
  location: Location | null;
  onClose: () => void;
}) {
  const [form] = Form.useForm<LocationInput>();
  const save = useSaveLocation(branchId);
  const { message } = App.useApp();
  const onFinish = async (values: LocationInput) => {
    try {
      await save.mutateAsync({ ...values, ...(location && { id: location.id }) });
      message.success(location ? 'Ubicación actualizada' : 'Ubicación creada');
      onClose();
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };
  return (
    <Modal
      open
      title={location ? `Editar ${location.name}` : 'Nueva ubicación'}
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
      <Form<LocationInput>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void onFinish(values)}
        initialValues={location ?? { kind: 'storage', isActive: true }}
      >
        <Form.Item label="Código" name="code" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item label="Nombre" name="name" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item label="Tipo" name="kind">
          <Select
            options={LOCATION_KINDS.map((k) => ({ value: k, label: LOCATION_KIND_LABELS[k] }))}
          />
        </Form.Item>
        <Form.Item label="Activa" name="isActive" valuePropName="checked">
          <Switch />
        </Form.Item>
      </Form>
    </Modal>
  );
}
