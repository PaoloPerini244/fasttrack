import {
  reservationDaySchema,
  reservationSchema,
  reservationsSummarySchema,
  type ReservationView,
} from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

// Página Reservados (Hito 13). Las reservas llegan por el bot sin que nadie toque el panel: la lista
// y los contadores se consultan cada 5 s, y solo con la pestaña del navegador visible (React Query
// no consulta en segundo plano salvo que se le pida).

const POLL_MS = 5_000;
const reservationsKey = ['reservations'] as const;

export function useReservations(view: ReservationView) {
  return useQuery({
    queryKey: [...reservationsKey, 'list', view],
    queryFn: () => apiRequest(`/reservations?view=${view}`, { schema: z.array(reservationSchema) }),
    refetchInterval: POLL_MS,
  });
}

export function useReservationsSummary(enabled: boolean) {
  return useQuery({
    queryKey: [...reservationsKey, 'summary'],
    queryFn: () => apiRequest('/reservations/summary', { schema: reservationsSummarySchema }),
    refetchInterval: POLL_MS,
    enabled,
  });
}

/** Días válidos para Extender o Reactivar (los mismos que ofrece el bot). */
export function useReservationDays(enabled: boolean) {
  return useQuery({
    queryKey: [...reservationsKey, 'days'],
    queryFn: () => apiRequest('/reservations/days', { schema: z.array(reservationDaySchema) }),
    enabled,
  });
}

export type ReservationAction =
  | { kind: 'pickup'; lines?: { productId: string; quantity: number }[] }
  | { kind: 'extend' | 'reactivate'; scheduledFor: string }
  | { kind: 'release'; reason: string };

export function useReservationAction(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ kind, ...body }: ReservationAction) =>
      apiRequest(`/reservations/${id}/${kind}`, {
        method: 'POST',
        body,
        schema: reservationSchema,
      }),
    // Retirado vende y Liberar devuelve stock: refresca también Stock y Pedidos.
    onSuccess: () =>
      Promise.all(
        [reservationsKey, ['stock'], ['orders']].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  });
}
