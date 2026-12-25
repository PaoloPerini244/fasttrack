import {
  DEMO_BUSINESS_VIEW_PATH,
  DEMO_CATALOG_PATH,
  DEMO_CHAT_PATH,
  demoBusinessViewSchema,
  demoCatalogResponseSchema,
  demoChatResponseSchema,
  type DemoCatalogQuery,
  type DemoChatRequest,
} from '@fasttrack/shared';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { apiRequest } from './client.js';
import { useUserActive } from './idle.js';
import { demoCodeHeaders, onDemoCodeError } from './demo-access.js';

/** Pedido de la demo con el código de invitación; si lo rechazan, vuelve la tarjeta de acceso. */
function demoRequest<T>(path: string, options: Parameters<typeof apiRequest<T>>[1]): Promise<T> {
  return apiRequest(path, { ...options, headers: demoCodeHeaders() }).catch((error: unknown) => {
    onDemoCodeError(error);
    throw error;
  });
}

/** Catálogo del chat (sin stock); se pide solo con el catálogo abierto. */
export function useDemoCatalog(query: DemoCatalogQuery, enabled: boolean) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query) as [string, string | number | undefined][])
    if (v !== undefined && v !== '') params.set(k, String(v));
  return useQuery({
    queryKey: ['demo-catalog', params.toString()],
    queryFn: () =>
      demoRequest(`${DEMO_CATALOG_PATH.replace(/^\/v1/, '')}?${params.toString()}`, {
        schema: demoCatalogResponseSchema,
      }),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

export function useDemoChat() {
  return useMutation({
    mutationFn: (body: DemoChatRequest) =>
      demoRequest(DEMO_CHAT_PATH.replace(/^\/v1/, ''), {
        method: 'POST',
        body,
        schema: demoChatResponseSchema,
      }),
  });
}

export const DEMO_BUSINESS_VIEW_KEY = ['demo-business-view'] as const;

/**
 * El lado del negocio de la vista doble: los pedidos de esta sesión y su stock, cada 3 s (se frena
 * tras 10 min sin tocar la pantalla).
 */
export function useDemoBusinessView(sessionId: string) {
  const active = useUserActive();
  return useQuery({
    queryKey: [...DEMO_BUSINESS_VIEW_KEY, sessionId],
    queryFn: () =>
      demoRequest(
        `${DEMO_BUSINESS_VIEW_PATH.replace(/^\/v1/, '')}?sessionId=${encodeURIComponent(sessionId)}`,
        { schema: demoBusinessViewSchema },
      ),
    refetchInterval: active ? 3_000 : false,
  });
}
