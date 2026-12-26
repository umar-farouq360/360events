import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { EventItem } from '@360events/shared';
import { api } from './client';

export interface EventFilters {
  q?: string;
  category?: EventItem['category'];
  city?: EventItem['city'];
  page?: number;
  pageSize?: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function usePublicEvents(filters: EventFilters = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  const search = params.toString();
  return useQuery({
    queryKey: ['events', 'public', search],
    queryFn: ({ signal }) => api<Page<EventItem>>(`/events?${search}`, { signal }),
    placeholderData: keepPreviousData,
  });
}

export function usePublicEvent(idOrSlug: string | undefined) {
  return useQuery({
    queryKey: ['events', 'detail', idOrSlug],
    queryFn: ({ signal }) => api<{ event: EventItem }>(`/events/${encodeURIComponent(idOrSlug ?? '')}`, { signal }),
    enabled: idOrSlug !== undefined,
    select: (data) => data.event,
  });
}
