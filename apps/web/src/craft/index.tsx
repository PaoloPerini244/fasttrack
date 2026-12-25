/* eslint-disable react-hooks/set-state-in-effect, react-hooks/exhaustive-deps --
   Copia de la plantilla de uiux-craft (como en Waver): las animaciones sincronizan su estado con
   el DOM en efectos a propósito, y useGlidePill recibe las dependencias de quien lo usa. */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FC,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { App, Button, Card, Input, Skeleton, Typography, type ButtonProps } from 'antd';
import { CheckOutlined, CopyOutlined, SearchOutlined } from '@ant-design/icons';

// Microinteracciones (documentación 🎨 UI/UX de Doctainer, parte 3). Los estilos están en craft.css.

/* Hold to confirm: hay que mantener apretado; al soltar antes de tiempo, se vacía. */
export function HoldButton({
  children,
  onConfirm,
  duration = 1100,
  ...rest
}: Omit<ButtonProps, 'onClick'> & { onConfirm: () => void; duration?: number }) {
  const [p, setP] = useState(0);
  const [holding, setHolding] = useState(false);
  const raf = useRef(0);
  const start = useRef(0);
  const done = useRef(false);
  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
    },
    [],
  );

  const tick = (now: number) => {
    const v = Math.min(1, (now - start.current) / duration);
    setP(v);
    if (v < 1) raf.current = requestAnimationFrame(tick);
    else {
      done.current = true;
      setHolding(false);
      // Safari no tiene vibrate aunque el tipo diga que sí.
      if ('vibrate' in navigator) navigator.vibrate(12);
      // Después de confirmar vuelve a cero: si el formulario no valida, se puede mantener otra vez.
      setTimeout(() => {
        onConfirm();
        done.current = false;
        setP(0);
      }, 220);
    }
  };
  const begin = () => {
    if (done.current) return;
    setHolding(true);
    start.current = performance.now();
    raf.current = requestAnimationFrame(tick);
  };
  const end = () => {
    if (done.current) return;
    cancelAnimationFrame(raf.current);
    setHolding(false);
    setP(0);
  };

  return (
    <Button
      {...rest}
      className={`craft-hold${p >= 1 ? ' craft-pulse' : ''}`}
      data-holding={holding}
      style={{ ['--hold' as string]: p, ...rest.style }}
      onPointerDown={begin}
      onPointerUp={end}
      onPointerLeave={end}
      onKeyDown={(e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          begin();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault(); // Sin el clic que el navegador dispara al soltar la barra espaciadora.
          end();
        }
      }}
      // Un lector de pantalla o el control por voz no puede mantener apretado: manda un clic sin
      // puntero (`detail` 0), que confirma directo.
      onClick={(e) => {
        if (e.detail === 0 && !done.current) onConfirm();
      }}
    >
      {children}
    </Button>
  );
}

/* Button to progress: el botón se vuelve su propia barra de avance. */
export function ProgressButton({ busy, children, ...rest }: ButtonProps & { busy: boolean }) {
  return (
    <Button
      {...rest}
      className="craft-progress"
      data-busy={busy}
      aria-busy={busy}
      // Ocupado: tampoco envía el formulario otra vez (htmlType="submit").
      onClick={
        busy
          ? (e) => {
              e.preventDefault();
            }
          : rest.onClick
      }
    >
      {children}
    </Button>
  );
}

/* Skeleton handoff: mientras carga, esqueleto; al llegar los datos, se funden uno en otro. */
export function Handoff({
  loading,
  skeleton,
  children,
}: {
  loading: boolean;
  skeleton: ReactNode;
  children: ReactNode;
}) {
  const [showSkeleton, setShowSkeleton] = useState(loading);
  useEffect(() => {
    if (loading) {
      setShowSkeleton(true);
      return;
    }
    const t = setTimeout(() => {
      setShowSkeleton(false);
    }, 320);
    return () => {
      clearTimeout(t);
    };
  }, [loading]);
  return (
    <div className="craft-handoff">
      {showSkeleton && (
        <div className={loading ? undefined : 'craft-handoff-out'} aria-hidden>
          {skeleton}
        </div>
      )}
      {!loading && <div className="craft-handoff-in">{children}</div>}
    </div>
  );
}

