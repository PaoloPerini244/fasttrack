import { AppstoreOutlined, RobotOutlined, SendOutlined } from '@ant-design/icons';
import type { DemoChatReply } from '@fasttrack/shared';
import { DEMO_CHAT_MAX_CHARS } from '@fasttrack/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Grid,
  Input,
  Row,
  Space,
  Tabs,
  Typography,
  theme,
} from 'antd';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { errorMessage } from '../api/client.js';
import { DEMO_BUSINESS_VIEW_KEY, useDemoChat } from '../api/demo-chat.js';
import { AppShell } from '../components/app-shell.js';
import { ProgressButton, useRubberBand } from '../craft/index.js';
import { DemoAccessGate } from './demo-access-gate.js';
import { ChatCatalog } from './chat-catalog.js';
import { DemoBusinessPanel } from './demo-business-panel.js';

interface ChatMessage {
  from: 'user' | 'bot';
  body: string;
  buttons?: DemoChatReply['buttons'];
}

const SUGGESTIONS = [
  '¿Qué yerbas tienen?',
  'Quiero 2 Coca-Cola de 2,25 para Palermo',
  '¿Cuánto sale el envío y hasta qué hora atienden?',
];
const VISUALLY_HIDDEN = {
  position: 'absolute',
  width: 1,
  height: 1,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
} as const;
const SESSION_KEY = 'fasttrack-chat-session';

