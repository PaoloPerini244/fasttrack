import {
  branchSchema,
  locationSchema,
  userSchema,
  type BranchInput,
  type CreateUserInput,
  type LocationInput,
  type UpdateUserInput,
} from '@fasttrack/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiRequest } from './client.js';

const usersKey = ['users'] as const;
const branchesKey = ['branches'] as const;
const locationsKey = (branchId: string) => ['branches', branchId, 'locations'] as const;

export const useUsers = () =>
  useQuery({
    queryKey: usersKey,
    queryFn: () => apiRequest('/users', { schema: z.array(userSchema) }),
  });

export function useSaveUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & (CreateUserInput | UpdateUserInput)) =>
      id
        ? apiRequest(`/users/${id}`, { method: 'PATCH', body: input, schema: userSchema })
        : apiRequest('/users', { method: 'POST', body: input, schema: userSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: usersKey }),
  });
}

export const useBranches = () =>
  useQuery({
    queryKey: branchesKey,
    queryFn: () => apiRequest('/branches', { schema: z.array(branchSchema) }),
  });

export function useSaveBranch() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & BranchInput) =>
      id
        ? apiRequest(`/branches/${id}`, { method: 'PATCH', body: input, schema: branchSchema })
        : apiRequest('/branches', { method: 'POST', body: input, schema: branchSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: branchesKey }),
  });
}

export const useLocations = (branchId: string) =>
  useQuery({
    queryKey: locationsKey(branchId),
    queryFn: () =>
      apiRequest(`/branches/${branchId}/locations`, { schema: z.array(locationSchema) }),
  });

export function useSaveLocation(branchId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: { id?: string } & LocationInput) =>
      id
        ? apiRequest(`/locations/${id}`, { method: 'PATCH', body: input, schema: locationSchema })
        : apiRequest(`/branches/${branchId}/locations`, {
            method: 'POST',
            body: input,
            schema: locationSchema,
          }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: locationsKey(branchId) }),
  });
}
