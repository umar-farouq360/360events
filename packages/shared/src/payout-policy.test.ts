import { describe, expect, it } from 'vitest';
import { FINAL_PAYOUT_FLOOR_KOBO, meetsPayoutThreshold } from './payout-policy';

const MINIMUM = 1_000_000;

describe('meetsPayoutThreshold', () => {
  it('enforces the configured minimum before the event', () => {
    expect(meetsPayoutThreshold('pre_event', MINIMUM - 1, MINIMUM)).toBe(false);
    expect(meetsPayoutThreshold('pre_event', MINIMUM, MINIMUM)).toBe(true);
  });

  it('waives the minimum for the final payout but not the floor', () => {
    expect(meetsPayoutThreshold('post_event_reserve', FINAL_PAYOUT_FLOOR_KOBO, MINIMUM)).toBe(true);
    expect(meetsPayoutThreshold('post_event_reserve', FINAL_PAYOUT_FLOOR_KOBO - 1, MINIMUM)).toBe(false);
  });

  it('never pays zero or negative amounts', () => {
    expect(meetsPayoutThreshold('post_event_reserve', 0, 0)).toBe(false);
  });
});
