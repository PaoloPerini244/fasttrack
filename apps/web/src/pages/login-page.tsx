import type { LoginInput } from '@fasttrack/shared';
import { Alert, Button, Form, Input } from 'antd';
import { Navigate, useNavigate } from 'react-router';
import { useLogin, useMe } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { AuthCard } from '../components/auth-card.js';

export function LoginPage() {
  const me = useMe();
  const login = useLogin();
  const navigate = useNavigate();
  if (me.data) return <Navigate to="/" replace />;

  const onFinish = (values: LoginInput) => {
    login.mutate(values, { onSuccess: () => void navigate('/', { replace: true }) });
  };

  return (
    <AuthCard title="Entrar al panel">
      <Form<LoginInput> layout="vertical" requiredMark={false} onFinish={onFinish}>
        {login.isError && (
          <Alert
            type="error"
            showIcon
            title={errorMessage(login.error)}
            style={{ marginBottom: 16 }}
          />
        )}
        <Form.Item
          label="Mail"
          name="email"
          rules={[{ required: true, type: 'email', message: 'Ingresá tu mail' }]}
        >
          <Input autoComplete="username" inputMode="email" autoFocus />
        </Form.Item>
        <Form.Item
          label="Contraseña"
          name="password"
          rules={[{ required: true, message: 'Ingresá tu contraseña' }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={login.isPending}>
          Entrar
        </Button>
      </Form>
    </AuthCard>
  );
}