/** Una sesión por pestaña: el bot la usa como cliente (historial, carrito y pedidos). */
function sessionId(): string {
  try {
    const saved = sessionStorage.getItem(SESSION_KEY);
    if (saved) return saved;
    const id = crypto.randomUUID();
    sessionStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** El bot marca la negrita con asteriscos: `*negrita*`. */
function formatted(body: string): ReactNode {
  return body
    .split(/\*([^*\n]+)\*/)
    .map((part, i) =>
      i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>,
    );
}

/**
 * «Probá el bot», vista doble: a la izquierda el chat del cliente (con el catálogo) y a la derecha
 * el sistema del negocio con lo que pasa en el chat. En el celular, dos pestañas.
 */
/** `/probar`: la vista doble, solo con un código de invitación vigente. */
export function ChatPage() {
  return (
    <DemoAccessGate>
      <DemoChatPage />
    </DemoAccessGate>
  );
}

function DemoChatPage() {
  const { token } = theme.useToken();
  const [session] = useState(sessionId);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      from: 'bot',
      body: '¡Hola! Soy el bot del almacén de la demo. Decime qué necesitás y te armo el pedido.',
    },
  ]);
  const [text, setText] = useState('');
  const [remaining, setRemaining] = useState<number>();
  const [catalogOpen, setCatalogOpen] = useState(false);
  const chat = useDemoChat();
  const queryClient = useQueryClient();
  const wide = Grid.useBreakpoint().lg === true;
  const [tab, setTab] = useState('cliente');
  const logRef = useRef<HTMLDivElement>(null);
  const logInnerRef = useRef<HTMLDivElement>(null);
  // Cada pedido confirmado vuelve a latir el aviso (pulse to confirm).
  const [orderedAt, setOrderedAt] = useState(0);
  useRubberBand(logRef, logInnerRef);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [messages, chat.isPending]);

  const send = (input: { text: string } | { choice: string; title: string }) => {
    if (chat.isPending) return;
    const shown = 'text' in input ? input.text.trim() : input.title;
    if (!shown) return;
    const before = messages;
    setMessages((m) => [
      // Los botones de un resumen se usan una vez.
      ...m.map(({ buttons: _b, ...rest }) => rest),
      { from: 'user', body: shown },
    ]);
    setText('');
    chat.mutate(
      'text' in input
        ? { sessionId: session, text: shown }
        : { sessionId: session, choice: input.choice },
      {
        onSuccess: ({ reply, remaining: left }) => {
          setRemaining(left);
          if ('choice' in input && input.choice.startsWith('confirmar:')) setOrderedAt(Date.now());
          setMessages((m) => [...m, { from: 'bot', body: reply.body, buttons: reply.buttons }]);
          // El panel del negocio se pone al día apenas contesta el bot (además del polling).
          void queryClient.invalidateQueries({ queryKey: DEMO_BUSINESS_VIEW_KEY });
        },
        // No salió: vuelven los botones y el texto, para reintentar.
        onError: () => {
          setMessages(before);
          if ('text' in input) setText((t) => t || shown);
        },
      },
    );
  };

  const bubble = (m: ChatMessage, i: number) => {
    const mine = m.from === 'user';
    return (
      <Flex
        key={i}
        vertical
        align={mine ? 'flex-end' : 'flex-start'}
        gap={8}
        className="craft-msg-in"
      >
        <div
          style={{
            maxWidth: '85%',
            padding: '8px 12px',
            borderRadius: token.borderRadiusLG,
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            background: mine ? token.colorPrimary : token.colorFillSecondary,
            color: mine ? token.colorWhite : token.colorText,
          }}
        >
          <span style={VISUALLY_HIDDEN}>{mine ? 'Vos: ' : 'Bot: '}</span>
          {formatted(m.body)}
        </div>
        {m.buttons && (
          <Space wrap>
            {m.buttons.map((b) => (
              <Button
                key={b.id}
                type={/^(confirmar|dia):/.test(b.id) ? 'primary' : 'default'}
                onClick={() => {
                  send({ choice: b.id, title: b.title });
                }}
              >
                {b.title}
              </Button>
            ))}
          </Space>
        )}
      </Flex>
    );
  };

  const done = remaining === 0;

  const chatSide = (
    <Flex vertical gap="middle">
      <Card styles={{ body: { padding: 0 } }}>
        <div
          ref={logRef}
          role="log"
          aria-live="polite"
          aria-label="Conversación con el bot"
          tabIndex={0}
          style={{ height: 'min(55vh, 520px)', overflowY: 'auto', padding: 16 }}
        >
          <Flex vertical gap="middle" ref={logInnerRef} className="craft-rubber">
            {messages.map(bubble)}
            {chat.isPending && (
              <Typography.Text type="secondary" aria-live="polite" className="craft-msg-in">
                El bot está escribiendo…
              </Typography.Text>
            )}
          </Flex>
        </div>
        <Flex
          vertical
          gap="small"
          style={{ padding: 16, borderTop: `1px solid ${token.colorBorderSecondary}` }}
        >
          {chat.isError && <Alert type="error" showIcon title={errorMessage(chat.error)} />}
          {messages.length === 1 && (
            <Space wrap>
              {SUGGESTIONS.map((s) => (
                <Button
                  key={s}
                  size="small"
                  onClick={() => {
                    send({ text: s });
                  }}
                >
                  {s}
                </Button>
              ))}
            </Space>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send({ text });
            }}
          >
            <Space.Compact block>
              <Input
                aria-label="Tu mensaje"
                placeholder={done ? 'Llegaste al máximo de mensajes' : 'Escribí tu pedido…'}
                value={text}
                maxLength={DEMO_CHAT_MAX_CHARS}
                disabled={done}
                onChange={(e) => {
                  setText(e.target.value);
                }}
              />
              <ProgressButton
                type="primary"
                htmlType="submit"
                icon={<SendOutlined />}
                busy={chat.isPending}
                disabled={done || (!chat.isPending && !text.trim())}
              >
                Enviar
              </ProgressButton>
            </Space.Compact>
          </form>
          <Flex justify="space-between" align="center" gap="small" wrap>
            <Button
              icon={<AppstoreOutlined />}
              onClick={() => {
                setCatalogOpen(true);
              }}
            >
              Ver catálogo
            </Button>
            {remaining !== undefined && (
              <Typography.Text type="secondary">Te quedan {remaining} mensajes.</Typography.Text>
            )}
          </Flex>
        </Flex>
      </Card>
      <ChatCatalog
        open={catalogOpen}
        disabled={done || chat.isPending}
        onClose={() => {
          setCatalogOpen(false);
        }}
        onOrder={(t) => {
          setCatalogOpen(false);
          send({ text: t });
        }}
      />
      {orderedAt > 0 && (
        <Alert
          key={orderedAt}
          className="craft-pulse-soft"
          type="success"
          showIcon
          title="Tu pedido ya está en el sistema del negocio"
          description={
            wide ? (
              'Miralo a la derecha, en «Sistema del negocio».'
            ) : (
              <>
                Miralo en la pestaña{' '}
                <Button
                  type="link"
                  style={{ padding: 0, height: 'auto' }}
                  onClick={() => {
                    setTab('negocio');
                  }}
                >
                  Negocio
                </Button>
                .
              </>
            )
          }
        />
      )}
    </Flex>
  );
  const businessSide = <DemoBusinessPanel sessionId={session} />;

  return (
    <AppShell maxWidth={1280}>
      <Flex vertical gap="middle">
        <div>
          <Typography.Title level={2} style={{ marginBottom: 4 }}>
            <RobotOutlined /> Probá el bot
          </Typography.Title>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            El bot de pedidos, con Gemini: busca en el catálogo y el stock reales, arma el carrito y
            reserva. Al lado, el sistema del negocio muestra lo mismo en tiempo real. Los datos de
            la demo se reinician todos los días y el pago no es real.
          </Typography.Paragraph>
        </div>
        {wide ? (
          <Row gutter={24} align="top">
            <Col span={12}>{chatSide}</Col>
            <Col span={12}>{businessSide}</Col>
          </Row>
        ) : (
          <Tabs
            activeKey={tab}
            onChange={setTab}
            items={[
              { key: 'cliente', label: 'Cliente', children: chatSide },
              { key: 'negocio', label: 'Negocio', children: businessSide },
            ]}
          />
        )}
        <Typography.Text type="secondary">
          ¿Querés ver el panel completo? <Link to="/entrar">Entrá al panel de la demo</Link> (solo
          lectura).
        </Typography.Text>
      </Flex>
    </AppShell>
  );
}
