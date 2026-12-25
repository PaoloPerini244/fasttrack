import {
  posCredentialsSchema,
  posIntegrationSchema,
  type PosIntegrationInput,
} from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

const integrationsKey = ['integrations'] as const;

export const useIntegrations = () =>
  useQuery({
    queryKey: integrationsKey,
    queryFn: () => apiRequest('/integrations', { schema: z.array(posIntegrationSchema) }),
  });

export function useCreateIntegration() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: PosIntegrationInput) =>
      apiRequest('/integrations', { method: 'POST', body: input, schema: posCredentialsSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: integrationsKey }),
  });
}

/** Rotar la clave o el secreto de firma (devuelven el nuevo una sola vez) o revocar. */
export function useIntegrationAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      action,
    }: {
      id: string;
      action: 'rotate-key' | 'rotate-secret' | 'revoke';
    }) =>
      action === 'revoke'
        ? apiRequest(`/integrations/${id}/revoke`, {
            method: 'POST',
            body: {},
            schema: posIntegrationSchema,
          }).then((integration) => ({ integration }))
        : apiRequest(`/integrations/${id}/${action}`, {
            method: 'POST',
            body: {},
            schema: posCredentialsSchema,
          }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: integrationsKey }),
  });
}
