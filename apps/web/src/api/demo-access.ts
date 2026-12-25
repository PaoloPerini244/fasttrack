import {
  DEMO_ACCESS_PATH,
  DEMO_CODE_HEADER,
  demoAccessResponseSchema,
  type DemoAccessResponse,
} from '@fasttrack/shared';
import { ApiError, apiRequest } from './client.js';

// Demo con permiso: el código de invitación vive en `localStorage` (y en memoria si el navegador no
// lo deja guardar). Las llamadas de la demo lo mandan en `X-Demo-Code`; si la API lo rechaza, se
// borra y la página vuelve a la tarjeta «Pedime acceso».

const KEY = 'fasttrack.demoCode';
const REJECTED = 'fasttrack:demo-code-rejected';
let memory: string | null = null;

export function getDemoCode(): string | null {
  try {
    return localStorage.getItem(KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function setDemoCode(code: string | null): void {
  memory = code;
  try {
    if (code) localStorage.setItem(KEY, code);
    else localStorage.removeItem(KEY);
  } catch {
    // Sin almacenamiento: queda en memoria hasta recargar.
  }
}

export function demoCodeHeaders(): Record<string, string> {
  const code = getDemoCode();
  return code ? { [DEMO_CODE_HEADER]: code } : {};
}

export const isDemoCodeError = (error: unknown): error is ApiError =>
  error instanceof ApiError && error.code.startsWith('demo_code_');

/** Si la API rechazó el código (vencido, revocado, sin mensajes), lo olvida y avisa a la página. */
export function onDemoCodeError(error: unknown): void {
  if (!isDemoCodeError(error)) return;
  setDemoCode(null);
  window.dispatchEvent(new CustomEvent(REJECTED, { detail: error.message }));
}

export function onDemoCodeRejected(listener: (message: string) => void): () => void {
  const handler = (e: Event) => {
    listener((e as CustomEvent<string>).detail);
  };
  window.addEventListener(REJECTED, handler);
  return () => {
    window.removeEventListener(REJECTED, handler);
  };
}

export function checkDemoCode(code: string): Promise<DemoAccessResponse> {
  return apiRequest(DEMO_ACCESS_PATH.replace(/^\/v1/, ''), {
    method: 'POST',
    body: { code },
    schema: demoAccessResponseSchema,
  });
}
