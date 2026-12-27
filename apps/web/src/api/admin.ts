import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AuditLogEntry, BalanceHold, FeeConfig, LedgerEntry, SettlementConfig, EventChangeRequest, SupportCase, SupportCaseStatus, EventItem, PayoutRecord, RefundRecord, OrganizerApplication, OrganizerApplicationStatus } from '@360events/shared';
import { api, ApiError } from './client';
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

export function useAdminRefunds(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'refunds'],
    queryFn: ({ signal }) => api<Page<RefundRecord>>('/admin/refunds?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

export function useAdminPayouts(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'payouts'],
    queryFn: ({ signal }) => api<Page<PayoutRecord>>('/admin/payouts?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

/** Money actions refresh every admin list, since a refund or payout also moves ledger and audit views. */
function useMoneyAction<TInput>(run: (input: TInput) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({ mutationFn: run, onSuccess: () => client.invalidateQueries({ queryKey: ['admin'] }) });
}

export const useDiscretionaryRefund = () =>
  useMoneyAction((i: { orderId: string; note: string; password: string; totpCode: string }) =>
    api<unknown>('/admin/refunds/discretionary', {
      method: 'POST',
      body: { orderId: i.orderId, reason: 'discretionary_support', note: i.note, password: i.password, totpCode: i.totpCode },
    }),
  );

export const useApprovePayout = () =>
  useMoneyAction((i: { id: string; password: string; totpCode: string }) =>
    api<unknown>(`/admin/payouts/${encodeURIComponent(i.id)}/approve`, {
      method: 'POST',
      body: { password: i.password, totpCode: i.totpCode },
    }),
  );

export const useHoldPayout = () =>
  useMoneyAction((i: { id: string; hold: boolean; reason: string; password: string; totpCode: string }) =>
    api<unknown>(`/admin/payouts/${encodeURIComponent(i.id)}/${i.hold ? 'hold' : 'release'}`, {
      method: 'POST',
      body: { reason: i.reason, password: i.password, totpCode: i.totpCode },
    }),
  );

export function useAdminHolds(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'holds'],
    queryFn: ({ signal }) => api<{ holds: BalanceHold[] }>('/admin/holds', { signal }),
    select: (data) => data.holds,
    enabled,
  });
}

export const usePlaceHold = () =>
  useMoneyAction((i: { scope: 'organizer' | 'event'; targetId: string; reason: string; password: string; totpCode: string }) =>
    api<unknown>('/admin/holds', {
      method: 'POST',
      body: {
        ...(i.scope === 'event' ? { eventId: i.targetId } : { organizerId: i.targetId }),
        reason: i.reason,
        password: i.password,
        totpCode: i.totpCode,
      },
    }),
  );

export const useReleaseHold = () =>
  useMoneyAction((i: { id: string; reason: string; password: string; totpCode: string }) =>
    api<unknown>(`/admin/holds/${encodeURIComponent(i.id)}/release`, {
      method: 'POST',
      body: { reason: i.reason, password: i.password, totpCode: i.totpCode },
    }),
  );

export function useAdminSupportCases(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'support'],
    queryFn: ({ signal }) => api<Page<SupportCase>>('/admin/support-cases?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

export const useUpdateSupportCase = () =>
  useMoneyAction((i: { id: string; status: SupportCaseStatus; adminNote: string }) =>
    api<unknown>(`/admin/support-cases/${encodeURIComponent(i.id)}`, { method: 'PATCH', body: { status: i.status, adminNote: i.adminNote } }),
  );

export interface SlaAlert {
  code: string;
  severity: 'warning' | 'critical';
  entityType: string;
  entityId: string;
  message: string;
  since: string;
}

export function useAlerts(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'alerts'],
    queryFn: ({ signal }) => api<{ alerts: SlaAlert[] }>('/admin/alerts', { signal }),
    select: (data) => data.alerts,
    enabled,
    refetchInterval: 60_000,
  });
}

export function useLedger(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'ledger'],
    queryFn: ({ signal }) => api<Page<LedgerEntry>>('/admin/ledger?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

export function useAuditLogs(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'audit'],
    queryFn: ({ signal }) => api<Page<AuditLogEntry>>('/admin/audit-logs?pageSize=100', { signal }),
    select: (data) => data.items,
    enabled,
  });
}

export function useFeeConfig(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'config', 'fees'],
    queryFn: ({ signal }) => api<{ current: FeeConfig; history: FeeConfig[] }>('/admin/config/fees', { signal }),
    select: (data) => data.current,
    enabled,
  });
}

export function useSettlementConfig(enabled: boolean) {
  return useQuery({
    queryKey: ['admin', 'config', 'settlement'],
    queryFn: ({ signal }) => api<{ current: SettlementConfig; history: SettlementConfig[] }>('/admin/config/settlement', { signal }),
    select: (data) => data.current,
    enabled,
  });
}

export const useSaveFeeConfig = () =>
  useMoneyAction((i: { percentageBasisPoints: number; fixedKobo: number; password: string; totpCode: string }) =>
    api<unknown>('/admin/config/fees', { method: 'POST', body: i }),
  );

export const useSaveSettlementConfig = () =>
  useMoneyAction(
    (i: { daysBeforeEvent: number; preEventCapPercent: number; postEventReserveHours: number; minimumPayoutKobo: number; password: string; totpCode: string }) =>
      api<unknown>('/admin/config/settlement', { method: 'POST', body: i }),
  );

export function useApplicationDocument() {
  return useMutation({
    mutationFn: async (id: string): Promise<string> => {
      const { documentUrl } = await api<{ documentUrl?: string }>(`/admin/organizer-applications/${encodeURIComponent(id)}`);
      if (documentUrl === undefined) throw new ApiError(404, 'NO_DOCUMENT', 'This application has no document.');
      return documentUrl;
    },
  });
}
