import { Column, Line } from '@ant-design/plots';
import { Empty } from 'antd';
import { useThemeMode } from '../theme-mode.js';
import { BRAND, BRAND_DARK } from '../theme.js';

// Gráficos del tablero (G2 en canvas): cada uno lleva un nombre accesible y su tabla de datos al
// lado o debajo, que es la que se lee con lector de pantalla.

const money = (n: number) =>
  n.toLocaleString('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const compact = (n: number) =>
  n.toLocaleString('es-AR', { notation: 'compact', maximumFractionDigits: 1 });

function useChartTheme() {
  const { mode } = useThemeMode();
  return {
    theme: mode === 'dark' ? 'classicDark' : 'classic',
    color: mode === 'dark' ? BRAND_DARK : BRAND,
  };
}

interface Point {
  label: string;
  value: number;
}

export function ValueLine({ data, label }: { data: Point[]; label: string }) {
  const { theme, color } = useChartTheme();
  if (data.length === 0) return <Empty description="Todavía no hay fotos diarias" />;
  return (
    <div role="img" aria-label={label}>
      <Line
        data={data}
        xField="label"
        yField="value"
        height={260}
        theme={theme}
        style={{ stroke: color, lineWidth: 2 }}
        axis={{ y: { labelFormatter: compact }, x: { labelAutoHide: true } }}
        tooltip={{ items: [{ channel: 'y', name: 'Valor', valueFormatter: money }] }}
      />
    </div>
  );
}

export function ValueColumns({ data, label }: { data: Point[]; label: string }) {
  const { theme, color } = useChartTheme();
  if (data.length === 0) return <Empty description="Sin datos en el período" />;
  return (
    <div role="img" aria-label={label}>
      <Column
        data={data}
        xField="label"
        yField="value"
        height={260}
        theme={theme}
        style={{ fill: color, maxWidth: 48 }}
        axis={{ y: { labelFormatter: compact }, x: { labelAutoRotate: true } }}
        tooltip={{ items: [{ channel: 'y', name: 'Valor', valueFormatter: money }] }}
      />
    </div>
  );
}
