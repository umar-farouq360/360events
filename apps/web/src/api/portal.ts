import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateSupportCaseInput, SupportCase, TicketView } from '@360events/shared';
import { api } from './client';
import { useMyOrders } from './orders';

export { useMyOrders };

export function useMyTickets() {
  return useQuery({
    queryKey: ['tickets', 'mine'],
    queryFn: ({ signal }) => api<{ tickets: TicketView[] }>('/tickets', { signal }),
    select: (data) => data.tickets,
  });
}

export function useSupportCases() {
  return useQuery({
    queryKey: ['support', 'mine'],
    queryFn: ({ signal }) => api<{ cases: SupportCase[] }>('/support/cases', { signal }),
    select: (data) => data.cases,
  });
}

export function useCreateSupportCase() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSupportCaseInput) => api<{ case: SupportCase }>('/support/cases', { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['support'] }),
  });
}

export function useClaimRescheduleRefund() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) => api<unknown>(`/orders/${encodeURIComponent(orderId)}/reschedule-refund`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['orders'] }),
  });
}

export function useDeleteAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => api<{ ok: true }>('/auth/account/delete', { method: 'POST', body: { password } }),
    onSuccess: () => {
      client.clear();
      client.setQueryData(['auth', 'me'], null);
    },
  });
}
