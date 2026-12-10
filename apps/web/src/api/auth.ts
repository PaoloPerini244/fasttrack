import {
  meSchema,
  type LoginInput,
  type Me,
  type Permission,
  type SignupInput,
} from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiRequest } from './client.js';

export const meKey = ['me'] as const;

/** La sesión actual; `null` si no hay (401). */
export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: async (): Promise<Me | null> => {
      try {
        return await apiRequest('/auth/me', { schema: meSchema });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    retry: false,
    staleTime: 60_000,
  });
}

export function useCan(permission: Permission): boolean {
  return useMe().data?.permissions.includes(permission) ?? false;
}

export function useLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) =>
      apiRequest('/auth/login', { method: 'POST', body: input, schema: meSchema }),
    onSuccess: (me) => {
      queryClient.setQueryData(meKey, me);
    },
  });
}

/** Crear cuenta en la demo con un código de invitación para cuentas. */
export function useSignup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SignupInput) =>
      apiRequest('/auth/signup', { method: 'POST', body: input, schema: meSchema }),
    onSuccess: (me) => {
      queryClient.setQueryData(meKey, me);
    },
  });
}

/** Demo pública: entra como el usuario de solo lectura, sin contraseña. */
export const DEMO_MODE = import.meta.env.VITE_DEMO === 'true';

export function useDemoLogin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequest('/auth/demo', { method: 'POST', body: {}, schema: meSchema }),
    onSuccess: (me) => {
      queryClient.setQueryData(meKey, me);
    },
  });
}

export function useLogout() {
  return useMutation({
    mutationFn: () => apiRequest('/auth/logout', { method: 'POST' }),
  });
}
