import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrganizerApplication, OrganizerApplicationInput } from '@360events/shared';
import { api } from './client';

export interface Bank {
  name: string;
  code: string;
}

export function useBanks() {
  return useQuery({
    queryKey: ['organizer', 'banks'],
    queryFn: ({ signal }) => api<{ banks: Bank[] }>('/banks', { signal }),
    select: (data) => data.banks,
    staleTime: 60 * 60_000,
  });
}

export function useResolveNuban() {
  return useMutation({
    mutationFn: (body: { bankCode: string; accountNumber: string }) =>
      api<{ accountName: string; accountNumber: string }>('/organizer/nuban/resolve', { method: 'POST', body }),
  });
}

export function useMyApplication(enabled: boolean) {
  return useQuery({
    queryKey: ['organizer', 'application'],
    queryFn: ({ signal }) => api<{ application: OrganizerApplication | null }>('/organizer/application', { signal }),
    select: (data) => data.application,
    enabled,
  });
}

export function useSubmitApplication() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: OrganizerApplicationInput) =>
      api<{ application: OrganizerApplication }>('/organizer/application', { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['organizer', 'application'] }),
  });
}
