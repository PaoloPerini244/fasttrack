import {
  balancePageSchema,
  kardexEntrySchema,
  operationResultSchema,
  transferSchema,
  type BalanceQuery,
  type KardexQuery,
  type MovementInput,
  type ReverseInput,
  type TransferInput,
  type TransferReceiveInput,
} from '@fasttrack/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

const stockKey = ['stock'] as const;

const stockLocationSchema = z.object({
  id: z.uuid(),
  branchId: z.uuid(),
  branchName: z.string(),
  name: z.string(),
  allowNegativeStock: z.boolean(),
  /** Puede operar en ella (si está atado a una sucursal, solo las de la suya). */
  own: z.boolean(),
});
export type StockLocation = z.infer<typeof stockLocationSchema>;

function toParams(query: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '' && v !== null) params.set(k, String(v));
  }
  return params.toString();
}

/** Tras cualquier operación de stock se refrescan saldos, kardex y transferencias. */
function useInvalidateStock() {
  const queryClient = useQueryClient();
  // El catálogo muestra el disponible: un movimiento también lo cambia.
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: stockKey }),
      queryClient.invalidateQueries({ queryKey: ['catalog'] }),
    ]);
}

export const useStockLocations = () =>
  useQuery({
    queryKey: [...stockKey, 'locations'],
    queryFn: () => apiRequest('/stock/locations', { schema: z.array(stockLocationSchema) }),
  });

export const useBalances = (query: BalanceQuery) =>
  useQuery({
    queryKey: [...stockKey, 'balances', query],
    queryFn: () => apiRequest(`/stock/balances?${toParams(query)}`, { schema: balancePageSchema }),
    placeholderData: keepPreviousData,
  });

export const useKardex = (productId: string | undefined, query: KardexQuery) =>
  useQuery({
    queryKey: [...stockKey, 'kardex', productId, query],
    queryFn: () =>
      apiRequest(`/stock/products/${productId ?? ''}/kardex?${toParams(query)}`, {
        schema: z.array(kardexEntrySchema),
      }),
    enabled: productId !== undefined,
  });

export const useTransfers = () =>
  useQuery({
    queryKey: [...stockKey, 'transfers'],
    queryFn: () => apiRequest('/stock/transfers', { schema: z.array(transferSchema) }),
  });

export function useRecordMovement() {
  const invalidate = useInvalidateStock();
  return useMutation({
    mutationFn: (input: MovementInput) =>
      apiRequest('/stock/movements', {
        method: 'POST',
        body: input,
        schema: operationResultSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useSendTransfer() {
  const invalidate = useInvalidateStock();
  return useMutation({
    mutationFn: (input: TransferInput) =>
      apiRequest('/stock/transfers', {
        method: 'POST',
        body: input,
        schema: operationResultSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useReceiveTransfer() {
  const invalidate = useInvalidateStock();
  return useMutation({
    mutationFn: ({ id, ...input }: TransferReceiveInput & { id: string }) =>
      apiRequest(`/stock/transfers/${id}/receive`, {
        method: 'POST',
        body: input,
        schema: operationResultSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useReverseOperation() {
  const invalidate = useInvalidateStock();
  return useMutation({
    mutationFn: ({ operationId, ...input }: ReverseInput & { operationId: string }) =>
      apiRequest(`/stock/operations/${operationId}/reverse`, {
        method: 'POST',
        body: input,
        schema: operationResultSchema,
      }),
    onSuccess: invalidate,
  });
}

/** Clave de idempotencia nueva: una por formulario abierto, así un doble clic no duplica. */
export const newIdempotencyKey = () => crypto.randomUUID();
