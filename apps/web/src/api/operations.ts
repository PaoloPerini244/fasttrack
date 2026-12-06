import {
  countSchema,
  countSummarySchema,
  lookupSchema,
  purchaseOrderSchema,
  purchaseOrderSummarySchema,
  receiptResultSchema,
  supplierReceiptSchema,
  stockSettingsSchema,
  type CountEntryInput,
  type CountInput,
  type PurchaseOrderInput,
  type PurchaseStatus,
  type ConfirmDraftData,
  type ReceiptInput,
  type StockSettings,
} from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

// Compras, recepciones e inventario físico. Cualquier cambio refresca también el stock.

const purchasesKey = ['purchases'] as const;
const countsKey = ['counts'] as const;

function useInvalidate(key: readonly string[]) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: key }),
      queryClient.invalidateQueries({ queryKey: ['stock'] }),
    ]);
}

/** Lee un código escaneado: GS1-128, código de barras, SKU, etiqueta de balanza o PLU. */
export const lookupCode = (code: string) =>
  apiRequest(`/catalog/lookup?${new URLSearchParams({ code }).toString()}`, {
    schema: lookupSchema,
  });

// ── Compras ──────────────────────────────────────────────────────────────────

export const usePurchaseOrders = (status?: PurchaseStatus) =>
  useQuery({
    queryKey: [...purchasesKey, 'list', status],
    queryFn: () =>
      apiRequest(`/purchases/orders${status ? `?status=${status}` : ''}`, {
        schema: z.array(purchaseOrderSummarySchema),
      }),
  });

export const usePurchaseOrder = (id: string | null) =>
  useQuery({
    queryKey: [...purchasesKey, 'detail', id],
    queryFn: () => apiRequest(`/purchases/orders/${id ?? ''}`, { schema: purchaseOrderSchema }),
    enabled: id !== null,
  });

export function useCreatePurchaseOrder() {
  const invalidate = useInvalidate(purchasesKey);
  return useMutation({
    mutationFn: (input: PurchaseOrderInput) =>
      apiRequest('/purchases/orders', { method: 'POST', body: input, schema: purchaseOrderSchema }),
    onSuccess: invalidate,
  });
}

export function useReceiveOrder(id: string) {
  const invalidate = useInvalidate(purchasesKey);
  return useMutation({
    mutationFn: (input: ReceiptInput) =>
      apiRequest(`/purchases/orders/${id}/receipts`, {
        method: 'POST',
        body: input,
        schema: receiptResultSchema,
      }),
    onSuccess: invalidate,
  });
}

export function useFinishOrder(id: string) {
  const invalidate = useInvalidate(purchasesKey);
  return useMutation({
    mutationFn: (action: 'close' | 'cancel') =>
      apiRequest(`/purchases/orders/${id}/${action}`, {
        method: 'POST',
        schema: purchaseOrderSchema,
      }),
    onSuccess: invalidate,
  });
}

// ── Inventario físico ────────────────────────────────────────────────────────

export const useCounts = () =>
  useQuery({
    queryKey: [...countsKey, 'list'],
    queryFn: () => apiRequest('/counts', { schema: z.array(countSummarySchema) }),
  });

export const useCount = (id: string | null) =>
  useQuery({
    queryKey: [...countsKey, 'detail', id],
    queryFn: () => apiRequest(`/counts/${id ?? ''}`, { schema: countSchema }),
    enabled: id !== null,
  });

export function useStartCount() {
  const invalidate = useInvalidate(countsKey);
  return useMutation({
    mutationFn: (input: CountInput) =>
      apiRequest('/counts', { method: 'POST', body: input, schema: countSchema }),
    onSuccess: invalidate,
  });
}

/** Lecturas, cierre, aprobación y anulación de un conteo: todas devuelven el conteo al día. */
export function useCountAction(id: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidate(countsKey);
  return useMutation({
    mutationFn: (
      action:
        | { kind: 'entry'; body: CountEntryInput }
        | { kind: 'submit' | 'cancel' }
        | { kind: 'approve'; idempotencyKey: string },
    ) =>
      apiRequest(`/counts/${id}/${action.kind === 'entry' ? 'entries' : action.kind}`, {
        method: 'POST',
        body:
          action.kind === 'entry'
            ? action.body
            : action.kind === 'approve'
              ? { idempotencyKey: action.idempotencyKey }
              : {},
        schema: countSchema,
      }),
    onSuccess: async (count) => {
      queryClient.setQueryData([...countsKey, 'detail', id], count);
      await invalidate();
    },
  });
}

// ── Umbrales ─────────────────────────────────────────────────────────────────

export const useStockSettings = () =>
  useQuery({
    queryKey: ['stock', 'settings'],
    queryFn: () => apiRequest('/stock/settings', { schema: stockSettingsSchema }),
  });

export function useSaveStockSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: StockSettings) =>
      apiRequest('/stock/settings', { method: 'PUT', body: input, schema: stockSettingsSchema }),
    onSuccess: (data) => queryClient.setQueryData(['stock', 'settings'], data),
  });
}

// Recepciones que llegaron por mensaje del proveedor (WhatsApp o Claude por MCP).
export const useSupplierDrafts = () =>
  useQuery({
    queryKey: [...purchasesKey, 'supplier-drafts'],
    queryFn: () =>
      apiRequest('/purchases/supplier-receipts?status=draft', {
        schema: z.array(supplierReceiptSchema),
      }),
  });

export function useResolveDraft() {
  const invalidate = useInvalidate(purchasesKey);
  return useMutation({
    mutationFn: ({ id, confirm }: { id: string; confirm?: ConfirmDraftData }) =>
      apiRequest(`/purchases/supplier-receipts/${id}/${confirm ? 'confirm' : 'discard'}`, {
        method: 'POST',
        ...(confirm ? { body: confirm } : {}),
      }),
    onSuccess: invalidate,
  });
}
