import type { Permission } from '@fasttrack/shared';
import { Alert, Button, Skeleton, Spin } from 'antd';
import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet } from 'react-router';
import { useMe } from './api/auth.js';
import { AppShell } from './components/app-shell.js';
import { WakingNotice } from './components/waking-notice.js';
import { BranchesPage } from './pages/branches-page.js';
import { CatalogPage } from './pages/catalog-page.js';
import { ChatPage } from './pages/chat-page.js';
import { UnsubscribePage } from './pages/demo-mail.js';
import { HomePage } from './pages/home-page.js';
import { AccountLoginPage, LoginPage } from './pages/login-page.js';
import { SignupPage } from './pages/signup-page.js';
import { OrdersPage } from './pages/orders-page.js';
import { ReplenishmentPage } from './pages/replenishment-page.js';
import { ReservationsPage } from './pages/reservations-page.js';
import { StockPage } from './pages/stock-page.js';
import { ForbiddenPage, NotFoundPage } from './pages/status-pages.js';
import { UsersPage } from './pages/users-page.js';
import { IntegrationsPage } from './pages/integrations-page.js';

// Los gráficos (G2) pesan: el tablero se baja recién al entrar a Reportes.
const ReportsPage = lazy(() => import('./pages/reports-page.js'));

/** Panel con sesión: sin sesión, al login. */
function PanelLayout() {
  const me = useMe();
  if (me.isPending) {
    return (
      // Esqueleto con la forma del panel mientras llega la sesión (en vez de un spinner).
      <div style={{ maxWidth: 1200, margin: '0 auto', padding: 24 }} aria-busy="true">
        <WakingNotice failed={me.failureCount > 0} />
        <Skeleton active title={{ width: 240 }} paragraph={{ rows: 8 }} />
      </div>
    );
  }
  // Con la sesión ya cargada, una falla al refrescarla no tapa la pantalla ni lo que se esté cargando.
  if (me.isError && !me.data) {
    return (
      <AppShell>
        <Alert
          type="error"
          showIcon
          title="No se pudo contactar a la API"
          action={
            <Button size="small" onClick={() => void me.refetch()}>
              Reintentar
            </Button>
          }
        />
      </AppShell>
    );
  }
  if (!me.data) return <Navigate to="/entrar" replace />;
  return (
    <AppShell>
      <Outlet />
    </AppShell>
  );
}

/** La sección exige un permiso del rol; si no lo tiene, 403 (la API también lo frena). */
function Guard({ permission, children }: { permission: Permission; children: ReactNode }) {
  const me = useMe().data;
  return me?.permissions.includes(permission) ? children : <ForbiddenPage />;
}

export const router = createBrowserRouter([
  { path: '/entrar', Component: LoginPage },
  { path: '/entrar/cuenta', Component: AccountLoginPage },
  { path: '/crear-cuenta', Component: SignupPage },
  { path: '/probar', Component: ChatPage },
  { path: '/baja', Component: UnsubscribePage },
  {
    Component: PanelLayout,
    children: [
      { index: true, Component: HomePage },
      {
        path: 'stock',
        element: (
          <Guard permission="stock.read">
            <StockPage />
          </Guard>
        ),
      },
      {
        path: 'reposicion',
        element: (
          <Guard permission="stock.read">
            <ReplenishmentPage />
          </Guard>
        ),
      },
      {
        path: 'reportes',
        element: (
          <Guard permission="stock.read">
            <Suspense fallback={<Spin description="Cargando reportes" />}>
              <ReportsPage />
            </Suspense>
          </Guard>
        ),
      },
      {
        path: 'pedidos',
        element: (
          <Guard permission="orders.read">
            <OrdersPage />
          </Guard>
        ),
      },
      {
        path: 'reservados',
        element: (
          <Guard permission="orders.read">
            <ReservationsPage />
          </Guard>
        ),
      },
      {
        path: 'sucursales',
        element: (
          <Guard permission="branches.read">
            <BranchesPage />
          </Guard>
        ),
      },
      {
        path: 'catalogo',
        element: (
          <Guard permission="catalog.read">
            <CatalogPage />
          </Guard>
        ),
      },
      {
        path: 'usuarios',
        element: (
          <Guard permission="users.manage">
            <UsersPage />
          </Guard>
        ),
      },
      {
        path: 'integraciones',
        element: (
          <Guard permission="integrations.manage">
            <IntegrationsPage />
          </Guard>
        ),
      },
      { path: '*', Component: NotFoundPage },
    ],
  },
]);
