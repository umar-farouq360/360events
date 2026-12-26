import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OrganizerApplication, OrganizerApplicationStatus } from '@360events/shared';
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