// Grilla que se adapta al ancho del contenedor (la misma que usan las tarjetas reales, así el esqueleto no salta).
export function CardGrid({ children, min = 240 }: { children: ReactNode; min?: number }) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`,
        gap: 16,
      }}
    >
      {children}
    </div>
  );
}

export function SkeletonCards({ count = 6 }: { count?: number }) {
  return (
    <CardGrid>
      {Array.from({ length: count }, (_, i) => (
        <Card key={i} style={{ height: '100%' }}>
          <Skeleton active title={{ width: '60%' }} paragraph={{ rows: 2 }} />
        </Card>
      ))}
    </CardGrid>
  );
}

/* Crossfade icons w/ blur: al cambiar el ícono, el viejo se va borroso y el nuevo entra. */
export function SwapIcon({ swapKey, children }: { swapKey: string; children: ReactNode }) {
  const [items, setItems] = useState([{ key: swapKey, node: children, out: false }]);
  useEffect(() => {
    setItems((prev) =>
      prev[prev.length - 1]?.key === swapKey
        ? prev
        : [...prev.map((i) => ({ ...i, out: true })), { key: swapKey, node: children, out: false }],
    );
    const t = setTimeout(() => {
      setItems((prev) => prev.filter((i) => !i.out));
    }, 300);
    return () => {
      clearTimeout(t);
    };
  }, [swapKey]);
  return (
    <span className="craft-swap">
      {items.map((i) => (
        <span
          key={i.key}
          className={i.out ? 'craft-swap-out' : items.length > 1 ? 'craft-swap-in' : undefined}
        >
          {i.node}
        </span>
      ))}
    </span>
  );
}

/* Search expand: una lupa que se abre en buscador (también con «/»). */
export function SearchExpand({
  placeholder,
  onSearch,
}: {
  placeholder: string;
  onSearch: (q: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const ref = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (
        e.key === '/' &&
        tag !== 'INPUT' &&
        tag !== 'TEXTAREA' &&
        !(e.target as HTMLElement).isContentEditable
      ) {
        e.preventDefault();
        setOpen(true);
        ref.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  return (
    <div className="craft-search" data-open={open}>
      <Input
        ref={(el) => {
          ref.current = el?.input ?? null;
        }}
        prefix={<SearchOutlined onClick={() => (setOpen(true), ref.current?.focus())} />}
        placeholder={open ? placeholder : undefined}
        aria-label={placeholder}
        value={value}
        allowClear={open}
        onFocus={() => {
          setOpen(true);
        }}
        onBlur={() => {
          if (!value) setOpen(false);
        }}
        onChange={(e) => {
          setValue(e.target.value);
          if (!e.target.value) onSearch('');
        }}
        onPressEnter={() => {
          onSearch(value.trim());
        }}
        onKeyDown={(e) => e.key === 'Escape' && (setValue(''), onSearch(''), ref.current?.blur())}
      />
    </div>
  );
}

/* Liquid star (el «liquid heart» con la estrella de favoritos): se llena de líquido con ola. */
const STAR =
  'M12 2.6l2.85 6.08 6.65.78-4.92 4.56 1.3 6.6L12 17.33 6.12 20.62l1.3-6.6L2.5 9.46l6.65-.78z';
export function LiquidStar({
  on,
  onToggle,
  label,
}: {
  on: boolean;
  onToggle: () => void;
  label: string;
}) {
  const id = useId();
  const [pulse, setPulse] = useState(0);
  return (
    <Button
      type="text"
      aria-label={label}
      aria-pressed={on}
      className={`craft-hit${pulse ? ' craft-pulse' : ''}`}
      key={pulse}
      style={{ ['--craft-pulse-color' as string]: 'rgba(250,219,20,.55)', borderRadius: '50%' }}
      onClick={(e) => {
        e.stopPropagation();
        if (!on) setPulse((n) => n + 1);
        onToggle();
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      icon={
        <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden>
          <defs>
            <clipPath id={id}>
              <path d={STAR} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${id})`}>
            <g className="craft-liquid-fill" style={{ transform: `translateY(${on ? -3 : 20}px)` }}>
              <path
                className="craft-liquid-wave"
                d="M0 4 Q3 2 6 4 T12 4 T18 4 T24 4 T30 4 T36 4 V30 H0 Z"
                fill="#fadb14"
              />
            </g>
          </g>
          <path
            d={STAR}
            fill="none"
            stroke={on ? '#d4b106' : 'currentColor'}
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
      }
    />
  );
}

