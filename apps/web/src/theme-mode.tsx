import { App as AntApp, ConfigProvider } from 'antd';
import esES from 'antd/locale/es_ES';
import dayjs from 'dayjs';
import 'dayjs/locale/es';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { buildTheme, resolveThemeMode, THEME_STORAGE_KEY, type ThemeMode } from './theme.js';

// Fechas de dayjs (días y meses en los DatePicker) en español, como el locale de antd.
dayjs.locale('es');

const DARK_QUERY = '(prefers-color-scheme: dark)';

interface ThemeModeValue {
  mode: ThemeMode;
  setMode: (mode: ThemeMode) => void;
}

const ThemeModeContext = createContext<ThemeModeValue | null>(null);

// El almacenamiento puede fallar (navegación privada, sitio bloqueado): entonces no se recuerda.
function readStored() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

function initialMode(): ThemeMode {
  // `public/theme-init.js` ya lo resolvió antes de cargar React, para que no parpadee.
  const fromHtml = document.documentElement.dataset.theme;
  if (fromHtml === 'light' || fromHtml === 'dark') return fromHtml;
  return resolveThemeMode(readStored(), window.matchMedia(DARK_QUERY).matches);
}

/** Tema de antd según el modo (día o noche): lo elegido se recuerda; si no, sigue al sistema. */
export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState(initialMode);

  useEffect(() => {
    const html = document.documentElement;
    html.dataset.theme = mode;
    html.style.colorScheme = mode;
  }, [mode]);

  // Mientras la persona no elija, acompaña los cambios del sistema.
  useEffect(() => {
    const media = window.matchMedia(DARK_QUERY);
    const onChange = (e: MediaQueryListEvent) => {
      if (!readStored()) setModeState(e.matches ? 'dark' : 'light');
    };
    media.addEventListener('change', onChange);
    return () => {
      media.removeEventListener('change', onChange);
    };
  }, []);

  const value = useMemo<ThemeModeValue>(
    () => ({
      mode,
      setMode: (next) => {
        try {
          localStorage.setItem(THEME_STORAGE_KEY, next);
        } catch {
          // Sin almacenamiento, el modo vale solo hasta recargar.
        }
        setModeState(next);
      },
    }),
    [mode],
  );
  // Con reduced motion (y en los E2E) antd tampoco anima: sus popups quedan quietos y en su lugar.
  const [reducedMotion] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const themeConfig = useMemo(() => {
    const config = buildTheme(mode);
    return reducedMotion ? { ...config, token: { ...config.token, motion: false } } : config;
  }, [mode, reducedMotion]);

  return (
    <ThemeModeContext.Provider value={value}>
      <ConfigProvider locale={esES} theme={themeConfig}>
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </ThemeModeContext.Provider>
  );
}

export function useThemeMode() {
  const value = useContext(ThemeModeContext);
  if (!value) throw new Error('useThemeMode va dentro de ThemeModeProvider');
  return value;
}
