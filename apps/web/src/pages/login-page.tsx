import { RobotOutlined, UserAddOutlined } from '@ant-design/icons';
import type { LoginInput } from '@fasttrack/shared';
import { Alert, Button, Divider, Form, Input, Typography } from 'antd';
import { Navigate, useNavigate } from 'react-router';
import { DEMO_MODE, useDemoLogin, useLogin, useMe } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { AuthCard } from '../components/auth-card.js';

export function LoginPage() {
  const me = useMe();
  const login = useLogin();
  const demo = useDemoLogin();
  const navigate = useNavigate();
  if (me.data) return <Navigate to="/" replace />;

  const onFinish = (values: LoginInput) => {
    login.mutate(values, { onSuccess: () => void navigate('/', { replace: true }) });
  };

  const enterDemo = () => {
    demo.mutate(undefined, { onSuccess: () => void navigate('/', { replace: true }) });
  };

  return (
    <AuthCard title="Entrar al panel">
      {DEMO_MODE && (
        <>
          {demo.isError && (
            <Alert
              type="error"
              showIcon
              title={errorMessage(demo.error)}
              style={{ marginBottom: 16 }}
            />
          )}
          <Button type="primary" size="large" block loading={demo.isPending} onClick={enterDemo}>
            Ver la demo (solo lectura)
          </Button>
          <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
            Mirá el catálogo, el stock y los pedidos que llegan por el chat. Los datos se reinician
            todos los días.
          </Typography.Paragraph>
          <Button
            size="large"
            block
            icon={<RobotOutlined />}
            style={{ marginTop: 12 }}
            onClick={() => void navigate('/probar')}
          >
            Probá el bot (con invitación)
          </Button>
          <Button
            size="large"
            block
            icon={<UserAddOutlined />}
            style={{ marginTop: 12 }}
            onClick={() => void navigate('/crear-cuenta')}
          >
            Crear cuenta (con invitación)
          </Button>
          <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
            Para hablar con el bot o crear una cuenta, pedime un código de acceso.
          </Typography.Paragraph>
          <Divider plain>o con tu cuenta</Divider>
        </>
      )}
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
          <Input autoComplete="username" inputMode="email" autoFocus={!DEMO_MODE} />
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