/* Velocity tilt: lo que se arrastra se inclina según la velocidad del puntero. */
export function VelocityTilt({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let lastX = 0;
    let lastT = 0;
    let angle = 0;
    let target = 0;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      const now = performance.now();
      if (lastT)
        target = Math.max(-14, Math.min(14, ((e.clientX - lastX) / Math.max(1, now - lastT)) * 9));
      lastX = e.clientX;
      lastT = now;
    };
    const loop = () => {
      target *= 0.88;
      angle += (target - angle) * 0.25;
      if (ref.current) ref.current.style.transform = `rotate(${angle.toFixed(2)}deg) scale(1.03)`;
      frame = requestAnimationFrame(loop);
    };
    window.addEventListener('pointermove', onMove);
    frame = requestAnimationFrame(loop);
    return () => {
      window.removeEventListener('pointermove', onMove);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div
      ref={ref}
      style={{
        ...style,
        transformOrigin: '50% 20%',
        boxShadow: '0 12px 28px rgba(0,0,0,.18)',
        borderRadius: 8,
      }}
    >
      {children}
    </div>
  );
}

/* Rubber band: al pasar el borde con la rueda o el trackpad, el contenido se estira y vuelve. */
export function useRubberBand(
  scroller: RefObject<HTMLElement | null>,
  content: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const el = scroller.current;
    const inner = content.current;
    if (!el || !inner) return;
    let pull = 0;
    let idle = 0;
    const onWheel = (e: WheelEvent) => {
      const atTop = el.scrollTop <= 0 && e.deltaY < 0;
      const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 1 && e.deltaY > 0;
      if (!atTop && !atBottom) return;
      pull -= e.deltaY;
      const shown = Math.sign(pull) * 60 * (1 - Math.exp(-Math.abs(pull) / 200));
      inner.dataset.pulling = 'true';
      inner.style.transform = `translateY(${shown.toFixed(1)}px)`;
      clearTimeout(idle);
      idle = window.setTimeout(() => {
        pull = 0;
        inner.dataset.pulling = 'false';
        inner.style.transform = '';
      }, 90);
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      el.removeEventListener('wheel', onWheel);
      clearTimeout(idle);
    };
  }, [scroller, content]);
}

/* Glide pill: la píldora de la sección activa se desliza en la franja de íconos. */
export function useGlidePill(rail: RefObject<HTMLElement | null>, deps: unknown[]) {
  const [pos, setPos] = useState<{ top: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const el = rail.current?.querySelector<HTMLElement>('.ant-menu-item-selected');
    if (!el || !rail.current) {
      setPos(null);
      return;
    }
    const r = el.getBoundingClientRect();
    const base = rail.current.getBoundingClientRect();
    setPos({ top: r.top - base.top, height: r.height });
  }, deps);
  return pos;
}

/* Expand the same element: navega con una View Transition que lleva la tarjeta al encabezado. */
export function morphNavigate(el: HTMLElement | null, go: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => Promise<void>) => unknown };
  if (
    !el ||
    !('startViewTransition' in doc) ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    go();
    return;
  }
  el.style.viewTransitionName = 'craft-expand';
  sessionStorage.setItem('craft.morph', '1');
  doc.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        el.style.viewTransitionName = '';
        go();
        const until = performance.now() + 450;
        // Durante la transición el navegador no pinta (no corre requestAnimationFrame): se espera con setTimeout.
        const wait = () => {
          if (document.querySelector('[data-morph-target]') || performance.now() > until) resolve();
          else setTimeout(wait, 16);
        };
        setTimeout(wait, 16);
      }),
  );
}

/* Reveal with masks: cada pantalla nueva entra destapándose de arriba hacia abajo. */
export function Reveal({ children }: { children: ReactNode }) {
  const [skip] = useState(() => {
    const morph = sessionStorage.getItem('craft.morph') === '1';
    sessionStorage.removeItem('craft.morph');
    return morph;
  });
  const [done, setDone] = useState(skip);
  return (
    <div
      className={done ? undefined : 'craft-reveal'}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget) setDone(true);
      }}
    >
      {children}
    </div>
  );
}

/* Inclinación hacia el puntero (tarjetas que se eligen): solo con mouse y sin «reducir movimiento». */
export function Tilt({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || e.pointerType !== 'mouse' || matchMedia('(prefers-reduced-motion: reduce)').matches)
      return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5;
    const y = (e.clientY - r.top) / r.height - 0.5;
    el.style.transform = `perspective(1200px) rotateX(${(-y * 2.5).toFixed(2)}deg) rotateY(${(x * 2.5).toFixed(2)}deg) translateY(-3px)`;
  };
  const leave = () => {
    if (ref.current) ref.current.style.transform = '';
  };
  return (
    <div ref={ref} className="craft-tilt" style={style} onPointerMove={move} onPointerLeave={leave}>
      {children}
    </div>
  );
}

