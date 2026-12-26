import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Sliders,
  BookOpen,
  FileText,
  Users,
  CalendarCheck,
  Wallet,
  RotateCcw,
} from 'lucide-react';
import { usePlatform } from '../services/platformStore';
import { useCurrentUser } from '../api/auth';
import { errorText } from '../api/client';
import {
  useAdminEvents,
  useApproveCancellation,
  useEventStepUpAction,
  useOrganizerApplications,
  usePendingChangeRequests,
  useReviewApplication,
  useReviewEvent,
  useReviewReschedule,
} from '../api/admin';
import { formatDateTime, formatNaira } from '../lib/money';
import { SupportCaseStatus } from '../types/domain';

interface AdminConsoleProps {
  onOpenAuth: () => void;
}

type AdminTab =
  | 'overview'
  | 'organizers'
  | 'events'
  | 'refunds'
  | 'payouts'
  | 'policies'
  | 'ledger'
  | 'audit';

export const AdminConsole: React.FC<AdminConsoleProps> = ({ onOpenAuth }) => {
  const {
    state,
    activeFeeConfig,
    activeSettlementConfig,
    adminProcessDiscretionaryRefund,
    adminConfirmStalledRefund,
    adminApprovePayout,
    adminTogglePayoutHold,
    adminUpdateFeeConfig,
    adminUpdateSettlementConfig,
    adminUpdateSupportCase,
  } = usePlatform();
  // Organizer KYC runs on the real API; the other tabs below still use the old store.
  const currentUser = useCurrentUser().data ?? null;
  const isAdmin = currentUser?.roles.includes('admin') === true;
  const applications = useOrganizerApplications(isAdmin).data ?? [];
  const reviewApplication = useReviewApplication();
  const adminEvents = useAdminEvents(isAdmin).data ?? [];
  const pendingRequests = usePendingChangeRequests(isAdmin).data ?? [];
  const reviewEvent = useReviewEvent();
  const reviewReschedule = useReviewReschedule();
  const stepUpAction = useEventStepUpAction();
  const approveCancellation = useApproveCancellation();
  const [reviewNote, setReviewNote] = useState('');

  const [tab, setTab] = useState<AdminTab>('overview');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // Policy inputs
  const [feeBps, setFeeBps] = useState(String(activeFeeConfig.percentageBasisPoints));
  const [fixedNaira, setFixedNaira] = useState(String(activeFeeConfig.fixedKobo / 100));
  const [daysBefore, setDaysBefore] = useState(String(activeSettlementConfig.daysBeforeEvent));
  const [preCap, setPreCap] = useState(String(activeSettlementConfig.preEventCapPercent));
  const [minPayoutNaira, setMinPayoutNaira] = useState(
    String(activeSettlementConfig.minimumPayoutKobo / 100)
  );

  // TOTP MFA + Password Step-Up Modal State
  const [mfaPrompt, setMfaPrompt] = useState<{
    title: string;
    description: string;
    requireReason?: boolean;
    onConfirm: (password: string, totp: string, reason: string) => void;
  } | null>(null);
  const [mfaPassword, setMfaPassword] = useState('');
  const [mfaTotp, setMfaTotp] = useState('');
  const [mfaReason, setMfaReason] = useState('');

  const ledgerTotals = useMemo(() => {
    const debit = state.ledgerEntries.reduce((s, l) => s + l.debitKobo, 0);
    const credit = state.ledgerEntries.reduce((s, l) => s + l.creditKobo, 0);
    return { debit, credit, balanced: debit === credit };
  }, [state.ledgerEntries]);

  const operationalAlerts = useMemo(() => {
    const alerts: Array<{ level: 'critical' | 'warning'; text: string }> = [];
    const now = Date.now();

    for (const ev of state.events) {
      if (ev.status === 'suspended' && ev.suspendedAt) {
        const suspendedDays = (now - Date.parse(ev.suspendedAt)) / 86400000;
        const hoursToStart = (Date.parse(ev.startAt) - now) / 3600000;
        if (suspendedDays > 14 || hoursToStart <= 48) {
          alerts.push({
            level: 'critical',
            text: `Suspended event "${ev.title}" exceeded suspension threshold (>14d or <48h to start, DEC-014). Reinstate or force-cancel.`,
          });
        }
      }
    }

    for (const r of state.refunds) {
      if (r.status === 'processing' && r.submittedAt) {
        const hrs = (now - Date.parse(r.submittedAt)) / 3600000;
        if (hrs > 72) {
          alerts.push({
            level: 'warning',
            text: `Refund ${r.id} (${formatNaira(r.totalRefundKobo)}) unconfirmed after 72 hours (DEC-006 SLA alert).`,
          });
        }
      }
    }

    return alerts;
  }, [state.events, state.refunds]);

  if (!currentUser || !currentUser.roles.includes('admin')) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-[#161513]">Administrator Console</h1>
        <p className="text-sm text-[#5C5852]">
          Role-scoped administrative permissions and TOTP MFA are required to access platform governance and financial controls.
        </p>
        <button
          type="button"
          onClick={onOpenAuth}
          className="px-5 py-2.5 text-sm font-semibold text-white bg-[#121210] rounded-md cursor-pointer"
        >
          Sign In as Administrator
        </button>
      </div>
    );
  }

  const decide = async (
    id: string,
    decision: 'approved' | 'rejected' | 'additional_information_required',
    fallbackNote: string,
    label: string,
  ): Promise<void> => {
    try {
      await reviewApplication.mutateAsync({ id, decision, note: reviewNote.trim() || fallbackNote });
      setReviewNote('');
      setFeedback({ ok: true, text: `${label} recorded. The applicant is notified by email.` });
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
    }
  };

  const report = async (work: () => Promise<unknown>, success: string): Promise<boolean> => {
    try {
      await work();
      setFeedback({ ok: true, text: success });
      return true;
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
      return false;
    }
  };

  /** Runs a password + authenticator-code action and closes the prompt only when the server accepts it. */
  const runStepUp = async (work: () => Promise<unknown>, success: string): Promise<void> => {
    if (await report(work, success)) setMfaPrompt(null);
  };

  const openStepUp = (
    title: string,
    description: string,
    requireReason: boolean,
    onConfirm: (password: string, totp: string, reason: string) => void
  ) => {
    setMfaPassword('');
    setMfaTotp('');
    setMfaReason('');
    setMfaPrompt({ title, description, requireReason, onConfirm });
  };

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview & Alerts', icon: AlertTriangle },
    { id: 'organizers', label: 'Organizer KYC', icon: Users },
    { id: 'events', label: 'Event Moderation', icon: CalendarCheck },
    { id: 'refunds', label: 'Refunds & Disputes', icon: RotateCcw },
    { id: 'payouts', label: 'Payout Approvals', icon: Wallet },
    { id: 'policies', label: 'Fee & Settlement Policy', icon: Sliders },
    { id: 'ledger', label: 'Double-Entry Ledger', icon: BookOpen },
    { id: 'audit', label: 'Audit Logs', icon: FileText },
  ];

  const confirmedOrders = state.orders.filter((o) => o.status === 'confirmed');
  const gmvKobo = confirmedOrders.reduce((s, o) => s + o.subtotalKobo, 0);
  const platformFeeKobo = confirmedOrders.reduce((s, o) => s + o.feeKobo, 0);

  return (
    <div className="max-w-[1440px] mx-auto flex flex-col lg:flex-row min-h-[calc(100vh-4rem)]">
      {/* 256px Workspace Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#E6E2DC] p-4 space-y-6">
        <div className="px-2 pt-2">
          <p className="text-xs font-mono text-[#5C5852]">Admin Operations</p>
          <p className="text-sm font-bold text-[#161513] mt-0.5">{currentUser.name}</p>
          <p className="text-[11px] text-[#5C5852] mt-1">
            Permissions: {currentUser.adminPermissions.length} scoped · TOTP MFA Active
          </p>
        </div>

        <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setFeedback(null);
                }}
                className={`px-3 py-2 text-xs font-semibold rounded-md flex items-center gap-2.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer text-left ${
                  tab === item.id
                    ? 'bg-[#121210] text-white'
                    : 'text-[#5C5852] hover:bg-[#F7F5F2] hover:text-[#161513]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content Viewport */}
      <main className="flex-1 p-6 sm:p-8 space-y-6 min-w-0">
        <div className="flex items-center justify-between border-b border-[#E6E2DC] pb-4">
          <div className="text-xs text-[#5C5852]">
            <span>Admin</span>
            <span className="mx-1.5">/</span>
            <span className="font-semibold text-[#161513]">
              {navItems.find((n) => n.id === tab)?.label}
            </span>
          </div>
          <span className="text-xs font-mono text-[#15803D] font-semibold">
            {ledgerTotals.balanced ? 'Ledger Balanced (Debits = Credits)' : 'Ledger Imbalance Detected'}
          </span>
        </div>

        {feedback && (
          <div
            className={`p-3.5 text-xs rounded-md border ${
              feedback.ok
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
            }`}
          >
            {feedback.text}
          </div>
        )}

        {tab === 'overview' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white border border-[#E6E2DC] rounded-lg p-5 space-y-1">
                <p className="text-xs text-[#5C5852]">Confirmed Ticket GMV</p>
                <p className="font-mono text-2xl font-bold tabular-nums">{formatNaira(gmvKobo)}</p>
              </div>
              <div className="bg-white border border-[#E6E2DC] rounded-lg p-5 space-y-1">
                <p className="text-xs text-[#5C5852]">Platform Fee Revenue</p>
                <p className="font-mono text-2xl font-bold tabular-nums">{formatNaira(platformFeeKobo)}</p>
              </div>
              <div className="bg-white border border-[#E6E2DC] rounded-lg p-5 space-y-1">
                <p className="text-xs text-[#5C5852]">Pending Approvals</p>
                <p className="font-mono text-2xl font-bold tabular-nums">
                  {state.organizerApplications.filter((a) => a.status === 'submitted' || a.status === 'under_review').length +
                    state.events.filter((e) => e.status === 'pending_review').length}
                </p>
              </div>
              <div className="bg-white border border-[#E6E2DC] rounded-lg p-5 space-y-1">
                <p className="text-xs text-[#5C5852]">Eligible Payouts</p>
                <p className="font-mono text-2xl font-bold tabular-nums">
                  {state.payouts.filter((p) => p.status === 'eligible').length}
                </p>
              </div>
            </div>

            <div className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#161513]">Operational SLA Alerts</h2>
              {operationalAlerts.length === 0 ? (
                <p className="text-sm text-[#15803D]">No critical SLA alerts active.</p>
              ) : (
                <div className="space-y-2.5">
                  {operationalAlerts.map((al, idx) => (
                    <div
                      key={idx}
                      className={`p-3.5 rounded border text-xs flex items-start gap-2.5 ${
                        al.level === 'critical'
                          ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                          : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                      }`}
                    >
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{al.text}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'organizers' && (
          <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
            <div className="p-4 border-b border-[#E6E2DC]">
              <label htmlFor="review-note" className="block text-xs font-semibold text-[#5C5852] mb-1">
                Note to the applicant (required to reject or request info; approvals use a default)
              </label>
              <input
                id="review-note"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded"
              />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                    <th className="py-3 px-4">Applicant</th>
                    <th className="py-3 px-4">Type &amp; KYC</th>
                    <th className="py-3 px-4">NUBAN Resolution</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E2DC]">
                  {applications.map((app) => (
                    <tr key={app.id}>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-[#161513]">
                          {app.businessName || app.legalName}
                        </div>
                        <div className="text-xs text-[#5C5852]">{app.phone}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-mono">
                        {app.accountType === 'business'
                          ? `CAC: ${app.cacNumber} · TIN: ${app.tin}`
                          : `NIN: ${app.nin} · DOB: ${app.dob}`}
                      </td>
                      <td className="py-3.5 px-4 text-xs">
                        <div>{app.bankName}</div>
                        <div className="font-mono text-[#15803D]">
                          {app.accountNumber} · {app.resolvedAccountName}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-semibold uppercase">{app.status.replace(/_/g, ' ')}</td>
                      <td className="py-3.5 px-4 text-right space-x-2 whitespace-nowrap">
                        {(app.status === 'submitted' ||
                          app.status === 'under_review' ||
                          app.status === 'additional_information_required') && (
                          <>
                            <button
                              type="button"
                              onClick={() => void decide(app.id, 'approved', 'KYC and bank account verified by an administrator.', 'Approve')}
                              className="px-2.5 py-1 text-xs font-semibold bg-[#15803D] text-white rounded cursor-pointer"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => void decide(app.id, 'additional_information_required', 'Please send updated documents.', 'Request Info')}
                              className="px-2.5 py-1 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
                            >
                              Request Info
                            </button>
                            <button
                              type="button"
                              onClick={() => void decide(app.id, 'rejected', 'Identity verification failed.', 'Reject')}
                              className="px-2.5 py-1 text-xs font-semibold text-[#B91C1C] border border-[#FECACA] rounded cursor-pointer"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'events' && (
          <div className="space-y-6">
            {pendingRequests.length > 0 && (
              <div className="bg-white border border-[#E6E2DC] rounded-lg p-5 space-y-3">
                <h2 className="font-display font-bold text-[#161513]">Pending Reschedule &amp; Cancellation Requests</h2>
                {pendingRequests
                  .map((req) => {
                    const ev = adminEvents.find((e) => e.id === req.eventId);
                    return (
                      <div
                        key={req.id}
                        className="p-4 bg-[#FAFAFA] border border-[#E6E2DC] rounded flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="text-xs space-y-1">
                          <span className="font-mono uppercase font-bold text-[#B45309]">{req.type}</span>
                          <p className="text-sm font-semibold text-[#161513]">{ev?.title}</p>
                          <p className="text-[#5C5852]">Reason: {req.reason}</p>
                          {req.proposedStartAt && (
                            <p className="text-[#5C5852]">
                              Proposed: {formatDateTime(req.proposedStartAt)} · {req.proposedVenue}
                            </p>
                          )}
                        </div>
                        <div className="flex gap-2 shrink-0">
                          {req.type === 'reschedule' ? (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  void report(() => reviewReschedule.mutateAsync({ eventId: req.eventId, requestId: req.id, approve: true, note: reviewNote.trim() || 'Approved reschedule request.' }), 'Reschedule approved.');
                                }}
                                className="px-3 py-1.5 text-xs font-semibold bg-[#15803D] text-white rounded cursor-pointer"
                              >
                                Approve Reschedule
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void report(() => reviewReschedule.mutateAsync({ eventId: req.eventId, requestId: req.id, approve: false, note: reviewNote.trim() || 'Rejected reschedule request.' }), 'Reschedule rejected.');
                                }}
                                className="px-3 py-1.5 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
                              >
                                Reject
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                openStepUp(
                                  'Approve Event Cancellation & Refunds',
                                  'Requires TOTP MFA + password re-entry. All issued tickets will be revoked and customer ticket refunds triggered.',
                                  true,
                                  (pw, totp, reason) => {
                                    void runStepUp(() => approveCancellation.mutateAsync({ eventId: req.eventId, requestId: req.id, stepUp: { password: pw, totpCode: totp, reason } }), 'Cancellation approved. Refunds are queued.');
                                  }
                                )
                              }
                              className="px-3 py-1.5 text-xs font-semibold bg-[#B91C1C] text-white rounded cursor-pointer"
                            >
                              Approve Cancellation (MFA)
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}

            <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                      <th className="py-3 px-4">Event</th>
                      <th className="py-3 px-4">Organizer</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Moderation</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6E2DC]">
                    {adminEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-3.5 px-4">
                          <div className="font-semibold text-[#161513]">{ev.title}</div>
                          <div className="text-xs text-[#5C5852]">
                            {ev.city} · {formatDateTime(ev.startAt)}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-[#5C5852]">{ev.organizerName}</td>
                        <td className="py-3.5 px-4 text-xs font-semibold uppercase">
                          {ev.status.replace(/_/g, ' ')}
                        </td>
                        <td className="py-3.5 px-4 text-right space-x-2 whitespace-nowrap">
                          {ev.status === 'pending_review' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  void report(() => reviewEvent.mutateAsync({ id: ev.id, decision: 'approved', note: reviewNote.trim() || 'Approved for organizer publication.' }), 'Decision recorded.');
                                }}
                                className="px-2.5 py-1 text-xs font-semibold bg-[#15803D] text-white rounded cursor-pointer"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void report(() => reviewEvent.mutateAsync({ id: ev.id, decision: 'changes_requested', note: reviewNote.trim() || 'Clarify venue entry gates.' }), 'Decision recorded.');
                                }}
                                className="px-2.5 py-1 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
                              >
                                Request Changes
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  void report(() => reviewEvent.mutateAsync({ id: ev.id, decision: 'rejected', note: reviewNote.trim() || 'Prohibited listing category.' }), 'Decision recorded.');
                                }}
                                className="px-2.5 py-1 text-xs font-semibold text-[#B91C1C] border border-[#FECACA] rounded cursor-pointer"
                              >
                                Reject
                              </button>
                            </>
                          )}
                          {ev.status === 'published' && (
                            <button
                              type="button"
                              onClick={() =>
                                openStepUp(
                                  `Suspend Event: ${ev.title}`,
                                  'Suspension immediately halts new ticket reservations and requires a mandatory audit reason + TOTP MFA.',
                                  true,
                                  (pw, totp, reason) => {
                                    void runStepUp(() => stepUpAction.mutateAsync({ id: ev.id, action: 'suspend', stepUp: { password: pw, totpCode: totp, reason } }), 'Event suspended.');
                                  }
                                )
                              }
                              className="px-2.5 py-1 text-xs font-semibold text-[#B45309] border border-[#FDE68A] rounded cursor-pointer"
                            >
                              Suspend (MFA)
                            </button>
                          )}
                          {ev.status === 'suspended' && (
                            <>
                              <button
                                type="button"
                                onClick={() =>
                                  openStepUp(
                                    `Reinstate Event: ${ev.title}`,
                                    'Reinstates public ticket sales after compliance review.',
                                    true,
                                    (pw, totp, reason) => {
                                      void runStepUp(() => stepUpAction.mutateAsync({ id: ev.id, action: 'reinstate', stepUp: { password: pw, totpCode: totp, reason } }), 'Event reinstated.');
                                    }
                                  )
                                }
                                className="px-2.5 py-1 text-xs font-semibold bg-[#15803D] text-white rounded cursor-pointer"
                              >
                                Reinstate (MFA)
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  openStepUp(
                                    `Force-Cancel Event: ${ev.title}`,
                                    'Permanently cancels event, revokes tickets, and triggers customer refunds.',
                                    true,
                                    (pw, totp, reason) => {
                                      void runStepUp(() => stepUpAction.mutateAsync({ id: ev.id, action: 'cancel', stepUp: { password: pw, totpCode: totp, reason } }), 'Event cancelled. Refunds are queued.');
                                    }
                                  )
                                }
                                className="px-2.5 py-1 text-xs font-semibold bg-[#B91C1C] text-white rounded cursor-pointer"
                              >
                                Force Cancel (MFA)
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === 'refunds' && (
          <div className="space-y-6">
            <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-[#E6E2DC] font-display font-bold text-[#161513]">
                Refund Ledger &amp; 72h SLA Monitor
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                      <th className="py-3 px-4">Refund</th>
                      <th className="py-3 px-4">Reason</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-4 text-right">Ticket</th>
                      <th className="py-3 px-4 text-right">Fee</th>
                      <th className="py-3 px-4 text-right">Total</th>
                      <th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6E2DC]">
                    {state.refunds.map((r) => (
                      <tr key={r.id}>
                        <td className="py-3 px-4 font-mono text-xs">
                          <div>{r.id}</div>
                          <div className="text-[#5C5852]">{r.orderId}</div>
                        </td>
                        <td className="py-3 px-4 text-xs capitalize">{r.reason.replace(/_/g, ' ')}</td>
                        <td className="py-3 px-4 text-xs font-semibold uppercase">{r.status}</td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {formatNaira(r.ticketAmountKobo)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {formatNaira(r.feeAmountKobo)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                          {formatNaira(r.totalRefundKobo)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {r.status === 'processing' && (
                            <button
                              type="button"
                              onClick={() => {
                                const res = adminConfirmStalledRefund(r.id);
                                setFeedback({ ok: res.ok, text: res.message });
                              }}
                              className="px-2.5 py-1 text-xs font-semibold bg-[#121210] text-white rounded cursor-pointer"
                            >
                              Reconcile Settled
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-[#E6E2DC] font-display font-bold text-[#161513]">
                Customer Support Cases &amp; Discretionary Refunds
              </div>
              <div className="divide-y divide-[#E6E2DC]">
                {state.supportCases.map((c) => (
                  <div key={c.id} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1 text-xs">
                      <p className="text-sm font-semibold text-[#161513]">
                        {c.subject} · <span className="font-mono text-[#B45309] uppercase">{c.status}</span>
                      </p>
                      <p className="text-[#5C5852]">
                        {c.userEmail} {c.orderId ? `· Order ${c.orderId}` : ''}
                      </p>
                      <p className="text-[#161513]">{c.message}</p>
                    </div>
                    <div className="flex flex-wrap gap-2 shrink-0">
                      <select
                        value={c.status}
                        onChange={(e) => {
                          const r = adminUpdateSupportCase(
                            c.id,
                            e.target.value as SupportCaseStatus,
                            'Reviewed by support operator.'
                          );
                          setFeedback({ ok: r.ok, text: r.message });
                        }}
                        className="px-2.5 py-1 text-xs border border-[#E6E2DC] rounded bg-white"
                      >
                        <option value="open">Open</option>
                        <option value="investigating">Investigating</option>
                        <option value="resolved">Resolved</option>
                        <option value="closed">Closed</option>
                      </select>
                      {c.orderId && (
                        <button
                          type="button"
                          onClick={() =>
                            openStepUp(
                              `Discretionary Refund for ${c.orderId}`,
                              'Refunds ticket price (fee retained) and revokes tickets.',
                              true,
                              (pw, totp, reason) => {
                                const r = adminProcessDiscretionaryRefund(
                                  c.orderId!,
                                  'discretionary_support',
                                  reason,
                                  pw,
                                  totp
                                );
                                setFeedback({ ok: r.ok, text: r.message });
                                if (r.ok) setMfaPrompt(null);
                              }
                            )
                          }
                          className="px-2.5 py-1 text-xs font-semibold bg-[#B45309] text-white rounded cursor-pointer"
                        >
                          Refund Ticket (MFA)
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'payouts' && (
          <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-[#E6E2DC] font-display font-bold text-[#161513]">
              Organizer Settlement &amp; Payout Approval Queue
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                    <th className="py-3 px-4">Event / Organizer</th>
                    <th className="py-3 px-4">NUBAN Bank</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Reserve</th>
                    <th className="py-3 px-4 text-right">Payout</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E2DC]">
                  {state.payouts.map((p) => (
                    <tr key={p.id}>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-[#161513]">{p.eventTitle}</div>
                        <div className="text-xs text-[#5C5852]">{p.organizerName}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-[#5C5852]">{p.bankSummary}</td>
                      <td className="py-3.5 px-4 text-xs font-semibold uppercase">
                        {p.status.replace(/_/g, ' ')}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#5C5852]">
                        {formatNaira(p.reserveHeldKobo)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono font-bold tabular-nums">
                        {formatNaira(p.amountKobo)}
                      </td>
                      <td className="py-3.5 px-4 text-right space-x-2 whitespace-nowrap">
                        {p.status === 'eligible' && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                openStepUp(
                                  `Approve Payout: ${formatNaira(p.amountKobo)}`,
                                  `Executes Paystack NUBAN transfer to ${p.bankSummary}. Requires TOTP MFA + password re-entry.`,
                                  false,
                                  (pw, totp) => {
                                    const r = adminApprovePayout(p.id, pw, totp);
                                    setFeedback({ ok: r.ok, text: r.message });
                                    if (r.ok) setMfaPrompt(null);
                                  }
                                )
                              }
                              className="px-3 py-1 text-xs font-semibold bg-[#15803D] text-white rounded cursor-pointer inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Approve Transfer (MFA)
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openStepUp(
                                  'Place Risk Hold on Payout',
                                  'Freezes payout execution pending investigation.',
                                  true,
                                  (pw, totp, reason) => {
                                    const r = adminTogglePayoutHold(p.id, true, reason, pw, totp);
                                    setFeedback({ ok: r.ok, text: r.message });
                                    if (r.ok) setMfaPrompt(null);
                                  }
                                )
                              }
                              className="px-3 py-1 text-xs font-semibold text-[#B91C1C] border border-[#FECACA] rounded cursor-pointer"
                            >
                              Risk Hold
                            </button>
                          </>
                        )}
                        {p.status === 'on_hold' && (
                          <button
                            type="button"
                            onClick={() =>
                              openStepUp(
                                'Release Payout Risk Hold',
                                'Returns payout to eligible status.',
                                true,
                                (pw, totp, reason) => {
                                  const r = adminTogglePayoutHold(p.id, false, reason, pw, totp);
                                  setFeedback({ ok: r.ok, text: r.message });
                                  if (r.ok) setMfaPrompt(null);
                                }
                              )
                            }
                            className="px-3 py-1 text-xs font-semibold border border-[#E6E2DC] rounded cursor-pointer"
                          >
                            Release Hold (MFA)
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'policies' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            <div className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#161513]">
                Platform Fee Policy ({activeFeeConfig.id})
              </h2>
              <p className="text-xs text-[#5C5852]">
                Added to ticket subtotal and paid by customer. Free orders (₦0) strictly incur ₦0 fee. Changing this creates a new immutable version without altering historical orders.
              </p>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold mb-1">Percentage (Basis Points, 500 = 5%)</label>
                  <input
                    type="number"
                    value={feeBps}
                    onChange={(e) => setFeeBps(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Optional Fixed Fee (NGN)</label>
                  <input
                    type="number"
                    value={fixedNaira}
                    onChange={(e) => setFixedNaira(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  openStepUp(
                    'Update Platform Fee Policy',
                    'Requires TOTP MFA + password re-entry. Active checkout sessions with old quotes will receive 409 PRICE_CHANGED.',
                    false,
                    (pw, totp) => {
                      const r = adminUpdateFeeConfig(
                        Number(feeBps),
                        Math.round(Number(fixedNaira) * 100),
                        pw,
                        totp
                      );
                      setFeedback({ ok: r.ok, text: r.message });
                      if (r.ok) setMfaPrompt(null);
                    }
                  )
                }
                className="px-5 py-2.5 text-xs font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
              >
                Save New Fee Version (MFA)
              </button>
            </div>

            <div className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#161513]">
                Settlement Milestone Policy ({activeSettlementConfig.id})
              </h2>
              <p className="text-xs text-[#5C5852]">
                Controls pre-event organizer liquidity release and post-event reserve retention.
              </p>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-semibold mb-1">Days Before Event</label>
                  <input
                    type="number"
                    value={daysBefore}
                    onChange={(e) => setDaysBefore(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Pre-Event Cap (%)</label>
                  <input
                    type="number"
                    value={preCap}
                    onChange={(e) => setPreCap(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold mb-1">Min Payout (NGN)</label>
                  <input
                    type="number"
                    value={minPayoutNaira}
                    onChange={(e) => setMinPayoutNaira(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-[#E6E2DC] rounded-md"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={() =>
                  openStepUp(
                    'Update Settlement Policy',
                    'Requires TOTP MFA + password re-entry.',
                    false,
                    (pw, totp) => {
                      const r = adminUpdateSettlementConfig(
                        Number(daysBefore),
                        Number(preCap),
                        Math.round(Number(minPayoutNaira) * 100),
                        pw,
                        totp
                      );
                      setFeedback({ ok: r.ok, text: r.message });
                      if (r.ok) setMfaPrompt(null);
                    }
                  )
                }
                className="px-5 py-2.5 text-xs font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
              >
                Save Settlement Policy (MFA)
              </button>
            </div>
          </div>
        )}

        {tab === 'ledger' && (
          <div className="space-y-4">
            <div className="bg-white border border-[#E6E2DC] rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
              <div>
                <h2 className="font-display font-bold text-[#161513]">Double-Entry Financial Journal (Integer Kobo)</h2>
                <p className="text-xs text-[#5C5852]">
                  Append-only accounting records. Every transaction posts balanced debits and credits.
                </p>
              </div>
              <div className="flex items-center gap-6 font-mono text-xs tabular-nums">
                <div>
                  <span className="text-[#5C5852]">Total Debits: </span>
                  <span className="font-bold">{formatNaira(ledgerTotals.debit)}</span>
                </div>
                <div>
                  <span className="text-[#5C5852]">Total Credits: </span>
                  <span className="font-bold">{formatNaira(ledgerTotals.credit)}</span>
                </div>
                <span className={ledgerTotals.balanced ? 'text-[#15803D] font-bold' : 'text-[#B91C1C] font-bold'}>
                  {ledgerTotals.balanced ? 'BALANCED' : 'UNBALANCED'}
                </span>
              </div>
            </div>

            <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] font-semibold text-[#5C5852]">
                      <th className="py-2.5 px-4">Journal Group</th>
                      <th className="py-2.5 px-4">Account</th>
                      <th className="py-2.5 px-4">Description</th>
                      <th className="py-2.5 px-4 text-right">Debit</th>
                      <th className="py-2.5 px-4 text-right">Credit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6E2DC]">
                    {state.ledgerEntries.map((entry) => (
                      <tr key={entry.id}>
                        <td className="py-2.5 px-4 font-mono text-[#5C5852]">{entry.journalGroupId}</td>
                        <td className="py-2.5 px-4 font-mono">{entry.account}</td>
                        <td className="py-2.5 px-4 text-[#161513]">{entry.description}</td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                          {entry.debitKobo > 0 ? formatNaira(entry.debitKobo) : '—'}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                          {entry.creditKobo > 0 ? formatNaira(entry.creditKobo) : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === 'audit' && (
          <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] font-semibold text-[#5C5852]">
                    <th className="py-3 px-4">Timestamp</th>
                    <th className="py-3 px-4">Actor</th>
                    <th className="py-3 px-4">Action</th>
                    <th className="py-3 px-4">Entity</th>
                    <th className="py-3 px-4">Justification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E2DC]">
                  {state.auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-3 px-4 font-mono tabular-nums text-[#5C5852]">
                        {formatDateTime(log.createdAt)}
                      </td>
                      <td className="py-3 px-4 font-medium">{log.actorLabel}</td>
                      <td className="py-3 px-4 font-mono text-[#B45309]">{log.action}</td>
                      <td className="py-3 px-4 font-mono">
                        {log.entityType}:{log.entityId}
                      </td>
                      <td className="py-3 px-4 text-[#161513]">{log.justification}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* TOTP MFA + Password Step-Up Modal (Section 19.3) */}
      {mfaPrompt && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Administrator MFA Verification"
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              mfaPrompt.onConfirm(mfaPassword, mfaTotp, mfaReason);
            }}
            className="bg-white border border-[#E6E2DC] rounded-lg max-w-md w-full p-6 space-y-4"
          >
            <div className="flex items-start gap-3 pb-3 border-b border-[#E6E2DC]">
              <ShieldCheck className="w-5 h-5 text-[#B45309] shrink-0 mt-0.5" />
              <div>
                <h3 className="font-display text-lg font-bold text-[#161513]">{mfaPrompt.title}</h3>
                <p className="text-xs text-[#5C5852] mt-1">{mfaPrompt.description}</p>
              </div>
            </div>

            {mfaPrompt.requireReason && (
              <div>
                <label className="block text-xs font-semibold mb-1">Mandatory Audit Justification *</label>
                <input
                  type="text"
                  required
                  value={mfaReason}
                  onChange={(e) => setMfaReason(e.target.value)}
                  placeholder="Enter recorded justification reason"
                  className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold mb-1">Admin Password Re-Entry *</label>
              <input
                type="password"
                required
                value={mfaPassword}
                onChange={(e) => setMfaPassword(e.target.value)}
                placeholder="Demo admin pass: admin123"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold mb-1">6-Digit TOTP Authenticator Code *</label>
              <input
                type="text"
                required
                maxLength={6}
                value={mfaTotp}
                onChange={(e) => setMfaTotp(e.target.value)}
                placeholder="Demo TOTP: 654321"
                className="w-full px-3 py-2 text-sm font-mono tracking-widest border border-[#E6E2DC] rounded-md"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMfaPrompt(null)}
                className="px-4 py-2 text-xs font-semibold border border-[#E6E2DC] rounded-md cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-5 py-2 text-xs font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
              >
                Verify &amp; Execute
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
