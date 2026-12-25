import { demoMailRequestSchema } from '@fasttrack/shared';
import { Alert, App, Button, Card, Flex, Input, Layout, Result, Typography } from 'antd';
import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { errorMessage } from '../api/client.js';
import { useSendDemoMail, useUnsubscribeDemoMail } from '../api/replenishment.js';
import { confirmHold, ProgressButton } from '../craft/index.js';

// Demo (Hito R4b): el visitante anota su mail y recibe el pedido acumulado. El token de baja vive en
// el navegador porque el visitante de solo lectura es una cuenta compartida.
const STORAGE_KEY = 'fasttrack-demo-mail';

interface Saved {
  email: string;
  token: string;
}

function readSaved(): Saved | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Saved) : null;
  } catch {
    return null;
  }
}

function writeSaved(value: Saved | null) {
  try {
    if (value) localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Sin almacenamiento (modo privado): la baja queda por el enlace del mail.
  }
}

export function DemoMailCard() {
  const send = useSendDemoMail();
  const unsubscribe = useUnsubscribeDemoMail();
  const { message, modal } = App.useApp();
  const [saved, setSaved] = useState<Saved | null>(readSaved);
  const [email, setEmail] = useState(saved?.email ?? '');
  const valid = demoMailRequestSchema.safeParse({ email: email.trim() }).success;

  const submit = () => {
    send.mutate(email.trim(), {
      onSuccess: (result) => {
        const next = { email: result.email, token: result.token };
        writeSaved(next);
        setSaved(next);
        void message.success(
          result.mails > 0
            ? `Listo: te mandamos ${String(result.mails)} mail(s) con el pedido. Revisá también spam.`
            : 'Anotado. Ahora no hay nada para pedir: te llega cuando algo quede bajo el mínimo.',
        );
      },
      onError: (e) => void message.error(errorMessage(e)),
    });
  };

  const remove = () => {
    if (!saved) return;
    unsubscribe.mutate(saved.token, {
      onSuccess: () => {
        writeSaved(null);
        setSaved(null);
        setEmail('');
        void message.success('Listo: no te llegan más mails de la demo.');
      },
      onError: (e) => void message.error(errorMessage(e)),
    });
  };

  return (
    <Card size="small" title="Probalo con tu mail">
      <Flex vertical gap={12}>
        <Typography.Text type="secondary">
          Poné tu mail y te llega ya el pedido que hoy saldría a los proveedores, completo y armado
          igual. Mientras estés anotado, los pedidos automáticos de la demo también te llegan a vos.
          La demo se reinicia todos los días y con ella la lista de mails.
        </Typography.Text>
        <Flex gap={8} wrap>
          <Input
            type="email"
            aria-label="Tu mail"
            placeholder="tu@mail.com"
            autoComplete="email"
            value={email}
            maxLength={200}
            style={{ flex: '1 1 220px' }}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
            onPressEnter={() => {
              if (valid) submit();
            }}
          />
          <ProgressButton
            type="primary"
            disabled={!valid && !send.isPending}
            busy={send.isPending}
            onClick={submit}
          >
            Mandarme el pedido ahora
          </ProgressButton>
        </Flex>
        {saved && (
          <Alert
            type="info"
            showIcon
            title={`Anotado: ${saved.email}`}
            action={
              <ProgressButton
                size="small"
                danger
                busy={unsubscribe.isPending}
                onClick={() => {
                  confirmHold(modal, {
                    title: '¿Eliminar tu mail de la demo?',
                    content: `Dejan de llegarle los pedidos de la demo a ${saved.email}.`,
                    okText: 'Eliminar mi mail',
                    onConfirm: remove,
                  });
                }}
              >
                Eliminar mi mail
              </ProgressButton>
            }
          />
        )}
      </Flex>
    </Card>
  );
}

/** `/baja?token=…`: el enlace «Dejar de recibir» de los mails de la demo. */
// Página suelta (fuera del shell): el fondo del Layout sigue el tema claro u oscuro.
const PAGE = { minHeight: '100vh', justifyContent: 'center' } as const;

export function UnsubscribePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const unsubscribe = useUnsubscribeDemoMail();
  const token = params.get('token') ?? '';

  if (unsubscribe.isSuccess) {
    writeSaved(null);
    return (
      <Layout style={PAGE}>
        <Result
          className="craft-msg-in"
          status="success"
          title="Listo"
          subTitle="No te llegan más mails de la demo de Fasttrack."
          extra={
            <Button type="primary" onClick={() => void navigate('/entrar')}>
              Ir a Fasttrack
            </Button>
          }
        />
      </Layout>
    );
  }
  return (
    <Layout style={PAGE}>
      <Result
        status="info"
        title="Dejar de recibir mails de la demo"
        subTitle="Dejás de recibir los pedidos de reposición de la demo de Fasttrack."
        extra={
          <Flex vertical gap={12} align="center">
            {unsubscribe.isError && (
              <Alert type="error" showIcon title={errorMessage(unsubscribe.error)} />
            )}
            <ProgressButton
              type="primary"
              danger
              disabled={token.length < 10}
              busy={unsubscribe.isPending}
              onClick={() => {
                unsubscribe.mutate(token);
              }}
            >
              Dejar de recibir
            </ProgressButton>
          </Flex>
        }
      />
    </Layout>
  );
}
