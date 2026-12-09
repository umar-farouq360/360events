import { describe, expect, it } from 'vitest';
import {
  EVENT_STATUSES,
  ORDER_STATUSES,
  ORGANIZER_APPLICATION_STATUSES,
  PAYMENT_ATTEMPT_STATUSES,
  PAYOUT_STATUSES,
  REFUND_STATUSES,
} from './enums';
import {
  EVENT_TRANSITIONS,
  InvalidTransitionError,
  ORDER_TRANSITIONS,
  ORGANIZER_APPLICATION_TRANSITIONS,
  PAYMENT_ATTEMPT_TRANSITIONS,
  PAYOUT_TRANSITIONS,
  REFUND_TRANSITIONS,
  assertTransition,
  canTransition,
  isTerminal,
  type TransitionMap,
} from './state-machines';

const machines: Array<[string, readonly string[], TransitionMap<any>]> = [
  ['organizer application', ORGANIZER_APPLICATION_STATUSES, ORGANIZER_APPLICATION_TRANSITIONS],
  ['event', EVENT_STATUSES, EVENT_TRANSITIONS],
  ['order', ORDER_STATUSES, ORDER_TRANSITIONS],
  ['payment attempt', PAYMENT_ATTEMPT_STATUSES, PAYMENT_ATTEMPT_TRANSITIONS],
  ['refund', REFUND_STATUSES, REFUND_TRANSITIONS],
  ['payout', PAYOUT_STATUSES, PAYOUT_TRANSITIONS],
];

describe.each(machines)('%s transitions', (_name, statuses, map) => {
  it('defines a row for every status and only targets real statuses', () => {
    expect(Object.keys(map).sort()).toEqual([...statuses].sort());
    for (const targets of Object.values(map) as string[][]) {
      for (const t of targets) expect(statuses).toContain(t);
    }
  });

  it('never lists a self-transition or a duplicate target', () => {
    for (const [from, targets] of Object.entries(map) as Array<[string, string[]]>) {
      expect(targets).not.toContain(from);
      expect(new Set(targets).size).toBe(targets.length);
    }
  });
});

describe('business-rule spot checks (§21)', () => {
  it('event: approval and publication are separate steps (DEC-027)', () => {
    expect(canTransition(EVENT_TRANSITIONS, 'pending_review', 'approved')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'pending_review', 'published')).toBe(false);
    expect(canTransition(EVENT_TRANSITIONS, 'approved', 'published')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'draft', 'published')).toBe(false);
  });

  it('event: cancelled is terminal and is not just a suspension', () => {
    expect(isTerminal(EVENT_TRANSITIONS, 'cancelled')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'approved', 'cancelled')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'cancelled', 'suspended')).toBe(false);
    expect(canTransition(EVENT_TRANSITIONS, 'suspended', 'published')).toBe(true);
  });

  it('organizer application: submission alone never reaches approved (invariant 20)', () => {
    expect(canTransition(ORGANIZER_APPLICATION_TRANSITIONS, 'submitted', 'approved')).toBe(false);
    expect(canTransition(ORGANIZER_APPLICATION_TRANSITIONS, 'under_review', 'approved')).toBe(true);
  });

  it('order: refunds never change fulfilment status; late payment has exactly two exits (DEC-022)', () => {
    expect(ORDER_TRANSITIONS.expired).toEqual(['confirmed', 'unfulfillable_late_payment']);
    expect(canTransition(ORDER_TRANSITIONS, 'confirmed', 'cancelled')).toBe(false);
    expect(canTransition(ORDER_TRANSITIONS, 'confirmed', 'completed')).toBe(true);
  });

  it('refund: approval is not execution; failed can retry (invariant 16)', () => {
    expect(canTransition(REFUND_TRANSITIONS, 'requested', 'succeeded')).toBe(false);
    expect(canTransition(REFUND_TRANSITIONS, 'approved', 'succeeded')).toBe(false);
    expect(canTransition(REFUND_TRANSITIONS, 'failed', 'processing')).toBe(true);
  });

  it('payout: nothing reaches processing without passing eligible; paid is final (invariant 18)', () => {
    expect(canTransition(PAYOUT_TRANSITIONS, 'pending', 'processing')).toBe(false);
    expect(canTransition(PAYOUT_TRANSITIONS, 'on_hold', 'processing')).toBe(false);
    expect(canTransition(PAYOUT_TRANSITIONS, 'eligible', 'processing')).toBe(true);
    expect(isTerminal(PAYOUT_TRANSITIONS, 'paid')).toBe(true);
  });

  it('payment attempt: a failed attempt can never become successful', () => {
    expect(canTransition(PAYMENT_ATTEMPT_TRANSITIONS, 'failed', 'successful')).toBe(false);
    expect(canTransition(PAYMENT_ATTEMPT_TRANSITIONS, 'abandoned', 'successful')).toBe(true);
  });
});

describe('assertTransition', () => {
  it('passes silently for legal moves and throws a typed error otherwise', () => {
    expect(() => assertTransition('event', EVENT_TRANSITIONS, 'draft', 'pending_review')).not.toThrow();
    try {
      assertTransition('event', EVENT_TRANSITIONS, 'draft', 'published');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(InvalidTransitionError);
      expect((err as InvalidTransitionError).code).toBe('INVALID_TRANSITION');
      expect((err as Error).message).toBe('event: transition draft -> published is not allowed');
    }
  });
});
