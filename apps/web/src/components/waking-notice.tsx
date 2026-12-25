import { Alert } from 'antd';
import { useEffect, useState } from 'react';

/**
 * Aviso mientras la API despierta (Render gratis duerme sin uso y tarda hasta ~1 minuto). Aparece
 * recién a los 3 s, o enseguida si ya falló un intento, para no parpadear cuando responde rápido.
 */
export function WakingNotice({ failed = false }: { failed?: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => {
      setLate(true);
    }, 3000);
    return () => {
      clearTimeout(id);
    };
  }, []);
  if (!late && !failed) return null;
  return (
    <Alert
      type="info"
      showIcon
      role="status"
      title="Despertando la demo…"
      description="El servidor gratis se duerme cuando nadie lo usa y tarda hasta un minuto en arrancar. Se conecta solo, no hace falta recargar."
      style={{ marginBottom: 16 }}
    />
  );
}
