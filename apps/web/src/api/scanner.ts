import { useMutation } from '@tanstack/react-query';
import type { ScannerAuthInput } from '@360events/shared';
import { api } from './client';

export interface ScannerSession {
  token: string;
  expiresAt: string;
  event: { id: string; title: string; startAt: string; venue: string; timezone: string };
}

export interface CheckInResult {
  ticketId: string;
  holderName: string;
  tierName: string;
  checkedInAt: string;
}

export const useScannerLogin = () =>
  useMutation({ mutationFn: (body: ScannerAuthInput) => api<ScannerSession>('/scanner/auth', { method: 'POST', body }) });

export const useCheckIn = () =>
  useMutation({
    mutationFn: (input: { token: string; code: string }) =>
      api<CheckInResult>('/scanner/check-in', { method: 'POST', body: { code: input.code }, bearer: input.token }),
  });
