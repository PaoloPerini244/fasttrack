import { orderDetailSchema, orderSummarySchema } from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';
import { useUserActive } from './idle.js';

// Pedidos del bot: pago, estados y entrega. Entregar mueve stock: refresca también el stock.

const ordersKey = ['orders'] as const;

export function useOrders(view: 'open' | 'closed') {
  const active = useUserActive();
  return useQuery({
    queryKey: [...ordersKey, 'list', view],
    queryFn: () => apiRequest(`/orders?view=${view}`, { schema: z.array(orderSummarySchema) }),
    // Los pedidos nuevos llegan por el chat sin que nadie toque el panel; tras 10 min sin uso se
    // frena para que Render y Neon puedan dormir (al volver a la pestaña se pone al día).
    refetchInterval: active ? 30_000 : false,
  });
}

export function useOrder(id: string | null) {
  return useQuery({
    queryKey: [...ordersKey, 'detail', id],
    queryFn: () => apiRequest(`/orders/${id ?? ''}`, { schema: orderDetailSchema }),
    enabled: id !== null,
  });
}

export type OrderAction =
  { kind: 'paid' | 'prepare' | 'dispatch' | 'deliver' } | { kind: 'cancel'; reason: string };

export function useOrderAction(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: OrderAction) => {
      const path = `/orders/${id}/${action.kind}`;
      const reason = 'reason' in action ? action.reason : undefined;
      return apiRequest(path, {
        method: 'POST',
        body: reason ? { reason } : {},
        schema: orderDetailSchema,
      });
    },
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ordersKey }),
        queryClient.invalidateQueries({ queryKey: ['stock'] }),
      ]),
  });
}
