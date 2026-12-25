import {
  CarryOutOutlined,
  SyncOutlined,
  ShoppingOutlined,
  AppstoreOutlined,
  HomeOutlined,
  InboxOutlined,
  LineChartOutlined,
  LogoutOutlined,
  MenuOutlined,
  MoonOutlined,
  ShopOutlined,
  SunOutlined,
  TeamOutlined,
  ApiOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { ROLE_LABELS, type Permission } from '@fasttrack/shared';
import {
  App,
  Avatar,
  Badge,
  Button,
  Drawer,
  Dropdown,
  Flex,
  Grid,
  Layout,
  Menu,
  Tooltip,
  Typography,
  theme,
  type MenuProps,
} from 'antd';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { useLogout, useMe } from '../api/auth.js';
import { errorMessage } from '../api/client.js';
import { Reveal, SwapIcon, useGlidePill } from '../craft/index.js';
import { useReservationsSummary } from '../api/reservations.js';
import { isNewReservation, openCount } from '../pages/reservations-view.js';
import { useThemeMode } from '../theme-mode.js';

type MenuItems = NonNullable<MenuProps['items']>;

/**
 * Reservas abiertas para la insignia del menú (consulta cada 5 s con la pestaña visible) y aviso
 * cuando el bot confirma una nueva. Devuelve cuántas hay abiertas.
 */
function useReservationAlerts(enabled: boolean): number {
  const summary = useReservationsSummary(enabled).data;
  const { notification } = App.useApp();
  const navigate = useNavigate();
  const last = useRef<Date | null | undefined>(undefined);
  const current = summary?.lastConfirmedAt;
  useEffect(() => {
    if (current === undefined) return;
    if (isNewReservation(last.current, current)) {
      notification.info({
        title: 'Nueva reserva',
        description: 'El bot confirmó una reserva. Está en Reservados.',
        placement: 'bottomRight',
        onClick: () => {
          void navigate('/reservados');
        },
      });
    }
    last.current = current;
  }, [current, notification, navigate]);
  return openCount(summary);
}

/** Secciones del panel y el permiso que pide cada una (sin permiso, para todos). */
export const NAV: { key: string; label: string; icon: ReactNode; permission?: Permission }[] = [
  { key: '/', label: 'Inicio', icon: <HomeOutlined /> },
  { key: '/catalogo', label: 'Catálogo', icon: <AppstoreOutlined />, permission: 'catalog.read' },
  { key: '/stock', label: 'Stock', icon: <InboxOutlined />, permission: 'stock.read' },
  { key: '/reposicion', label: 'Reposición', icon: <SyncOutlined />, permission: 'stock.read' },
  { key: '/reportes', label: 'Reportes', icon: <LineChartOutlined />, permission: 'stock.read' },
  { key: '/pedidos', label: 'Pedidos', icon: <ShoppingOutlined />, permission: 'orders.read' },
  {
    key: '/reservados',
    label: 'Reservados',
    icon: <CarryOutOutlined />,
    permission: 'orders.read',
  },
  { key: '/sucursales', label: 'Sucursales', icon: <ShopOutlined />, permission: 'branches.read' },
  { key: '/usuarios', label: 'Usuarios', icon: <TeamOutlined />, permission: 'users.manage' },
  {
    key: '/integraciones',
    label: 'Integraciones',
    icon: <ApiOutlined />,
    permission: 'integrations.manage',
  },
];

/**
 * Marco común con la estética de Doctainer: header claro de 48 px con el logo y el menú de
 * usuario, menú lateral de 232 px en escritorio y un cajón en el celular. Sin sesión, solo header.
 */
export function AppShell({
  children,
  maxWidth = 1200,
}: {
  children: ReactNode;
  maxWidth?: number;
}) {
  const { token } = theme.useToken();
  const isMobile = Grid.useBreakpoint().md === false;
  const [drawerOpen, setDrawerOpen] = useState(false);
  const me = useMe().data;
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const reservations = useReservationAlerts(me?.permissions.includes('orders.read') ?? false);
  const { mode } = useThemeMode();
  const railRef = useRef<HTMLDivElement>(null);

  const items: MenuItems = (me ? NAV : [])
    .filter((n) => !n.permission || me?.permissions.includes(n.permission))
    .map(({ key, label, icon }) => ({
      key,
      icon,
      label:
        key === '/reservados' && reservations > 0 ? (
          <Flex justify="space-between" align="center" gap="small">
            {label}
            <Badge count={reservations} size="small" title="Reservas abiertas" />
          </Flex>
        ) : (
          label
        ),
    }));
  const selectedKey = NAV.find((n) => n.key !== '/' && pathname.startsWith(n.key))?.key ?? '/';
  const pill = useGlidePill(railRef, [selectedKey, mode, isMobile, items.length, reservations]);
  const menu = items.length > 0 && (
    <Menu
      mode="inline"
      aria-label="Secciones"
      selectedKeys={[selectedKey]}
      items={items}
      onClick={({ key }) => {
        setDrawerOpen(false);
        void navigate(key);
      }}
      style={{ paddingBlock: 8 }}
    />
  );

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Layout.Header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        {menu && isMobile && (
          <Button
            type="text"
            icon={<MenuOutlined />}
            aria-label="Abrir el menú"
            onClick={() => {
              setDrawerOpen(true);
            }}
          />
        )}
        <Link
          to="/"
          style={{
            color: token.colorPrimary,
            fontWeight: 700,
            fontSize: 17,
            textDecoration: 'none',
            flexShrink: 0,
          }}
        >
          Fasttrack
        </Link>
        <Flex align="center" style={{ flex: 1, minWidth: 0 }}>
          {me && !isMobile && (
            <Typography.Text strong ellipsis style={{ marginInlineStart: 4 }}>
              <span style={{ color: token.colorTextTertiary, marginInlineEnd: 8 }}>/</span>
              {me.tenant.name}
            </Typography.Text>
          )}
        </Flex>
        <ThemeSwitch />
        <UserMenu compact={isMobile} />
      </Layout.Header>
      <Layout hasSider={!!menu && !isMobile}>
        {menu && !isMobile && (
          <Layout.Sider
            theme="light"
            width={232}
            style={{
              position: 'sticky',
              top: 48,
              height: 'calc(100vh - 48px)',
              overflowY: 'auto',
              borderRight: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <nav
              ref={railRef}
              aria-label="Menú principal"
              className="craft-rail"
              style={{ ['--craft-pill-bg' as string]: token.colorFillSecondary }}
            >
              {pill && (
                <span className="craft-pill" style={{ top: pill.top, height: pill.height }} />
              )}
              {menu}
            </nav>
          </Layout.Sider>
        )}
        <Layout.Content style={{ padding: isMobile ? 16 : 24, minWidth: 0 }}>
          <div style={{ maxWidth, margin: '0 auto' }}>
            {/* Cada pantalla entra destapándose (reveal con máscara). */}
            <Reveal key={pathname}>{children}</Reveal>
          </div>
        </Layout.Content>
      </Layout>
      {menu && isMobile && (
        <Drawer
          placement="left"
          size={280}
          title="Menú"
          open={drawerOpen}
          onClose={() => {
            setDrawerOpen(false);
          }}
          styles={{ body: { padding: 0, background: token.colorBgLayout } }}
        >
          <nav aria-label="Menú principal">{menu}</nav>
        </Drawer>
      )}
    </Layout>
  );
}

/** Sol y luna: un botón que alterna el modo, con crossfade del ícono. */
function ThemeSwitch() {
  const { mode, setMode } = useThemeMode();
  const dark = mode === 'dark';
  const label = dark ? 'Cambiar a modo día' : 'Cambiar a modo noche';
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        shape="circle"
        aria-label={label}
        icon={<SwapIcon swapKey={mode}>{dark ? <SunOutlined /> : <MoonOutlined />}</SwapIcon>}
        onClick={() => {
          setMode(dark ? 'light' : 'dark');
        }}
        style={{ flexShrink: 0, marginInlineStart: 'auto' }}
      />
    </Tooltip>
  );
}

/** Menú de usuario del header: nombre, rol y salir. */
function UserMenu({ compact }: { compact: boolean }) {
  const me = useMe().data;
  const logout = useLogout();
  const { message } = App.useApp();
  const { token } = theme.useToken();
  if (!me) return null;

  const firstName = me.user.name.split(' ')[0] ?? me.user.name;
  const items: MenuItems = [
    {
      key: 'quien',
      disabled: true,
      label: `${me.user.email} · ${ROLE_LABELS[me.role]}`,
    },
    { type: 'divider' },
    { key: 'salir', icon: <LogoutOutlined />, label: 'Salir', danger: true },
  ];
  const onClick: MenuProps['onClick'] = ({ key }) => {
    if (key !== 'salir') return;
    // Recarga completa: no queda nada de la sesión en memoria ni en la caché de consultas.
    logout.mutate(undefined, {
      onSuccess: () => {
        window.location.assign('/entrar');
      },
      onError: (e) => void message.error(errorMessage(e)),
    });
  };

  return (
    <Dropdown menu={{ items, onClick }} trigger={['click']} placement="bottomRight">
      <Button
        type="text"
        aria-label={`${firstName} · menú de la cuenta`}
        loading={logout.isPending}
      >
        <Flex align="center" gap="small">
          <Avatar
            size={24}
            icon={<UserOutlined />}
            style={{ background: token.colorPrimary, color: token.colorTextLightSolid }}
          />
          {!compact && <span>{firstName}</span>}
        </Flex>
      </Button>
    </Dropdown>
  );
}
