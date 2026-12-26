import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EventFinancials, PayoutRecord, ScannerPin } from '@360events/shared';
import { api } from './client';

export function useMyPayouts(enabled: boolean) {
  return useQuery({
    queryKey: ['organizer', 'payouts'],
    queryFn: ({ signal }) => api<{ payouts: PayoutRecord[] }>('/organizer/payouts', { signal }),
    select: (data) => data.payouts,
    enabled,
  });
}

/** One request per event; totals come from the ledger on the server, never from re-adding orders here. */
export function useEventFinancials(eventIds: string[]) {
  return useQueries({
    queries: eventIds.map((id) => ({
      queryKey: ['organizer', 'finance', id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api<{ financials: EventFinancials }>(`/organizer/events/${encodeURIComponent(id)}/finance`, { signal }),
      select: (data: { financials: EventFinancials }) => data.financials,
    })),
  });
}

export function useScannerPins(eventId: string | undefined) {
  return useQuery({
    queryKey: ['organizer', 'pins', eventId],
    queryFn: ({ signal }) => api<{ pins: ScannerPin[] }>(`/organizer/events/${encodeURIComponent(eventId ?? '')}/scanner-pins`, { signal }),
    select: (data) => data.pins,
    enabled: eventId !== undefined,
  });
}

export function useCreatePin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventId: string; label: string; hoursValid: number }) =>
      api<{ pin: string; scannerPin: ScannerPin }>(`/organizer/events/${encodeURIComponent(input.eventId)}/scanner-pins`, {
        method: 'POST',
        body: { label: input.label, hoursValid: input.hoursValid },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['organizer', 'pins'] }),
  });
}

export function useRevokePin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { eventId: string; pinId: string }) =>
      api<unknown>(`/organizer/events/${encodeURIComponent(input.eventId)}/scanner-pins/${encodeURIComponent(input.pinId)}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['organizer', 'pins'] }),
  });
}
