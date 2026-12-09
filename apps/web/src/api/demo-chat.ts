import {
  DEMO_CATALOG_PATH,
  DEMO_CHAT_PATH,
  demoCatalogResponseSchema,
  demoChatResponseSchema,
  type DemoCatalogQuery,
  type DemoChatRequest,
} from '@fasttrack/shared';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { apiRequest } from './client.js';

/** Catálogo del chat (sin stock); se pide solo con el catálogo abierto. */
export function useDemoCatalog(query: DemoCatalogQuery, enabled: boolean) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query) as [string, string | number | undefined][])
    if (v !== undefined && v !== '') params.set(k, String(v));
  return useQuery({
    queryKey: ['demo-catalog', params.toString()],
    queryFn: () =>
      apiRequest(`${DEMO_CATALOG_PATH.replace(/^\/v1/, '')}?${params.toString()}`, {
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
      apiRequest(DEMO_CHAT_PATH.replace(/^\/v1/, ''), {
        method: 'POST',
        body,
        schema: demoChatResponseSchema,
      }),
  });
}
