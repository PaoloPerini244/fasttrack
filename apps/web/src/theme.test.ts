import { theme } from 'antd';
import { describe, expect, it } from 'vitest';
import { buildTheme, resolveThemeMode, type ThemeMode } from './theme.js';

/** Contraste WCAG entre dos colores `#rrggbb`. */
function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe.each<ThemeMode>(['light', 'dark'])('buildTheme(%s)', (mode) => {
  const config = buildTheme(mode);
  const t = theme.getDesignToken(config);
  const sidebar = config.components?.Layout?.siderBg ?? t.colorBgLayout;

  it('el texto llega a AA sobre la superficie y la barra lateral', () => {
    for (const bg of [t.colorBgContainer, sidebar]) {
      for (const fg of [
        t.colorText,
        t.colorTextSecondary,
        t.colorTextPlaceholder,
        t.colorPrimary,
        t.colorLink,
        t.colorLinkHover,
        t.colorLinkActive,
      ]) {
        expect(contrast(fg, bg), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('los Tag de estado llegan a AA sobre su fondo', () => {
    for (const [fg, bg] of [
      [t.colorWarning, t.colorWarningBg],
      [t.colorError, t.colorErrorBg],
      [t.colorSuccess, t.colorSuccessBg],
    ] as const) {
      expect(contrast(fg, bg), `${fg} sobre ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('el texto sobre el color primario llega a AA', () => {
    expect(contrast(t.colorTextLightSolid, t.colorPrimary)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('resolveThemeMode', () => {
  it('usa el modo guardado', () => {
    expect(resolveThemeMode('light', true)).toBe('light');
    expect(resolveThemeMode('dark', false)).toBe('dark');
  });

  it('sin modo guardado (o uno inválido) sigue al sistema', () => {
    expect(resolveThemeMode(null, true)).toBe('dark');
    expect(resolveThemeMode('otro', false)).toBe('light');
  });
});
