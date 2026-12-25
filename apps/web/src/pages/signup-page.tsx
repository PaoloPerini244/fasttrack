import type { SignupInput } from '@fasttrack/shared';
import { Alert, Flex, Form, Input, Typography } from 'antd';
import { Link, Navigate, useNavigate } from 'react-router';
import { useMe, useSignup } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { AuthCard } from '../components/auth-card.js';
import { ProgressButton } from '../craft/index.js';
import { CONTACTS } from './demo-access-gate.js';

// Crear cuenta en la demo: con un código para cuentas que da el autor (`pnpm demo:invite
// --signup`). La cuenta entra al negocio de la demo con el rol del código (uno por rol) y se
// borra con el reinicio diario.
export function SignupPage() {
  const me = useMe();
  const signup = useSignup();
  const navigate = useNavigate();
  if (me.data) return <Navigate to="/" replace />;

  const onFinish = (values: SignupInput) => {
    signup.mutate(values, { onSuccess: () => void navigate('/', { replace: true }) });
  };

  return (
    <AuthCard title="Crear cuenta" footer={<Link to="/entrar/cuenta">Ya tengo cuenta</Link>}>
      <Typography.Paragraph>
        Crear una cuenta es con invitación. Escribime por cualquiera de estos medios y te paso un
        código de acceso.
      </Typography.Paragraph>
      <Flex vertical gap={8} style={{ marginBottom: 16 }}>
        {CONTACTS.map((c) => (
          <Typography.Link
            key={c.label}
            href={c.href}
            target={c.href.startsWith('mailto:') ? undefined : '_blank'}
            rel="noopener noreferrer"
          >
            {c.icon} {c.label}: {c.text}
          </Typography.Link>
        ))}
      </Flex>
      <Typography.Paragraph type="secondary">
        La cuenta entra al negocio de la demo con permiso para editar. Los datos se reinician todos
        los días.
      </Typography.Paragraph>
      <Form<SignupInput> layout="vertical" requiredMark={false} onFinish={onFinish}>
        {signup.isError && (
          <Alert
            type="error"
            showIcon
            title={errorMessage(signup.error)}
            style={{ marginBottom: 16 }}
          />
        )}
        <Form.Item
          label="Código de acceso"
          name="code"
          rules={[{ required: true, whitespace: true, message: 'Escribí el código' }]}
        >
          <Input autoComplete="off" autoFocus />
        </Form.Item>
        <Form.Item
          label="Nombre"
          name="name"
          rules={[{ required: true, whitespace: true, message: 'Ingresá tu nombre' }]}
        >
          <Input autoComplete="name" maxLength={120} />
        </Form.Item>
        <Form.Item
          label="Mail"
          name="email"
          rules={[{ required: true, type: 'email', message: 'Ingresá tu mail' }]}
        >
          <Input autoComplete="username" inputMode="email" />
        </Form.Item>
        <Form.Item
          label="Contraseña"
          name="password"
          rules={[
            { required: true, message: 'Ingresá una contraseña' },
            { min: 12, message: 'Mínimo 12 caracteres' },
            { max: 128, message: 'Máximo 128 caracteres' },
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <ProgressButton type="primary" htmlType="submit" block busy={signup.isPending}>
          Crear cuenta
        </ProgressButton>
      </Form>
    </AuthCard>
  );
}
