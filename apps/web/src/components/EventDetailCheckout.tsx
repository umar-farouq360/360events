import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, AlertTriangle, Clock, CheckCircle2, Lock, Minus, Plus } from 'lucide-react';
import { usePlatform } from '../services/platformStore';
import { Order, PaymentAttempt } from '../types/domain';
import {
  DEFAULT_PER_ORDER_LIMIT,
  formatDateTime,
  formatNaira,
  formatShortDate,
} from '../lib/money';

interface EventDetailCheckoutProps {
  eventId: string;
  onBack: () => void;
  onOpenAuth: (mode?: 'login' | 'register' | 'verify') => void;
  onGoTickets: () => void;
}

export const EventDetailCheckout: React.FC<EventDetailCheckoutProps> = ({
  eventId,
  onBack,
  onOpenAuth,
  onGoTickets,
}) => {
  const {
    state,
    currentUser,
    activeFeeConfig,
    getQuote,
    createOrder,
    initiatePayment,
    processPaystackWebhook,
    cancelPendingOrder,
  } = usePlatform();

  const ev = state.events.find((e) => e.id === eventId);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => `idem-${Date.now()}`);
  const [lockedQuoteTotal, setLockedQuoteTotal] = useState<number | null>(null);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [activeAttempt, setActiveAttempt] = useState<PaymentAttempt | null>(null);
  const [paystackModalOpen, setPaystackModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'warning' | 'success'; text: string } | null>(null);
  const [countdownSec, setCountdownSec] = useState<number>(600);

  const liveQuote = useMemo(() => {
    const res = getQuote(eventId, quantities);
    return res.data ?? null;
  }, [eventId, quantities, activeFeeConfig, getQuote]);

  useEffect(() => {
    if (liveQuote && lockedQuoteTotal === null && liveQuote.items.length > 0) {
      setLockedQuoteTotal(liveQuote.totalKobo);
    }
    if (liveQuote && liveQuote.items.length === 0) {
      setLockedQuoteTotal(null);
    }
  }, [liveQuote, lockedQuoteTotal]);

  const syncedOrder = useMemo(() => {
    if (!activeOrder) return null;
    return state.orders.find((o) => o.id === activeOrder.id) ?? activeOrder;
  }, [activeOrder, state.orders]);

  useEffect(() => {
    if (!syncedOrder || syncedOrder.status !== 'pending') return;
    const tick = () => {
      const target = syncedOrder.paymentGraceUntil
        ? Math.max(Date.parse(syncedOrder.reservationExpiresAt), Date.parse(syncedOrder.paymentGraceUntil))
        : Date.parse(syncedOrder.reservationExpiresAt);
      const rem = Math.max(0, Math.floor((target - Date.now()) / 1000));
      setCountdownSec(rem);
    };
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [syncedOrder]);

  if (!ev) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-16 text-center space-y-4">
        <p className="font-display text-xl font-bold">Event not found</p>
        <button
          type="button"
          onClick={onBack}
          className="px-4 py-2 text-xs font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
        >
          Back to Discovery
        </button>
      </div>
    );
  }

  const totalSelectedQty = Object.values(quantities).reduce((s, q) => s + q, 0);

  const adjustQty = (tierId: string, delta: number, maxAllowed: number) => {
    setFeedback(null);
    setQuantities((prev) => {
      const nextVal = Math.max(0, Math.min(maxAllowed, (prev[tierId] || 0) + delta));
      const updated = { ...prev, [tierId]: nextVal };
      const qRes = getQuote(eventId, updated);
      if (qRes.ok && qRes.data) {
        setLockedQuoteTotal(qRes.data.totalKobo);
      }
      return updated;
    });
    setIdempotencyKey(`idem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  };

  const handleCheckout = () => {
    if (!currentUser) {
      onOpenAuth('login');
      return;
    }
    if (!currentUser.emailVerifiedAt) {
      setFeedback({
        type: 'warning',
        text: 'Please verify your email via 6-digit OTP before completing checkout (DEC-023).',
      });
      onOpenAuth('verify');
      return;
    }
    if (!liveQuote || liveQuote.items.length === 0) {
      setFeedback({ type: 'error', text: 'Select at least one ticket tier.' });
      return;
    }

    const expected = lockedQuoteTotal ?? liveQuote.totalKobo;
    const res = createOrder(ev.id, quantities, expected, idempotencyKey);
    if (!res.ok || !res.data) {
      if (res.code === 'PRICE_CHANGED') {
        setFeedback({ type: 'warning', text: res.message });
        setLockedQuoteTotal(liveQuote.totalKobo);
        return;
      }
      setFeedback({ type: 'error', text: res.message });
      return;
    }

    setActiveOrder(res.data);
    setFeedback({ type: 'success', text: res.message });

    if (res.data.status === 'pending') {
      const payRes = initiatePayment(res.data.id);
      if (payRes.ok && payRes.data) {
        setActiveAttempt(payRes.data);
        setPaystackModalOpen(true);
      }
    }
  };

  const handleWebhookOutcome = (outcome: 'success' | 'failed' | 'late_success') => {
    if (!syncedOrder || !activeAttempt) return;
    const res = processPaystackWebhook(syncedOrder.id, activeAttempt.reference, outcome);
    setFeedback({
      type: res.ok ? 'success' : 'error',
      text: res.message,
    });
    if (res.ok || res.code === 'UNFULFILLABLE_LATE_PAYMENT') {
      setPaystackModalOpen(false);
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-8 py-8 space-y-8">
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 text-xs font-semibold text-[#5C5852] hover:text-[#161513] cursor-pointer"
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Events
      </button>

      {ev.status === 'suspended' && (
        <div className="p-4 bg-[#FEF2F2] border border-[#FECACA] rounded-lg flex items-start gap-3 text-sm text-[#B91C1C]">
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Event Sales Temporarily Suspended</p>
            <p className="text-xs mt-1">
              New ticket reservations and purchases are blocked while this event is under administrative review. Existing issued tickets remain traceable.
            </p>
          </div>
        </div>
      )}

      {ev.rescheduledAt && (
        <div className="p-4 bg-[#FFFBEB] border border-[#FDE68A] rounded-lg flex items-start gap-3 text-sm text-[#92400E]">
          <Clock className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Rescheduled Event Notice</p>
            <p className="text-xs mt-1">
              This event was updated to {formatDateTime(ev.startAt)}. Existing ticket holders may claim a ticket-price refund in My Tickets until{' '}
              {ev.rescheduleRefundDeadline ? formatShortDate(ev.rescheduleRefundDeadline) : '48h before start'}.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        {/* Left: Event Media & Story */}
        <div className="lg:col-span-7 space-y-8">
          <div className="aspect-16/10 bg-[#121210] rounded-lg overflow-hidden border border-[#E6E2DC]">
            {ev.coverImage ? (
              <img
                src={ev.coverImage}
                alt={ev.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full bg-gradient-to-br from-[#121210] via-[#27241F] to-[#4A3219] p-8 flex flex-col justify-end text-white">
                <span className="text-xs font-mono text-[#D6D0C6]">{ev.category}</span>
                <h2 className="font-display text-3xl font-bold mt-2">{ev.title}</h2>
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C5852]">
              <span>{ev.category}</span>
              <span aria-hidden="true">·</span>
              <span>{ev.city}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">{formatDateTime(ev.startAt)} ({ev.timezone})</span>
            </div>
            <h1 className="font-display text-3xl sm:text-4xl font-bold text-[#161513]">{ev.title}</h1>
            <p className="text-sm font-medium text-[#161513]">
              Venue: {ev.venue} · Hosted by {ev.organizerName}
            </p>
            <p className="text-base text-[#5C5852] leading-relaxed">{ev.description}</p>
          </div>

          <div className="pt-6 border-t border-[#E6E2DC] space-y-3">
            <h2 className="font-display text-lg font-bold text-[#161513]">Attendance &amp; Refund Terms</h2>
            <p className="text-sm text-[#5C5852] leading-relaxed">{ev.faq}</p>
          </div>
        </div>

        {/* Right: Contiguous Sticky Ticket Purchase Module */}
        <aside className="lg:col-span-5 lg:sticky lg:top-24 bg-white border border-[#E6E2DC] rounded-lg p-6 space-y-6">
          <div className="flex items-center justify-between border-b border-[#E6E2DC] pb-4">
            <h2 className="font-display text-xl font-bold text-[#161513]">Select Tickets</h2>
            <span className="text-xs text-[#5C5852] tabular-nums">Max {DEFAULT_PER_ORDER_LIMIT}/order · 20/account</span>
          </div>

          {syncedOrder && syncedOrder.status === 'confirmed' ? (
            <div className="space-y-4">
              <div className="p-4 bg-[#F0FDF4] border border-[#BBF7D0] rounded-md space-y-2 text-[#15803D]">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <CheckCircle2 className="w-4 h-4" />
                  Order Confirmed ({syncedOrder.id})
                </div>
                <p className="text-xs">
                  {syncedOrder.items.reduce((s, i) => s + i.quantity, 0)} signed QR ticket(s) issued to {currentUser?.name}.
                </p>
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={onGoTickets}
                  className="flex-1 py-2.5 text-sm font-semibold bg-[#121210] text-white rounded-md hover:bg-[#2A2824] cursor-pointer"
                >
                  View QR Tickets
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setActiveOrder(null);
                    setActiveAttempt(null);
                    setQuantities({});
                    setFeedback(null);
                  }}
                  className="px-4 py-2.5 text-sm font-semibold border border-[#E6E2DC] rounded-md cursor-pointer"
                >
                  Buy More
                </button>
              </div>
            </div>
          ) : syncedOrder && syncedOrder.status === 'pending' ? (
            <div className="space-y-4">
              <div className="p-4 bg-[#FFFBEB] border border-[#FDE68A] rounded-md space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-[#92400E]">
                  <span>Inventory Held</span>
                  <span className="font-mono tabular-nums">Expires in {formatTimer(countdownSec)}</span>
                </div>
                <p className="text-xs text-[#92400E]">
                  Order {syncedOrder.id} · Total {formatNaira(syncedOrder.totalKobo)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPaystackModalOpen(true)}
                className="w-full py-2.5 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] text-white rounded-md cursor-pointer"
              >
                Open Paystack Checkout
              </button>
              <button
                type="button"
                onClick={() => {
                  cancelPendingOrder(syncedOrder.id);
                  setActiveOrder(null);
                  setActiveAttempt(null);
                }}
                className="w-full py-2 text-xs font-semibold text-[#5C5852] hover:text-[#161513] border border-[#E6E2DC] rounded-md cursor-pointer"
              >
                Cancel Hold &amp; Release Tickets
              </button>
            </div>
          ) : (
            <>
              <div className="divide-y divide-[#E6E2DC]">
                {ev.tiers.map((tier) => {
                  const available = Math.max(0, tier.capacity - tier.soldCount - tier.reservedCount);
                  const qty = quantities[tier.id] || 0;
                  const maxAllowed = Math.min(tier.maxPerOrder, available, DEFAULT_PER_ORDER_LIMIT);
                  return (
                    <div key={tier.id} className="py-4 first:pt-0 last:pb-0 flex items-start justify-between gap-4">
                      <div className="space-y-1">
                        <div className="text-sm font-semibold text-[#161513]">{tier.name}</div>
                        <p className="text-xs text-[#5C5852]">{tier.description}</p>
                        <div className="flex items-center gap-2 text-xs pt-1">
                          <span className="font-mono font-semibold tabular-nums text-[#161513]">
                            {tier.priceKobo === 0 ? 'Free (₦0)' : formatNaira(tier.priceKobo)}
                          </span>
                          <span className="text-[#5C5852]">·</span>
                          <span className="text-[#5C5852] tabular-nums">
                            {available > 0 ? `${available} available` : 'Sold out'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={qty <= 0 || ev.status !== 'published'}
                          onClick={() => adjustQty(tier.id, -1, maxAllowed)}
                          aria-label={`Decrease ${tier.name}`}
                          className="w-8 h-8 rounded border border-[#E6E2DC] flex items-center justify-center disabled:opacity-40 hover:bg-[#F7F5F2] cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="w-6 text-center font-mono text-sm font-semibold tabular-nums">
                          {qty}
                        </span>
                        <button
                          type="button"
                          disabled={qty >= maxAllowed || available === 0 || ev.status !== 'published'}
                          onClick={() => adjustQty(tier.id, 1, maxAllowed)}
                          aria-label={`Increase ${tier.name}`}
                          className="w-8 h-8 rounded border border-[#E6E2DC] flex items-center justify-center disabled:opacity-40 hover:bg-[#F7F5F2] cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Upfront Fee & Total Breakdown */}
              <div className="bg-[#F7F5F2] rounded-md p-4 space-y-2 text-sm">
                <div className="flex items-center justify-between text-[#5C5852]">
                  <span>Ticket Subtotal ({totalSelectedQty})</span>
                  <span className="font-mono tabular-nums">
                    {formatNaira(liveQuote?.subtotalKobo ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#5C5852]">
                  <span>
                    Platform Fee ({liveQuote?.subtotalKobo ? `${activeFeeConfig.percentageBasisPoints / 100}%` : '₦0 on free'})
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatNaira(liveQuote?.feeKobo ?? 0)}
                  </span>
                </div>
                <div className="pt-2 border-t border-[#E6E2DC] flex items-center justify-between font-semibold text-[#161513]">
                  <span>Total Payable</span>
                  <span className="font-mono text-base tabular-nums">
                    {formatNaira(liveQuote?.totalKobo ?? 0)}
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-[#5C5852] leading-relaxed">
                Pre-purchase disclosure: In the event of organizer cancellation or rescheduling, the ticket face value is refundable, while the platform fee is non-refundable per agreed policy (subject to applicable Nigerian law).
              </p>

              {feedback && (
                <div
                  className={`p-3 text-xs rounded border ${
                    feedback.type === 'error'
                      ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                      : feedback.type === 'warning'
                        ? 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                        : 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <button
                type="button"
                disabled={ev.status !== 'published' || totalSelectedQty === 0}
                onClick={handleCheckout}
                className="w-full py-3 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] disabled:opacity-45 rounded-md transition-colors cursor-pointer flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                {!currentUser
                  ? 'Sign In to Checkout'
                  : !currentUser.emailVerifiedAt
                    ? 'Verify Email OTP to Checkout'
                    : liveQuote && liveQuote.totalKobo === 0
                      ? 'Confirm Free Order'
                      : `Reserve & Pay ${formatNaira(liveQuote?.totalKobo ?? 0)}`}
              </button>
            </>
          )}
        </aside>
      </div>

      {/* Paystack Hosted Checkout Sandbox Modal */}
      {paystackModalOpen && syncedOrder && activeAttempt && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Paystack Checkout Simulation"
        >
          <div className="bg-white border border-[#E6E2DC] rounded-lg max-w-md w-full p-6 space-y-5">
            <div className="flex items-center justify-between border-b border-[#E6E2DC] pb-3">
              <div>
                <p className="text-xs font-mono text-[#5C5852]">Paystack Merchant-of-Record Sandbox</p>
                <h3 className="font-display text-lg font-bold text-[#161513] mt-0.5">
                  {formatNaira(syncedOrder.totalKobo)}
                </h3>
              </div>
              <span className="text-xs font-mono text-[#5C5852]">{activeAttempt.reference}</span>
            </div>

            <p className="text-xs text-[#5C5852] leading-relaxed">
              Paystack collects full checkout proceeds into the central platform account and dispatches an HMAC-SHA512 signed <code className="font-mono">charge.success</code> webhook for server verification.
            </p>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={() => handleWebhookOutcome('success')}
                className="w-full py-2.5 text-sm font-semibold text-white bg-[#15803D] hover:bg-[#166534] rounded-md cursor-pointer"
              >
                Simulate Successful Payment &amp; Webhook
              </button>
              <button
                type="button"
                onClick={() => handleWebhookOutcome('failed')}
                className="w-full py-2.5 text-xs font-semibold text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] hover:bg-[#FEE2E2] rounded-md cursor-pointer"
              >
                Simulate Bank Decline (Failed Payment)
              </button>
              <button
                type="button"
                onClick={() => handleWebhookOutcome('late_success')}
                className="w-full py-2.5 text-xs font-semibold text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] hover:bg-[#FEF3C7] rounded-md cursor-pointer"
              >
                Simulate Late Payment After Hold Expiry (DEC-022)
              </button>
              <button
                type="button"
                onClick={() => setPaystackModalOpen(false)}
                className="w-full py-2 text-xs font-medium text-[#5C5852] hover:text-[#161513] cursor-pointer"
              >
                Return to Order Summary
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
