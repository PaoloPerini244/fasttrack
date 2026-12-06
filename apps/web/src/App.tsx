import { HEALTH_PATH, healthResponseSchema, type HealthResponse } from '@fasttrack/shared';
import { Alert, Flex, Spin, Typography } from 'antd';
import { useEffect, useState } from 'react';

type State = { kind: 'loading' } | { kind: 'ok'; health: HealthResponse } | { kind: 'error' };

export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    fetch(HEALTH_PATH)
      .then(async (res) => healthResponseSchema.parse(await res.json()))
      .then((health) => {
        setState({ kind: 'ok', health });
      })
      .catch(() => {
        setState({ kind: 'error' });
      });
  }, []);

  return (
    <Flex vertical align="center" justify="center" gap="middle" style={{ minHeight: '100vh' }}>
      <Typography.Title>Fasttrack</Typography.Title>
      <Typography.Text type="secondary">Panel de stock en construcción.</Typography.Text>
      {state.kind === 'loading' && <Spin />}
      {state.kind === 'ok' && (
        <Alert
          type={state.health.db === 'up' ? 'success' : 'warning'}
          title={state.health.db === 'up' ? 'API y base conectadas' : 'API sin base de datos'}
        />
      )}
      {state.kind === 'error' && <Alert type="error" title="No se pudo contactar a la API" />}
    </Flex>
  );
}
