import React, { useEffect, useState } from 'react';
import { ArrowLeft, AlertTriangle, Clock, CheckCircle2, Lock, Minus, Plus } from 'lucide-react';
import {
  DEFAULT_PER_CUSTOMER_EVENT_LIMIT,
  DEFAULT_PER_ORDER_LIMIT,
  formatDateTime,
  formatNaira,
  formatShortDate,
  type Order,
  type OrderQuoteInput,
} from '@360events/shared';
import { useCurrentUser } from '../api/auth';
import { errorText } from '../api/client';
import { usePublicEvent } from '../api/events';
import {
  isPriceChanged,
  newIdempotencyKey,
  useCancelOrder,
  useCreateOrder,
  useOrderQuote,
  usePayOrder,
} from '../api/orders';

interface EventDetailCheckoutProps {
  eventId: string;
  onBack: () => void;
  onOpenAuth: (mode?: 'login' | 'register' | 'verify') => void;
  onGoTickets: () => void;
}

interface Feedback {
  type: 'error' | 'warning';
  text: string;
}

export const EventDetailCheckout: React.FC<EventDetailCheckoutProps> = ({
  eventId,
  onBack,
  onOpenAuth,
  onGoTickets,
}) => {
  const currentUser = useCurrentUser().data ?? null;
  const eventQuery = usePublicEvent(eventId);
  const ev = eventQuery.data;

  const [quantities, setQuantities] = useState<Record<string, number>>({});
  // One key per cart: a double-click or retry returns the same order instead of reserving twice.
  const [idempotencyKey, setIdempotencyKey] = useState<string>(newIdempotencyKey);
  const [order, setOrder] = useState<Order | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);

  const items = Object.entries(quantities)
    .filter(([, quantity]) => quantity > 0)
    .map(([tierId, quantity]) => ({ tierId, quantity }));
  const quoteInput: OrderQuoteInput | null = ev !== undefined && items.length > 0 ? { eventId: ev.id, items } : null;
  const quoteQuery = useOrderQuote(quoteInput);
  const quote = quoteInput === null ? undefined : quoteQuery.data;
  const quoteReady = quote !== undefined && !quoteQuery.isPlaceholderData && !quoteQuery.isError;

  const createOrder = useCreateOrder();
  const payOrder = usePayOrder();
  const cancelOrder = useCancelOrder();
  const busy = createOrder.isPending || payOrder.isPending || cancelOrder.isPending;

  useEffect(() => {
    if (order === null || order.status !== 'pending') return;
    const deadline = Math.max(
      Date.parse(order.reservationExpiresAt),
      Date.parse(order.paymentGraceUntil ?? order.reservationExpiresAt),
    );
    const tick = () => setSecondsLeft(Math.max(0, Math.floor((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [order]);

  if (ev === undefined) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-16 text-center space-y-4">
        <p className="font-display text-xl font-bold" role="status">
          {eventQuery.isPending ? 'Loading event…' : errorText(eventQuery.error)}
        </p>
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

  const startOver = () => {
    setOrder(null);
    setFeedback(null);
    setIdempotencyKey(newIdempotencyKey());
  };

  const pay = (orderId: string) => {
    payOrder.mutate(orderId, { onError: (error) => setFeedback({ type: 'error', text: errorText(error) }) });
  };

  const totalSelectedQty = Object.values(quantities).reduce((s, q) => s + q, 0);

  const adjustQty = (tierId: string, delta: number, maxAllowed: number) => {
    setFeedback(null);
    setQuantities((prev) => ({ ...prev, [tierId]: Math.max(0, Math.min(maxAllowed, (prev[tierId] ?? 0) + delta)) }));
    setIdempotencyKey(newIdempotencyKey());
  };

  const handleCheckout = () => {
    if (!currentUser) {
      onOpenAuth('login');
      return;
    }
    if (!currentUser.emailVerifiedAt) {
      setFeedback({ type: 'warning', text: 'Verify your email with the 6-digit code before you check out.' });
      onOpenAuth('verify');
      return;
    }
    if (quoteInput === null || quote === undefined || !quoteReady) return;

    setFeedback(null);
    createOrder.mutate(
      { ...quoteInput, expectedTotalKobo: quote.totalKobo, idempotencyKey },
      {
        onSuccess: (created) => {
          // A retried key can return an order whose hold has already ended.
          if (created.status !== 'pending' && created.status !== 'confirmed') {
            setIdempotencyKey(newIdempotencyKey());
            setFeedback({ type: 'warning', text: 'That reservation has ended. Select Reserve again.' });
            return;
          }
          setOrder(created);
          if (created.status === 'pending') pay(created.id);
        },
        onError: (error) => {
          if (isPriceChanged(error)) {
            void quoteQuery.refetch();
            setFeedback({ type: 'warning', text: 'The price changed. Check the new total, then confirm again.' });
            return;
          }
          setFeedback({ type: 'error', text: errorText(error) });
        },
      },
    );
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
            <span className="text-xs text-[#5C5852] tabular-nums">Max {DEFAULT_PER_ORDER_LIMIT}/order · {DEFAULT_PER_CUSTOMER_EVENT_LIMIT}/account</span>
          </div>

          {order?.status === 'confirmed' ? (
            <div className="space-y-4">
              <div className="p-4 bg-[#F0FDF4] border border-[#BBF7D0] rounded-md space-y-2 text-[#15803D]">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <CheckCircle2 className="w-4 h-4" />
                  Order confirmed
                </div>
                <p className="text-xs">
                  {order.items.reduce((s, i) => s + i.quantity, 0)} signed QR ticket(s) issued to {currentUser?.name}.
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
                    setQuantities({});
                    startOver();
                  }}
                  className="px-4 py-2.5 text-sm font-semibold border border-[#E6E2DC] rounded-md cursor-pointer"
                >
                  Buy More
                </button>
              </div>
            </div>
          ) : order?.status === 'pending' ? (
            <div className="space-y-4">
              <div className="p-4 bg-[#FFFBEB] border border-[#FDE68A] rounded-md space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-[#92400E]">
                  <span>{secondsLeft > 0 ? 'Tickets held for you' : 'Hold expired'}</span>
                  {secondsLeft > 0 && (
                    <span className="font-mono tabular-nums">Expires in {formatTimer(secondsLeft)}</span>
                  )}
                </div>
                <p className="text-xs text-[#92400E]">Total {formatNaira(order.totalKobo)}</p>
              </div>
              {feedback && (
                <p role="alert" className="text-xs text-[#B91C1C]">
                  {feedback.text}
                </p>
              )}
              {secondsLeft > 0 ? (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => pay(order.id)}
                    className="w-full py-2.5 text-sm font-semibold bg-[#B45309] hover:bg-[#92400E] disabled:opacity-45 text-white rounded-md cursor-pointer"
                  >
                    {payOrder.isPending ? 'Opening Paystack…' : 'Pay with Paystack'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      cancelOrder.mutate(order.id, {
                        onSuccess: startOver,
                        onError: (error) => setFeedback({ type: 'error', text: errorText(error) }),
                      })
                    }
                    className="w-full py-2 text-xs font-semibold text-[#5C5852] hover:text-[#161513] border border-[#E6E2DC] rounded-md disabled:opacity-45 cursor-pointer"
                  >
                    Cancel Hold &amp; Release Tickets
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={startOver}
                  className="w-full py-2.5 text-sm font-semibold bg-[#121210] text-white rounded-md cursor-pointer"
                >
                  Start again
                </button>
              )}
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
                    {formatNaira(quote?.subtotalKobo ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[#5C5852]">
                  <span>
                    Platform Fee ({quote?.subtotalKobo ? `${quote.feePercentageBps / 100}%` : '₦0 on free'})
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatNaira(quote?.feeKobo ?? 0)}
                  </span>
                </div>
                <div className="pt-2 border-t border-[#E6E2DC] flex items-center justify-between font-semibold text-[#161513]">
                  <span>Total Payable</span>
                  <span className="font-mono text-base tabular-nums">
                    {formatNaira(quote?.totalKobo ?? 0)}
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-[#5C5852] leading-relaxed">
                Pre-purchase disclosure: In the event of organizer cancellation or rescheduling, the ticket face value is refundable, while the platform fee is non-refundable per agreed policy (subject to applicable Nigerian law).
              </p>

              {quoteQuery.isError && quoteInput !== null && (
                <p role="alert" className="text-xs text-[#B91C1C]">
                  {errorText(quoteQuery.error)}
                </p>
              )}

              {feedback && (
                <div
                  role="alert"
                  className={`p-3 text-xs rounded border ${
                    feedback.type === 'error'
                      ? 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
                      : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                  }`}
                >
                  {feedback.text}
                </div>
              )}

              <button
                type="button"
                disabled={ev.status !== 'published' || totalSelectedQty === 0 || busy || (currentUser?.emailVerifiedAt != null && !quoteReady)}
                onClick={handleCheckout}
                className="w-full py-3 text-sm font-semibold text-white bg-[#B45309] hover:bg-[#92400E] disabled:opacity-45 rounded-md transition-colors cursor-pointer flex items-center justify-center gap-2"
              >
                <Lock className="w-4 h-4" />
                {busy
                  ? 'Reserving…'
                  : !currentUser
                  ? 'Sign In to Checkout'
                  : !currentUser.emailVerifiedAt
                    ? 'Verify Email OTP to Checkout'
                    : quote?.totalKobo === 0
                      ? 'Confirm Free Order'
                      : `Reserve & Pay ${formatNaira(quote?.totalKobo ?? 0)}`}
              </button>
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
