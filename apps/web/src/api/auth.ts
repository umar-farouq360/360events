import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LoginInput, OtpRequestInput, OtpVerifyInput, PasswordResetInput, PublicUser, RegisterInput } from '@360events/shared';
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
    mutationFn: (body: LoginInput) =>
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

export function useRegister() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: RegisterInput) => api<{ user: PublicUser }>('/auth/register', { method: 'POST', body }),
    onSuccess: ({ user }) => client.setQueryData(ME, user),
  });
}

export function useRequestOtp() {
  return useMutation({ mutationFn: (body: OtpRequestInput) => api<{ ok: true }>('/auth/otp/request', { method: 'POST', body }) });
}

export function useVerifyOtp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: OtpVerifyInput) => api<{ ok: true }>('/auth/otp/verify', { method: 'POST', body }),
    // The server now marks the email verified, so reload who is signed in.
    onSuccess: () => client.invalidateQueries({ queryKey: ME }),
  });
}

export function useResetPassword() {
  return useMutation({ mutationFn: (body: PasswordResetInput) => api<{ ok: true }>('/auth/password/reset', { method: 'POST', body }) });
}

export function useSetupTotp() {
  return useMutation({
    mutationFn: (body: { password: string }) =>
      api<{ secret: string; otpauthUrl: string }>('/auth/totp/setup', { method: 'POST', body }),
  });
}

export function useEnableTotp() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { code: string }) => api<{ user: PublicUser }>('/auth/totp/enable', { method: 'POST', body }),
    onSuccess: ({ user }) => client.setQueryData(ME, user),
  });
}
