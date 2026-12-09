/**
 * Allowed status transitions (business rules §21).
 *
 * Each map is typed `Record<Status, readonly Status[]>`, so adding a status to
 * `enums.ts` without deciding its transitions is a compile error.
 *
 * Every transition not in §21 is tagged `EXTENSION` with the reason, so
 * deviations from the written spec are visible and reviewable in one place.
 * Terminal states map to `[]`.
 *
 * These maps say what is LEGAL. They do not replace database-level guards:
 * the API still performs `UPDATE ... WHERE status = <expected>` so two racing
 * requests cannot both win a transition.
 */
import type {
  EventStatus,
  OrderStatus,
  OrganizerApplicationStatus,
  PaymentAttemptStatus,
  PayoutStatus,
  RefundStatus,
} from './enums';

export type TransitionMap<S extends string> = Readonly<Record<S, readonly S[]>>;

/** §21.1 */
export const ORGANIZER_APPLICATION_TRANSITIONS: TransitionMap<OrganizerApplicationStatus> = {
  draft: ['submitted', 'withdrawn'],
  submitted: ['under_review', 'withdrawn'],
  under_review: ['approved', 'rejected', 'additional_information_required'],
  additional_information_required: ['under_review'],
  approved: [],
  rejected: [], // a rejected applicant files a NEW application; rows stay immutable
  withdrawn: [],
};

/** §21.2, §7.2–7.5 */
export const EVENT_TRANSITIONS: TransitionMap<EventStatus> = {
  draft: ['pending_review'],
  pending_review: ['approved', 'changes_requested', 'rejected'],
  changes_requested: ['pending_review'],
  // EXTENSION: DEC-021 lets an organizer cancel a 0-sales event directly without publishing it first.
  approved: ['published', 'cancelled'],
  published: ['suspended', 'cancelled', 'completed'],
  suspended: ['published', 'cancelled'],
  completed: [],
  cancelled: [],
  rejected: [],
};

/**
 * §21.3, §8.3
 * The two `expired`/`cancelled` → late-payment rows are the DEC-022 recovery paths:
 * a verified payment can arrive after the reservation is gone.
 */
export const ORDER_TRANSITIONS: TransitionMap<OrderStatus> = {
  pending: ['confirmed', 'cancelled', 'expired'],
  confirmed: ['completed'],
  completed: [],
  cancelled: [
    // EXTENSION: payment succeeds after the customer cancelled (or the event was
    // cancelled). §8.3 only covers "expired". Refunding 100% is the safe default.
    'unfulfillable_late_payment',
  ],
  expired: [
    'confirmed', // §8.3.1 inventory still available -> reclaim and issue tickets
    'unfulfillable_late_payment', // §8.3.2 sold out -> automatic 100% refund
  ],
  unfulfillable_late_payment: [],
};

/**
 * §21.4
 * EXTENSION: a Paystack webhook is not ordered with our own redirect/verify calls,
 * so `charge.success` can legitimately land while our row is still `pending`.
 * Without these edges an idempotent webhook handler would have to throw on a valid event.
 * Also `abandoned -> successful`: a customer can still pay a link they left open
 * (this is exactly the DEC-022 late-payment scenario).
 */
export const PAYMENT_ATTEMPT_TRANSITIONS: TransitionMap<PaymentAttemptStatus> = {
  pending: ['processing', 'pending_verification', 'successful', 'failed', 'abandoned'],
  processing: ['successful', 'failed', 'abandoned', 'pending_verification'],
  pending_verification: ['successful', 'failed'],
  abandoned: ['successful'],
  successful: [],
  failed: [],
  not_required: [],
};

/** §21.5 */
export const REFUND_TRANSITIONS: TransitionMap<RefundStatus> = {
  requested: ['approved', 'rejected'],
  approved: ['processing'],
  processing: ['succeeded', 'failed'],
  failed: ['processing'], // safe retry with the provider idempotency key
  succeeded: [],
  rejected: [],
};

/** §21.6 */
export const PAYOUT_TRANSITIONS: TransitionMap<PayoutStatus> = {
  pending: [
    'eligible',
    'on_hold',
    // EXTENSION: §7.5(4) says a cancelled event's payout allocations are "frozen and reversed".
    'cancelled',
  ],
  eligible: ['processing', 'on_hold', 'cancelled'],
  processing: ['paid', 'failed'],
  failed: ['processing'],
  on_hold: [
    // EXTENSION: §21.6 defines how a hold is applied but not how it is released.
    // Releasing to `pending` lets the sla-monitor re-evaluate eligibility.
    'pending',
    'eligible',
    'cancelled',
  ],
  paid: [],
  cancelled: [],
};

export class InvalidTransitionError extends Error {
  readonly code = 'INVALID_TRANSITION';
  constructor(
    readonly machine: string,
    readonly from: string,
    readonly to: string,
  ) {
    super(`${machine}: transition ${from} -> ${to} is not allowed`);
    this.name = 'InvalidTransitionError';
  }
}

export function canTransition<S extends string>(map: TransitionMap<S>, from: S, to: S): boolean {
  return map[from].includes(to);
}

export function assertTransition<S extends string>(
  machine: string,
  map: TransitionMap<S>,
  from: S,
  to: S,
): void {
  if (!canTransition(map, from, to)) throw new InvalidTransitionError(machine, from, to);
}

export function isTerminal<S extends string>(map: TransitionMap<S>, status: S): boolean {
  return map[status].length === 0;
}
