import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { EventChangeRequest, EventItem, OrganizerApplication, OrganizerApplicationStatus } from '@360events/shared';
import { api } from './client';
import type { Page } from './events';

export function useOrganizerApplications(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'applications'],
    queryFn: ({ signal }) => api<Page<OrganizerApplication>>('/admin/organizer-applications?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

export function useReviewApplication() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; decision: Exclude<OrganizerApplicationStatus, 'submitted' | 'under_review'>; note: string }) =>
      api<{ application: OrganizerApplication }>(`/admin/organizer-applications/${encodeURIComponent(input.id)}/review`, {
        method: 'POST',
        body: { decision: input.decision, note: input.note },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['admin', 'applications'] }),
  });
}

const eventPath = (id: string): string => `/admin/events/${encodeURIComponent(id)}`;

export function useAdminEvents(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'events'],
    queryFn: ({ signal }) => api<Page<EventItem>>('/admin/events?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

export function usePendingChangeRequests(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'change-requests'],
    queryFn: ({ signal }) => api<Page<EventChangeRequest>>('/admin/change-requests?status=pending&pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

/** Moderation changes what the public sees, so every action refreshes the admin lists and the marketplace. */
function useModeration<TInput>(run: (input: TInput) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['admin'] }),
        client.invalidateQueries({ queryKey: ['events'] }),
      ]);
    },
  });
}

export interface StepUp {
  password: string;
  totpCode: string;
  reason: string;
}

export const useReviewEvent = () =>
  useModeration((i: { id: string; decision: 'approved' | 'changes_requested' | 'rejected'; note: string }) =>
    api<unknown>(`${eventPath(i.id)}/review`, { method: 'POST', body: { decision: i.decision, note: i.note } }),
  );

export const useReviewReschedule = () =>
  useModeration((i: { eventId: string; requestId: string; approve: boolean; note: string }) =>
    api<unknown>(`${eventPath(i.eventId)}/reschedules/${encodeURIComponent(i.requestId)}/review`, {
      method: 'POST',
      body: { approve: i.approve, note: i.note },
    }),
  );

export const useEventStepUpAction = () =>
  useModeration((i: { id: string; action: 'suspend' | 'reinstate' | 'cancel'; stepUp: StepUp }) =>
    api<unknown>(`${eventPath(i.id)}/${i.action}`, { method: 'POST', body: i.stepUp }),
  );

export const useApproveCancellation = () =>
  useModeration((i: { eventId: string; requestId: string; stepUp: StepUp }) =>
    api<unknown>(`${eventPath(i.eventId)}/cancellations/${encodeURIComponent(i.requestId)}/approve`, { method: 'POST', body: i.stepUp }),
  );
