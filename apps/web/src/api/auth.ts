import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { loginSchema, PublicUser } from '@360events/shared';
import { api, ApiError } from './client';

const ME = ['auth', 'me'] as const;

/** `null` means signed out; errors are reserved for real failures. */
export function useCurrentUser() {
  return useQuery({
    queryKey: ME,
    queryFn: async ({ signal }): Promise<PublicUser | null> => {
      try {
        return (await api<{ user: PublicUser }>('/auth/me', { signal })).user;
      } catch (error: unknown) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
  });
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: (typeof loginSchema)['_output']) =>
      api<{ user: PublicUser }>('/auth/login', { method: 'POST', body }),
    onSuccess: ({ user }) => client.setQueryData(ME, user),
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ ok: true }>('/auth/logout', { method: 'POST' }),
    // Drop every cached response so the next person on this browser sees none of it.
    onSuccess: () => {
      client.clear();
      client.setQueryData(ME, null);
    },
  });
}
