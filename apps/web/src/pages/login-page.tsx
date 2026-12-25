import { RobotOutlined, UserAddOutlined } from '@ant-design/icons';
import type { LoginInput } from '@fasttrack/shared';
import { Alert, Button, Form, Input, Typography } from 'antd';
import { Link, Navigate, useNavigate } from 'react-router';
import { DEMO_MODE, useDemoLogin, useLogin, useMe } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { AuthCard } from '../components/auth-card.js';
import { WakingNotice } from '../components/waking-notice.js';
import { ProgressButton } from '../craft/index.js';

/**
 * Pantalla principal del login: la demo, el bot y crear cuenta. El formulario de mail y
 * contraseña queda aparte, en `/entrar/cuenta` (fuera de la demo, se va directo ahí).
 */
export function LoginPage() {
  const me = useMe();
  const demo = useDemoLogin();
  const navigate = useNavigate();
  if (me.data) return <Navigate to="/" replace />;
  if (!DEMO_MODE) return <Navigate to="/entrar/cuenta" replace />;

  const enterDemo = () => {
    demo.mutate(undefined, { onSuccess: () => void navigate('/', { replace: true }) });
  };

  return (
    <AuthCard title="Entrar al panel" footer={<Link to="/entrar/cuenta">Ya tengo cuenta</Link>}>
      {demo.isPending && <WakingNotice failed={demo.failureCount > 0} />}
      {demo.isError && (
        <Alert
          type="error"
          showIcon
          title={errorMessage(demo.error)}
          style={{ marginBottom: 16 }}
        />
      )}
      <ProgressButton type="primary" size="large" block busy={demo.isPending} onClick={enterDemo}>
        Ver la demo (solo lectura)
      </ProgressButton>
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
    </AuthCard>
  );
}

/** Entrar con mail y contraseña (cuentas reales y los E2E). */
export function AccountLoginPage() {
  const me = useMe();
  const login = useLogin();
  const navigate = useNavigate();
  if (me.data) return <Navigate to="/" replace />;

  const onFinish = (values: LoginInput) => {
    login.mutate(values, { onSuccess: () => void navigate('/', { replace: true }) });
  };

  return (
    <AuthCard
      title="Entrar con tu cuenta"
      footer={DEMO_MODE ? <Link to="/entrar">Volver</Link> : undefined}
    >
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
        <ProgressButton type="primary" htmlType="submit" block busy={login.isPending}>
          Entrar
        </ProgressButton>
      </Form>
    </AuthCard>
  );
}
