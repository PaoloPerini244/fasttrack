import { orderDetailSchema, orderSummarySchema } from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

// Pedidos del bot: comprobantes, estados y entrega. Entregar mueve stock: refresca también el stock.

const ordersKey = ['orders'] as const;

export function useOrders(view: 'open' | 'closed') {
  return useQuery({
    queryKey: [...ordersKey, 'list', view],
    queryFn: () => apiRequest(`/orders?view=${view}`, { schema: z.array(orderSummarySchema) }),
    // Los comprobantes llegan por WhatsApp sin que nadie toque el panel.
    refetchInterval: 30_000,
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
  | { kind: 'approve' | 'reject'; receiptId: string; reason?: string }
  | { kind: 'prepare' | 'dispatch' | 'deliver' }
  | { kind: 'cancel'; reason: string };

export function useOrderAction(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (action: OrderAction) => {
      const path =
        action.kind === 'approve' || action.kind === 'reject'
          ? `/orders/${id}/receipts/${action.receiptId}/${action.kind}`
          : `/orders/${id}/${action.kind}`;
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
