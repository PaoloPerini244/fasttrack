import {
  brandSchema,
  categorySchema,
  importResultSchema,
  priceListSchema,
  priceSchema,
  productBarcodeSchema,
  productDetailSchema,
  productPageSchema,
  productSchema,
  productSynonymSchema,
  supplierSchema,
  type BarcodeInput,
  type CategoryInput,
  type NamedInput,
  type PriceInput,
  type PriceListInput,
  type ProductInput,
  type ProductQuery,
  type SupplierInput,
  type ProductBranchSettingsInput,
  type SupplierProductInput,
} from '@fasttrack/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

const catalogKey = ['catalog'] as const;
const listKey = (kind: string) => [...catalogKey, kind] as const;
const productKey = (id: string) => [...catalogKey, 'product', id] as const;

/** Tras cualquier cambio del catálogo se refresca todo lo del catálogo (listas chicas, una página). */
function useInvalidateCatalog() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: catalogKey });
}

export const useCategories = () =>
  useQuery({
    queryKey: listKey('categories'),
    queryFn: () => apiRequest('/catalog/categories', { schema: z.array(categorySchema) }),
  });
export const useBrands = () =>
  useQuery({
    queryKey: listKey('brands'),
    queryFn: () => apiRequest('/catalog/brands', { schema: z.array(brandSchema) }),
  });
export const useSuppliers = () =>
  useQuery({
    queryKey: listKey('suppliers'),
    queryFn: () => apiRequest('/catalog/suppliers', { schema: z.array(supplierSchema) }),
  });
export const usePriceLists = () =>
  useQuery({
    queryKey: listKey('price-lists'),
    queryFn: () => apiRequest('/catalog/price-lists', { schema: z.array(priceListSchema) }),
  });

/** Alta o edición de una entidad simple del catálogo (`/catalog/<path>`). */
function useSaveNamed<I, T>(path: string, schema: z.ZodType<T>) {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & I) =>
      id
        ? apiRequest(`/catalog/${path}/${id}`, { method: 'PATCH', body: input, schema })
        : apiRequest(`/catalog/${path}`, { method: 'POST', body: input, schema }),
    onSuccess: invalidate,
  });
}
export const useSaveCategory = () =>
  useSaveNamed<CategoryInput, unknown>('categories', categorySchema);
export const useSaveBrand = () => useSaveNamed<NamedInput, unknown>('brands', brandSchema);
export const useSaveSupplier = () =>
  useSaveNamed<SupplierInput, unknown>('suppliers', supplierSchema);
export const useSavePriceList = () =>
  useSaveNamed<PriceListInput, unknown>('price-lists', priceListSchema);

export const useProducts = (query: ProductQuery) =>
  useQuery({
    queryKey: [...listKey('products'), query],
    queryFn: () => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== '') params.set(k, String(v));
      }
      return apiRequest(`/catalog/products?${params.toString()}`, { schema: productPageSchema });
    },
    placeholderData: keepPreviousData,
  });

export const useProduct = (id: string | null) =>
  useQuery({
    queryKey: productKey(id ?? ''),
    queryFn: () => apiRequest(`/catalog/products/${id ?? ''}`, { schema: productDetailSchema }),
    enabled: id !== null,
  });

export function useSaveProduct() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & ProductInput) =>
      id
        ? apiRequest(`/catalog/products/${id}`, {
            method: 'PATCH',
            body: input,
            schema: productSchema,
          })
        : apiRequest('/catalog/products', { method: 'POST', body: input, schema: productSchema }),
    onSuccess: invalidate,
  });
}

/** Cambios dentro de la ficha de un producto: códigos, sinónimos, precios y proveedores. */
export function useProductChanges(productId: string) {
  const invalidate = useInvalidateCatalog();
  const base = `/catalog/products/${productId}`;
  const opts = { onSuccess: invalidate };
  return {
    addBarcode: useMutation({
      mutationFn: (input: BarcodeInput) =>
        apiRequest(`${base}/barcodes`, {
          method: 'POST',
          body: input,
          schema: productBarcodeSchema,
        }),
      ...opts,
    }),
    removeBarcode: useMutation({
      mutationFn: (id: string) => apiRequest(`/catalog/barcodes/${id}`, { method: 'DELETE' }),
      ...opts,
    }),
    addSynonym: useMutation({
      mutationFn: (term: string) =>
        apiRequest(`${base}/synonyms`, {
          method: 'POST',
          body: { term },
          schema: productSynonymSchema,
        }),
      ...opts,
    }),
    removeSynonym: useMutation({
      mutationFn: (id: string) => apiRequest(`/catalog/synonyms/${id}`, { method: 'DELETE' }),
      ...opts,
    }),
    setPrice: useMutation({
      mutationFn: (input: PriceInput) =>
        apiRequest(`${base}/prices`, { method: 'POST', body: input, schema: priceSchema }),
      ...opts,
    }),
    setSupplier: useMutation({
      mutationFn: ({ supplierId, ...input }: { supplierId: string } & SupplierProductInput) =>
        apiRequest(`${base}/suppliers/${supplierId}`, { method: 'PUT', body: input }),
      ...opts,
    }),
    setPreferredSupplier: useMutation({
      mutationFn: (supplierId: string) =>
        apiRequest(`${base}/suppliers/${supplierId}/preferred`, { method: 'PUT' }),
      ...opts,
    }),
    saveBranchSettings: useMutation({
      mutationFn: ({ branchId, ...input }: { branchId: string } & ProductBranchSettingsInput) =>
        apiRequest(`/stock/products/${productId}/settings/${branchId}`, {
          method: 'PUT',
          body: input,
        }),
      ...opts,
    }),
    removeSupplier: useMutation({
      mutationFn: (supplierId: string) =>
        apiRequest(`${base}/suppliers/${supplierId}`, { method: 'DELETE' }),
      ...opts,
    }),
  };
}

export function useImportCatalog() {
  const invalidate = useInvalidateCatalog();
  return useMutation({
    mutationFn: (csv: string) =>
      apiRequest('/catalog/import', { method: 'POST', body: { csv }, schema: importResultSchema }),
    onSuccess: invalidate,
  });
}
