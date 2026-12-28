import React, { useState } from 'react';
import { QrCode, Receipt, LifeBuoy, UserX, ShieldAlert, CheckCircle2 } from 'lucide-react';
import { useCurrentUser } from '../api/auth';
import { errorText } from '../api/client';
import { useClaimRescheduleRefund, useCreateSupportCase, useDeleteAccount, useMyOrders, useMyTickets, useSupportCases } from '../api/portal';
import { formatDateTime, formatNaira, formatShortDate } from '@360events/shared';
import { QrCodeGraphic } from './QrCodeGraphic';

interface CustomerPortalProps {
  onOpenAuth: (mode?: 'login' | 'register' | 'verify') => void;
  onBrowseEvents: () => void;
}

export const CustomerPortal: React.FC<CustomerPortalProps> = ({
  onOpenAuth,
  onBrowseEvents,
}) => {
  const currentUser = useCurrentUser().data ?? null;
  const claimMutation = useClaimRescheduleRefund();
  const supportMutation = useCreateSupportCase();
  const deleteMutation = useDeleteAccount();
  const myTickets = useMyTickets().data ?? [];
  const myOrders = useMyOrders().data?.items ?? [];
  const myCases = useSupportCases().data ?? [];

  const [tab, setTab] = useState<'tickets' | 'orders' | 'support' | 'account'>('tickets');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  if (!currentUser) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="font-display text-2xl font-bold text-[#161513]">Customer Portal &amp; Ticket Wallet</h1>
        <p className="text-sm text-[#5C5852]">
          Sign in to access your QR tickets, order receipts, rescheduling refund claims, and account privacy controls.
        </p>
        <button
          type="button"
          onClick={() => onOpenAuth('login')}
          className="px-5 py-2.5 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] rounded-md cursor-pointer"
        >
          Sign In to View Tickets
        </button>
      </div>
    );
  }

  const handleClaimReschedule = async (orderId: string): Promise<void> => {
    try {
      await claimMutation.mutateAsync(orderId);
      setFeedback({ ok: true, text: 'Refund requested. We will email you when it is processed.' });
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
    }
  };

  const handleSupportSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const order = myOrders.find((o) => o.id === selectedOrderId);
    try {
      await supportMutation.mutateAsync({
        subject,
        message,
        ...(order === undefined ? {} : { orderId: order.id, eventId: order.eventId }),
      });
      setFeedback({ ok: true, text: 'Support case sent.' });
      setSubject('');
      setMessage('');
      setSelectedOrderId('');
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    try {
      await deleteMutation.mutateAsync(deletePassword);
    } catch (error: unknown) {
      setFeedback({ ok: false, text: errorText(error) });
      setDeletePassword('');
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-8 py-10 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#E6E2DC]">
        <div>
          <p className="text-xs text-[#5C5852]">Customer Account · {currentUser.email}</p>
          <h1 className="font-display text-3xl font-bold text-[#161513] mt-1">
            Welcome, {currentUser.name}
          </h1>
        </div>
        <div className="flex items-center gap-2 p-1 bg-[#EAE6DF] rounded-md overflow-x-auto">
          {(
            [
              { id: 'tickets', label: 'My Tickets & QR', icon: QrCode },
              { id: 'orders', label: 'Orders & Refunds', icon: Receipt },
              { id: 'support', label: 'Support Cases', icon: LifeBuoy },
              { id: 'account', label: 'Privacy & Security', icon: UserX },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setTab(item.id);
                  setFeedback(null);
                }}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded transition-colors inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                  tab === item.id ? 'bg-white text-[#161513] shadow-xs' : 'text-[#5C5852] hover:text-[#161513]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            );
          })}
        </div>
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

      {tab === 'tickets' && (
        <div className="space-y-6">
          {myTickets.length === 0 ? (
            <div className="bg-white border border-[#E6E2DC] rounded-lg p-12 text-center space-y-3">
              <p className="font-display text-lg font-bold text-[#161513]">No tickets in your wallet yet</p>
              <p className="text-sm text-[#5C5852]">
                Confirmed free or paid orders generate signed QR credentials automatically.
              </p>
              <button
                type="button"
                onClick={onBrowseEvents}
                className="px-4 py-2 text-xs font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
              >
                Discover Events
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {myTickets.map((view) => {
                const tkt = view.ticket;
                const ev = view.event;
                return (
                  <div
                    key={tkt.id}
                    className="bg-white border border-[#E6E2DC] rounded-lg p-6 flex flex-col sm:flex-row gap-6 items-start justify-between"
                  >
                    <div className="space-y-2 flex-1 min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span
                          className={`font-semibold ${
                            tkt.status === 'issued'
                              ? 'text-[#15803D]'
                              : tkt.status === 'checked_in'
                                ? 'text-[#5C5852]'
                                : 'text-[#B91C1C]'
                          }`}
                        >
                          {tkt.status === 'issued'
                            ? 'Valid Entry'
                            : tkt.status === 'checked_in'
                              ? 'Checked In'
                              : 'Revoked'}
                        </span>
                        <span className="text-[#5C5852]">·</span>
                        <span className="font-mono text-[#5C5852]">{tkt.tierName}</span>
                      </div>

                      <h3 className="font-display text-lg font-bold text-[#161513]">
                        {ev?.title || 'Event'}
                      </h3>
                      <p className="text-xs text-[#5C5852]">
                        {ev ? `${formatDateTime(ev.startAt)} · ${ev.venue}` : ''}
                      </p>
                      <p className="text-xs text-[#5C5852]">Holder: {tkt.holderName}</p>
                      <div className="pt-2">
                        <p className="text-[11px] text-[#5C5852]">Signed Credential (No PII encoded)</p>
                        <p className="font-mono text-xs font-semibold text-[#161513] break-all">
                          {tkt.credentialCode}
                        </p>
                      </div>
                      {tkt.revokedReason && (
                        <p className="text-xs text-[#B91C1C] pt-1">Reason: {tkt.revokedReason}</p>
                      )}
                    </div>

                    <div className="shrink-0">
                      <QrCodeGraphic
                        payload={view.qrPayload}
                        size={128}
                        label={`QR for ${tkt.credentialCode}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'orders' && (
        <div className="bg-white border border-[#E6E2DC] rounded-lg overflow-hidden">
          {myOrders.length === 0 ? (
            <div className="p-10 text-center text-sm text-[#5C5852]">You have no orders yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[#E6E2DC] bg-[#FAFAFA] text-xs font-semibold text-[#5C5852]">
                    <th className="py-3 px-4">Order</th>
                    <th className="py-3 px-4">Event</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Payment</th>
                    <th className="py-3 px-4">Refund</th>
                    <th className="py-3 px-4 text-right">Subtotal</th>
                    <th className="py-3 px-4 text-right">Fee</th>
                    <th className="py-3 px-4 text-right">Total</th>
                    <th className="py-3 px-4 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E2DC]">
                  {myOrders.map((ord) => {
                    // The server decides eligibility (reschedule window) and explains a refusal.
                    const canClaimReschedule = ord.status === 'confirmed' && ord.refundStatus === 'none';
                    return (
                      <tr key={ord.id} className="hover:bg-[#FAFAFA]">
                        <td className="py-3 px-4 font-mono text-xs text-[#161513]">
                          <div>{ord.id}</div>
                          <div className="text-[#5C5852]">{formatShortDate(ord.createdAt)}</div>
                        </td>
                        <td className="py-3 px-4 font-medium text-[#161513]">{ord.eventTitle}</td>
                        <td className="py-3 px-4 text-xs capitalize">{ord.status.replace(/_/g, ' ')}</td>
                        <td className="py-3 px-4 text-xs capitalize">{ord.paymentStatus.replace(/_/g, ' ')}</td>
                        <td className="py-3 px-4 text-xs">
                          {ord.refundStatus === 'none' ? (
                            <span className="text-[#5C5852]">None</span>
                          ) : (
                            <span className="text-[#15803D] font-semibold">
                              {ord.refundStatus} ({formatNaira(ord.refundedAmountKobo)})
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {formatNaira(ord.subtotalKobo)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-[#5C5852]">
                          {formatNaira(ord.feeKobo)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-semibold tabular-nums">
                          {formatNaira(ord.totalKobo)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {canClaimReschedule ? (
                            <button
                              type="button"
                              onClick={() => void handleClaimReschedule(ord.id)}
                              className="px-2.5 py-1 text-xs font-semibold text-[#B45309] border border-[#B45309] rounded hover:bg-[#FFFBEB] cursor-pointer whitespace-nowrap"
                            >
                              Claim Reschedule Refund
                            </button>
                          ) : (
                            <span className="text-xs text-[#5C5852]">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'support' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <form
            onSubmit={(e) => void handleSupportSubmit(e)}
            className="lg:col-span-5 bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4"
          >
            <h2 className="font-display text-lg font-bold text-[#161513]">Report an Issue or Request Review</h2>
            <p className="text-xs text-[#5C5852]">
              Ticket purchases are final by default. For duplicate orders or exceptional claims, submit a support case for admin review (DEC-004, DEC-018).
            </p>
            <div>
              <label className="block text-xs font-semibold mb-1">Related Order (Optional)</label>
              <select
                value={selectedOrderId}
                onChange={(e) => setSelectedOrderId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md bg-white"
              >
                <option value="">General Inquiry</option>
                {myOrders.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.id} — {o.eventTitle} ({formatNaira(o.totalKobo)})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Subject *</label>
              <input
                type="text"
                required
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="e.g., Duplicate charge inquiry"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Details *</label>
              <textarea
                required
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Describe what happened..."
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <button
              type="submit"
              className="w-full py-2.5 text-sm font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
            >
              Submit Support Case
            </button>
          </form>

          <div className="lg:col-span-7 bg-white border border-[#E6E2DC] rounded-lg divide-y divide-[#E6E2DC]">
            <div className="px-6 py-4 font-display font-bold text-[#161513]">Your Support Cases</div>
            {myCases.length === 0 ? (
              <div className="p-8 text-sm text-[#5C5852]">No support cases submitted.</div>
            ) : (
              myCases.map((c) => (
                <div key={c.id} className="p-6 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-sm text-[#161513]">{c.subject}</span>
                    <span className="text-xs font-mono uppercase text-[#B45309]">{c.status}</span>
                  </div>
                  <p className="text-xs text-[#5C5852]">{c.message}</p>
                  {c.adminNote && (
                    <p className="text-xs text-[#15803D] bg-[#F0FDF4] p-2.5 rounded border border-[#BBF7D0]">
                      Admin response: {c.adminNote}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'account' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4">
            <h2 className="font-display text-lg font-bold text-[#161513]">Email Verification &amp; Profile</h2>
            <div className="text-sm space-y-2">
              <div className="flex justify-between py-2 border-b border-[#E6E2DC]">
                <span className="text-[#5C5852]">Name</span>
                <span className="font-medium">{currentUser.name}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-[#E6E2DC]">
                <span className="text-[#5C5852]">Email</span>
                <span className="font-medium">{currentUser.email}</span>
              </div>
              <div className="flex justify-between py-2 border-b border-[#E6E2DC]">
                <span className="text-[#5C5852]">Email Verification</span>
                {currentUser.emailVerifiedAt ? (
                  <span className="inline-flex items-center gap-1 text-[#15803D] font-semibold text-xs">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Verified
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenAuth('verify')}
                    className="text-xs font-semibold text-[#B45309] hover:underline cursor-pointer"
                  >
                    Verify Now via OTP
                  </button>
                )}
              </div>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleDeleteAccount(e)}
            className="bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-4"
          >
            <div className="flex items-start gap-3">
              <ShieldAlert className="w-5 h-5 text-[#B91C1C] shrink-0 mt-0.5" />
              <div>
                <h2 className="font-display text-lg font-bold text-[#161513]">
                  Request Account Deletion (NDPA)
                </h2>
                <p className="text-xs text-[#5C5852] mt-1 leading-relaxed">
                  Deletion is blocked while you hold valid tickets for upcoming events or open disputes. When eligible, personal data (name, email, phone, password) is permanently anonymized while statutory financial ledger rows remain under an anonymous ID for 6 years (DEC-015).
                </p>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold mb-1">Confirm Password</label>
              <input
                type="password"
                required
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                placeholder="Enter your account password"
                className="w-full px-3 py-2 text-sm border border-[#E6E2DC] rounded-md"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold text-white bg-[#B91C1C] hover:bg-[#991B1B] rounded-md cursor-pointer"
            >
              Anonymize &amp; Delete My Account
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
