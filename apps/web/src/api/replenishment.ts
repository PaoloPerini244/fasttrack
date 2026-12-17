import {
  replenishmentItemSchema,
  replenishmentOrderSchema,
  replenishmentSettingsSchema,
  type ReplenishmentSettingsData,
} from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

const key = ['replenishment'] as const;

function useInvalidate() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: key });
}

export const useReplenishmentSettings = () =>
  useQuery({
    queryKey: [...key, 'settings'],
    queryFn: () => apiRequest('/replenishment/settings', { schema: replenishmentSettingsSchema }),
  });

export const useReplenishmentItems = () =>
  useQuery({
    queryKey: [...key, 'items'],
    queryFn: () => apiRequest('/replenishment/items', { schema: z.array(replenishmentItemSchema) }),
  });

export const useReplenishmentOrders = () =>
  useQuery({
    queryKey: [...key, 'orders'],
    queryFn: () =>
      apiRequest('/replenishment/orders', { schema: z.array(replenishmentOrderSchema) }),
  });

export function useSaveReplenishmentSettings() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: (body: ReplenishmentSettingsData) =>
      apiRequest('/replenishment/settings', {
        method: 'PUT',
        body,
        schema: replenishmentSettingsSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useExcludeItem() {
  const invalidate = useInvalidate();
  return useMutation({
    mutationFn: ({ id, excluded }: { id: string; excluded: boolean }) =>
      apiRequest(`/replenishment/items/${id}/exclude`, { method: 'POST', body: { excluded } }),
    onSuccess: invalidate,
  });
}
