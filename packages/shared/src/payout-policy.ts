import type { PayoutMilestone } from './enums';

/**
 * DEC-009 (amended): the configured minimum payout does not apply to an event's final payout, so small
 * balances are not stranded. The waiver stops at this floor (NGN 500), below which a Paystack transfer fee
 * is a disproportionate share of the money. A balance under the floor is left for an admin to write off.
 */
export const FINAL_PAYOUT_FLOOR_KOBO = 50_000;

export function meetsPayoutThreshold(milestone: PayoutMilestone, amountKobo: number, minimumPayoutKobo: number): boolean {
  if (amountKobo <= 0) return false;
  return amountKobo >= (milestone === 'post_event_reserve' ? FINAL_PAYOUT_FLOOR_KOBO : minimumPayoutKobo);
}
