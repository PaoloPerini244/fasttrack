import type { Permission } from '@fasttrack/shared';
import { Alert, Flex, Spin } from 'antd';
import { lazy, Suspense, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet } from 'react-router';
import { useMe } from './api/auth.js';
import { AppShell } from './components/app-shell.js';
import { BranchesPage } from './pages/branches-page.js';
import { CatalogPage } from './pages/catalog-page.js';
import { ChatPage } from './pages/chat-page.js';
import { HomePage } from './pages/home-page.js';
import { LoginPage } from './pages/login-page.js';
import { SignupPage } from './pages/signup-page.js';
import { CountsPage } from './pages/counts-page.js';
import { OrdersPage } from './pages/orders-page.js';
import { ReservationsPage } from './pages/reservations-page.js';
import { PurchasesPage } from './pages/purchases-page.js';
import { StockPage } from './pages/stock-page.js';
import { ForbiddenPage, NotFoundPage } from './pages/status-pages.js';
import { UsersPage } from './pages/users-page.js';

// Los gráficos (G2) pesan: el tablero se baja recién al entrar a Reportes.
const ReportsPage = lazy(() => import('./pages/reports-page.js'));

/** Panel con sesión: sin sesión, al login. */
function PanelLayout() {
  const me = useMe();
  if (me.isPending) {
    return (
      <Flex align="center" justify="center" style={{ minHeight: '100vh' }}>
        <Spin description="Cargando" />
      </Flex>
    );
  }
  if (me.isError) {
    return (
      <AppShell>
        <Alert type="error" showIcon title="No se pudo contactar a la API" />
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
  { path: '/crear-cuenta', Component: SignupPage },
  { path: '/probar', Component: ChatPage },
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
        path: 'compras',
        element: (
          <Guard permission="stock.read">
            <PurchasesPage />
          </Guard>
        ),
      },
      {
        path: 'conteos',
        element: (
          <Guard permission="stock.read">
            <CountsPage />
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
      { path: '*', Component: NotFoundPage },
    ],
  },
]);
