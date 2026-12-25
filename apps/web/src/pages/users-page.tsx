import { PlusOutlined } from '@ant-design/icons';
import { ROLE_LABELS, ROLES, type Role, type User } from '@fasttrack/shared';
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
import { QueryHandoff } from '../components/query-handoff.js';
import { progressFooter } from '../craft/index.js';
import { useState } from 'react';
import { useBranches, useSaveUser, useUsers } from '../api/admin.js';
import { useMe } from '../api/auth.js';
import { errorMessage, showFieldErrors } from '../api/client.js';

interface UserForm {
  name: string;
  email: string;
  password?: string;
  role: Role;
  branchId: string | null;
  isActive: boolean;
}

const ALL_BRANCHES = '';

export function UsersPage() {
  const users = useUsers();
  const branches = useBranches();
  const me = useMe().data;
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const branchName = (id: string | null) =>
    id ? (branches.data?.find((b) => b.id === id)?.name ?? '—') : 'Todas';

  return (
    <Flex vertical gap="middle">
      <Flex justify="space-between" align="center" gap="middle" wrap>
        <Typography.Title level={2} style={{ margin: 0 }}>
          Usuarios
        </Typography.Title>
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            setEditing('new');
          }}
        >
          Nuevo usuario
        </Button>
      </Flex>
      <QueryHandoff query={users}>
        <Table<User>
          rowKey="id"
          dataSource={users.data}
          pagination={false}
          scroll={{ x: 640 }}
          columns={[
            { title: 'Nombre', dataIndex: 'name' },
            { title: 'Mail', dataIndex: 'email' },
            { title: 'Rol', dataIndex: 'role', render: (r: Role) => ROLE_LABELS[r] },
            { title: 'Sucursal', dataIndex: 'branchId', render: branchName },
            {
              title: 'Estado',
              dataIndex: 'isActive',
              render: (active: boolean) =>
                active ? <Tag color="success">Activo</Tag> : <Tag>Inactivo</Tag>,
            },
            {
              title: 'Acciones',
              key: 'acciones',
              render: (_, user) => (
                <Button
                  size="small"
                  aria-label={`Editar ${user.name}`}
                  onClick={() => {
                    setEditing(user);
                  }}
                >
                  Editar
                </Button>
              ),
            },
          ]}
        />
      </QueryHandoff>
      {editing && (
        <UserModal
          user={editing === 'new' ? null : editing}
          isSelf={editing !== 'new' && editing.id === me?.user.id}
          branches={branches.data ?? []}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </Flex>
  );
}

function UserModal({
  user,
  isSelf,
  branches,
  onClose,
}: {
  user: User | null;
  isSelf: boolean;
  branches: { id: string; name: string }[];
  onClose: () => void;
}) {
  const [form] = Form.useForm<UserForm>();
  const save = useSaveUser();
  const { message } = App.useApp();
  const role = Form.useWatch('role', form);

  const onFinish = async (values: UserForm) => {
    const branchId = values.role === 'owner' ? null : values.branchId || null;
    try {
      if (user) {
        await save.mutateAsync({
          id: user.id,
          name: values.name,
          ...(values.password && { password: values.password }),
          ...(!isSelf && { role: values.role, branchId, isActive: values.isActive }),
        });
      } else {
        await save.mutateAsync({
          name: values.name,
          email: values.email,
          password: values.password ?? '',
          role: values.role,
          branchId,
        });
      }
      message.success(user ? 'Usuario actualizado' : 'Usuario creado');
      onClose();
    } catch (err) {
      if (!showFieldErrors(form, err)) message.error(errorMessage(err));
    }
  };

  return (
    <Modal
      open
      title={user ? `Editar ${user.name}` : 'Nuevo usuario'}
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
      <Form<UserForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => void onFinish(values)}
        initialValues={
          user
            ? { ...user, branchId: user.branchId ?? ALL_BRANCHES }
            : { role: 'clerk', branchId: branches[0]?.id ?? ALL_BRANCHES, isActive: true }
        }
      >
        <Form.Item label="Nombre" name="name" rules={[{ required: true, message: 'Obligatorio' }]}>
          <Input autoComplete="off" />
        </Form.Item>
        <Form.Item
          label="Mail"
          name="email"
          rules={[{ required: true, type: 'email', message: 'Mail inválido' }]}
        >
          <Input autoComplete="off" disabled={!!user} />
        </Form.Item>
        <Form.Item
          label={user ? 'Nueva contraseña (opcional)' : 'Contraseña'}
          name="password"
          rules={[
            { required: !user, message: 'Obligatoria' },
            { min: 12, message: 'Mínimo 12 caracteres' },
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item label="Rol" name="role">
          <Select
            disabled={isSelf}
            options={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
          />
        </Form.Item>
        {role !== 'owner' && (
          <Form.Item label="Sucursal" name="branchId">
            <Select
              disabled={isSelf}
              options={[
                { value: ALL_BRANCHES, label: 'Todas' },
                ...branches.map((b) => ({ value: b.id, label: b.name })),
              ]}
            />
          </Form.Item>
        )}
        {user && (
          <Form.Item label="Activo" name="isActive" valuePropName="checked">
            <Switch disabled={isSelf} />
          </Form.Item>
        )}
      </Form>
    </Modal>
  );
}
