import type { ReactNode } from 'react';

/**
 * Scroll horizontal que se alcanza y se desplaza con el teclado (WCAG 2.1.1). Para tablas sin
 * controles adentro, que con `scroll.x` de antd quedarían en un contenedor que no toma el foco.
 */
export function ScrollRegion({
  label,
  minWidth,
  children,
}: {
  label: string;
  minWidth: number;
  children: ReactNode;
}) {
  return (
    <div role="region" aria-label={label} tabIndex={0} style={{ overflowX: 'auto' }}>
      <div style={{ minWidth }}>{children}</div>
    </div>
  );
}
