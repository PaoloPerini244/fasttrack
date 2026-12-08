import { ROLE_LABELS } from '@fasttrack/shared';
import { Alert, Card, Descriptions, Flex, Typography } from 'antd';
import { Link } from 'react-router';
import { useBranches } from '../api/admin.js';
import { DEMO_MODE, useMe } from '../api/auth.js';

const ROLE_HINTS = {
  owner: 'Gestionás todo el negocio: usuarios, sucursales, precios y aprobaciones.',
  manager: 'Recibís mercadería, transferís, ajustás hasta el umbral y aprobás conteos.',
  clerk: 'Escaneás, contás y registrás ventas y mermas con su motivo.',
  viewer: 'Ves el stock y los reportes, sin cambiar nada.',
} as const;

export function HomePage() {
  const me = useMe().data;
  const branches = useBranches();
  if (!me) return null;
  const branch = me.branchId
    ? (branches.data?.find((b) => b.id === me.branchId)?.name ?? '…')
    : 'Todas';

  return (
    <Flex vertical gap="large">
      <Typography.Title level={2} style={{ margin: 0 }}>
        Hola, {me.user.name}
      </Typography.Title>
      <Card>
        <Descriptions column={1} size="small">
          <Descriptions.Item label="Negocio">{me.tenant.name}</Descriptions.Item>
          <Descriptions.Item label="Rol">{ROLE_LABELS[me.role]}</Descriptions.Item>
          <Descriptions.Item label="Sucursal">{branch}</Descriptions.Item>
        </Descriptions>
        <Typography.Paragraph type="secondary" style={{ marginTop: 12, marginBottom: 0 }}>
          {ROLE_HINTS[me.role]}
        </Typography.Paragraph>
      </Card>
      {DEMO_MODE && (
        <Alert
          type="info"
          showIcon
          title="Probá el bot de WhatsApp desde la web"
          description={
            <>
              Escribile un pedido en <Link to="/probar">Probá el bot</Link> y después miralo en
              Pedidos.
            </>
          }
        />
      )}
    </Flex>
  );
}