/* Pulse to confirm al copiar: el botón late y el ícono pasa a una tilde (crossfade). */
export function CopyButton({
  text,
  label,
  onCopied,
  onFailed,
}: {
  text: string;
  label: string;
  onCopied?: () => void;
  onFailed?: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => {
      setCopied(false);
    }, 1800);
    return () => {
      clearTimeout(t);
    };
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      onFailed?.();
      return;
    }
    const el = ref.current;
    if (el) {
      el.classList.remove('craft-pulse');
      el.getBoundingClientRect(); // fuerza el reflow para reiniciar la animación
      el.classList.add('craft-pulse');
    }
    setCopied(true);
    onCopied?.();
  };
  return (
    <Button
      ref={ref}
      size="small"
      type="text"
      aria-label={copied ? `${label} copiado` : `Copiar ${label}`}
      title={copied ? 'Copiado' : `Copiar ${label}`}
      icon={
        <SwapIcon swapKey={copied ? 'listo' : 'copiar'}>
          {copied ? <CheckOutlined /> : <CopyOutlined />}
        </SwapIcon>
      }
      onClick={() => void copy()}
      onAnimationEnd={() => ref.current?.classList.remove('craft-pulse')}
    />
  );
}

/* Desplegable animado: el bloque crece desde su alto real (grid 0fr → 1fr) en vez de aparecer de golpe. */
export function Disclose({ open, children }: { open: boolean; children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const t = setTimeout(() => {
      setMounted(false);
    }, 350);
    return () => {
      clearTimeout(t);
    };
  }, [open]);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    // Un cuadro después de montar, para que la transición arranque desde 0fr.
    const t = setTimeout(() => {
      setShown(open);
    }, 16);
    return () => {
      clearTimeout(t);
    };
  }, [open]);
  if (!mounted) return null;
  return (
    <div className="craft-disclose" data-open={shown && open} aria-hidden={!open}>
      <div>{children}</div>
    </div>
  );
}

/* Confirmación destructiva: modal.confirm con HoldButton en vez del botón de aceptar. */
export function confirmHold(
  modal: ReturnType<typeof App.useApp>['modal'],
  {
    title,
    content,
    okText,
    cancelText = 'Volver',
    onConfirm,
  }: {
    title: ReactNode;
    content?: ReactNode;
    okText: string;
    cancelText?: string;
    onConfirm: () => void;
  },
) {
  const dialog = modal.confirm({
    title,
    content: (
      <>
        {content && <div>{content}</div>}
        <div className="craft-hold-hint">Mantené apretado «{okText}» para confirmar.</div>
      </>
    ),
    cancelText,
    footer: (_, { CancelBtn }) => (
      <>
        <CancelBtn />
        <HoldButton
          type="primary"
          danger
          onConfirm={() => {
            dialog.destroy();
            onConfirm();
          }}
        >
          {okText}
        </HoldButton>
      </>
    ),
  });
}

// Esqueleto con la forma de una tabla (encabezado y filas), para el Handoff de las listas del panel.
export function TableSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <Card size="small">
      <Skeleton active title={{ width: '40%' }} paragraph={{ rows, width: '100%' }} />
    </Card>
  );
}

/* «Guardado» que late cada vez que se guarda (at = momento del último guardado; 0 = nada todavía). */
export function SavedPulse({ at }: { at: number }) {
  if (!at) return null;
  return (
    <Typography.Text key={at} type="secondary" className="craft-pulse-text" role="status">
      <CheckOutlined /> Guardado
    </Typography.Text>
  );
}

/* Pie de modal con button to progress: Cancelar + el botón de aceptar que se vuelve su barra de avance. */
export function progressFooter({
  busy,
  okText,
  onOk,
  disabled,
  danger,
}: {
  busy: boolean;
  okText: ReactNode;
  onOk: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (_: ReactNode, { CancelBtn }: { CancelBtn: FC }) => (
    <>
      <CancelBtn />
      <ProgressButton
        type="primary"
        danger={danger ?? false}
        disabled={disabled ?? false}
        busy={busy}
        onClick={onOk}
      >
        {okText}
      </ProgressButton>
    </>
  );
}
