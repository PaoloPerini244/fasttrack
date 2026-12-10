import { Card, Flex, Typography } from 'antd';
import type { ReactNode } from 'react';
import { AppShell } from './app-shell.js';

interface AuthCardProps {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}

/** Pantallas de cuenta (entrar, crear cuenta): la tarjeta del formulario, centrada. */
export function AuthCard({ title, children, footer }: AuthCardProps) {
  return (
    <AppShell maxWidth={960}>
      <Flex
        vertical
        gap="middle"
        align="center"
        justify="center"
        style={{ minHeight: 'calc(100vh - 144px)' }}
      >
        <Card title={title} style={{ width: '100%', maxWidth: 420 }}>
          {children}
        </Card>
        {footer && <Typography.Text type="secondary">{footer}</Typography.Text>}
      </Flex>
    </AppShell>
  );
}
