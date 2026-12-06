import { Button, Result } from 'antd';
import { useNavigate } from 'react-router';

export function ForbiddenPage() {
  const navigate = useNavigate();
  return (
    <Result
      status="403"
      title="Sin permiso"
      subTitle="Tu rol no permite ver esta sección."
      extra={
        <Button type="primary" onClick={() => void navigate('/')}>
          Volver al inicio
        </Button>
      }
    />
  );
}

export function NotFoundPage() {
  const navigate = useNavigate();
  return (
    <Result
      status="404"
      title="No existe"
      subTitle="La página que buscás no existe."
      extra={
        <Button type="primary" onClick={() => void navigate('/')}>
          Volver al inicio
        </Button>
      }
    />
  );
}
