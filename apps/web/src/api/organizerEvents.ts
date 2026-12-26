import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateEventInput, EventItem, RescheduleRequestInput } from '@360events/shared';
import { api } from './client';

const idPath = (id: string): string => `/organizer/events/${encodeURIComponent(id)}`;

export function useMyEvents(enabled: boolean) {
  return useQuery({
    queryKey: ['organizer', 'events'],
    queryFn: ({ signal }) => api<{ events: EventItem[] }>('/organizer/events', { signal }),
    select: (data) => data.events,
    enabled,
  });
}

/** Every organizer action changes an event, so each one refreshes the organizer list and the public marketplace. */
function useEventAction<TInput>(run: (input: TInput) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['organizer', 'events'] }),
        client.invalidateQueries({ queryKey: ['events'] }),
      ]);
    },
  });
}

export const useCreateEvent = () =>
  useEventAction((body: CreateEventInput) => api<{ event: EventItem }>('/organizer/events', { method: 'POST', body }));

export const useEditEvent = () =>
  useEventAction((input: { id: string; description: string; faq: string }) =>
    api<{ event: EventItem }>(idPath(input.id), { method: 'PATCH', body: { description: input.description, faq: input.faq } }),
  );

export const useSubmitEvent = () => useEventAction((id: string) => api<unknown>(`${idPath(id)}/submit`, { method: 'POST' }));

export const usePublishEvent = () => useEventAction((id: string) => api<unknown>(`${idPath(id)}/publish`, { method: 'POST' }));

/** Events with no sales cancel at once; events with sales go to an admin as a request. */
export const useCancelEvent = () =>
  useEventAction((input: { id: string; reason: string; hasSales: boolean }) =>
    api<unknown>(`${idPath(input.id)}/${input.hasSales ? 'cancellation-request' : 'cancel'}`, {
      method: 'POST',
      body: { reason: input.reason },
    }),
  );

export const useRescheduleEvent = () =>
  useEventAction((input: { id: string; body: RescheduleRequestInput }) =>
    api<unknown>(`${idPath(input.id)}/reschedule-request`, { method: 'POST', body: input.body }),
  );
