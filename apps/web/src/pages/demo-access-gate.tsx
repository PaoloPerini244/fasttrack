import {
  GithubOutlined,
  InstagramOutlined,
  KeyOutlined,
  LinkedinOutlined,
  MailOutlined,
  RobotOutlined,
} from '@ant-design/icons';
import { Alert, Card, Col, Flex, Form, Image, Input, Row, Skeleton, Typography } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { ApiError } from '../api/client.js';
import {
  checkDemoCode,
  getDemoCode,
  isDemoCodeError,
  onDemoCodeRejected,
  setDemoCode,
} from '../api/demo-access.js';
import { AppShell } from '../components/app-shell.js';
import { ProgressButton } from '../craft/index.js';

// Demo con permiso: el bot, el catálogo y la vista del negocio se usan con un código que da el
// autor. Sin código (o con uno vencido), la tarjeta «Pedime acceso» con sus contactos.

export const CONTACTS = [
  {
    label: 'Mail',
    href: 'mailto:paoloperini244@gmail.com?subject=Acceso%20a%20la%20demo%20de%20Fasttrack',
    text: 'paoloperini244@gmail.com',
    icon: <MailOutlined />,
  },
  {
    label: 'Instagram',
    href: 'https://www.instagram.com/pao_perini22/',
    text: '@pao_perini22',
    icon: <InstagramOutlined />,
  },
  {
    label: 'LinkedIn',
    href: 'https://www.linkedin.com/in/paolo-perini-41b251443/',
    text: 'Paolo Perini',
    icon: <LinkedinOutlined />,
  },
  {
    label: 'GitHub',
    href: 'https://github.com/PaoloPerini244',
    text: 'PaoloPerini244',
    icon: <GithubOutlined />,
  },
];

type State = { status: 'checking' } | { status: 'open' } | { status: 'locked'; notice?: string };

export function DemoAccessGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>(() =>
    getDemoCode() ? { status: 'checking' } : { status: 'locked' },
  );

  useEffect(() => {
    const code = getDemoCode();
    if (code) {
      checkDemoCode(code)
        .then(() => {
          setState({ status: 'open' });
        })
        .catch((error: unknown) => {
          // Solo un código rechazado vuelve a la tarjeta. Si no se pudo comprobar (API dormida,
          // tope de pedidos), se entra igual: el chat avisa si después la API lo rechaza.
          if (!isDemoCodeError(error)) {
            setState({ status: 'open' });
            return;
          }
          setDemoCode(null);
          setState({ status: 'locked', notice: error.message });
        });
    }
    return onDemoCodeRejected((notice) => {
      setState({ status: 'locked', notice });
    });
  }, []);

  if (state.status === 'open') return children;
  return (
    <AppShell maxWidth={1080}>
      {state.status === 'checking' ? (
        // Esqueleto con la forma de la vista doble mientras se comprueba el código guardado.
        <Flex vertical gap="middle" role="status" aria-label="Comprobando tu código…">
          <Skeleton active title={{ width: 220 }} paragraph={{ rows: 1, width: '70%' }} />
          <Row gutter={24}>
            {[0, 1].map((i) => (
              <Col key={i} xs={24} lg={12}>
                <Card>
                  <Skeleton active paragraph={{ rows: 8 }} />
                </Card>
              </Col>
            ))}
          </Row>
        </Flex>
      ) : (
        <AccessCard
          notice={state.notice}
          onOpen={() => {
            setState({ status: 'open' });
          }}
        />
      )}
    </AppShell>
  );
}

function AccessCard({ notice, onOpen }: { notice?: string | undefined; onOpen: () => void }) {
  const [form] = Form.useForm<{ code: string }>();
  const [sending, setSending] = useState(false);

  const submit = async ({ code }: { code: string }) => {
    setSending(true);
    try {
      await checkDemoCode(code);
      setDemoCode(code.trim());
      onOpen();
    } catch (error) {
      form.setFields([
        {
          name: 'code',
          errors: [error instanceof ApiError ? error.message : 'No pude comprobar el código.'],
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  return (
    <Flex vertical gap="middle">
      <div>
        <Typography.Title level={2} style={{ marginBottom: 4 }}>
          <RobotOutlined /> Probá el bot
        </Typography.Title>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
          El bot de pedidos con Gemini y, al lado, el sistema del negocio en tiempo real.
        </Typography.Paragraph>
      </div>
      {notice && <Alert type="warning" showIcon title={notice} />}
      <Card>
        <Row gutter={[32, 24]} align="middle">
          <Col xs={24} md={11}>
            <Typography.Title level={3} style={{ marginTop: 0 }}>
              Pedime acceso
            </Typography.Title>
            <Typography.Paragraph>
              La demo se usa con invitación. Escribime por cualquiera de estos medios y te paso un
              código para probarla.
            </Typography.Paragraph>
            <Flex vertical gap={8} style={{ marginBottom: 24 }}>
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
            <Form
              form={form}
              layout="vertical"
              requiredMark={false}
              onFinish={(values) => void submit(values)}
            >
              <Form.Item
                label="Código de invitación"
                name="code"
                rules={[{ required: true, whitespace: true, message: 'Escribí el código' }]}
              >
                <Input
                  prefix={<KeyOutlined />}
                  placeholder="FT-XXXX-XXXX-XXXX"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={64}
                />
              </Form.Item>
              <ProgressButton type="primary" htmlType="submit" busy={sending} block>
                Entrar a la demo
              </ProgressButton>
            </Form>
          </Col>
          <Col xs={24} md={13}>
            <Image
              src="/media/demo.gif"
              alt="Vista doble: el cliente pide desde el catálogo y la reserva aparece en el sistema del negocio; después, un recorrido por el panel"
              preview={false}
              style={{ borderRadius: 8, width: '100%' }}
            />
          </Col>
        </Row>
      </Card>
    </Flex>
  );
}
