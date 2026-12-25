import { useEffect, useState } from 'react';

/** Sin tocar la pantalla por este tiempo, las consultas periódicas se frenan. */
export const IDLE_MS = 10 * 60_000;

const EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'focus'] as const;

/**
 * Si alguien está usando la pantalla: deja de estarlo tras `idleMs` sin tocar nada y vuelve con
 * cualquier movimiento o tecla. Una pestaña olvidada abierta no consulta la API para siempre, así
 * Render y Neon pueden dormir; al volver, `refetchOnWindowFocus` y el intervalo la ponen al día.
 */
export function useUserActive(idleMs = IDLE_MS): boolean {
  const [active, setActive] = useState(true);
  useEffect(() => {
    const sleep = () => {
      setActive(false);
    };
    let timer = window.setTimeout(sleep, idleMs);
    const wake = () => {
      window.clearTimeout(timer);
      setActive(true);
      timer = window.setTimeout(sleep, idleMs);
    };
    for (const event of EVENTS) window.addEventListener(event, wake, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const event of EVENTS) window.removeEventListener(event, wake);
    };
  }, [idleMs]);
  return active;
}
