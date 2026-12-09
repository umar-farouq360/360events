/**
 * Integer-kobo money math (DEC-003).
 *
 * Every amount is a non-negative integer number of kobo (1 NGN = 100 kobo).
 * No floating-point money anywhere: the fee is computed with integer division
 * and an explicit half-up tie-break, so the API, the worker and the browser
 * quote byte-identical numbers.
 */
import { BASIS_POINTS_DENOMINATOR, MAX_SAFE_KOBO } from './constants';
import type { FeeConfig } from './types';

/** The only fields of a fee policy that affect arithmetic. */
export type FeeRule = Pick<FeeConfig, 'percentageBasisPoints' | 'fixedKobo'>;

export function isValidKobo(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Throws unless `value` is a non-negative safe integer. Use at every money boundary. */
export function assertKobo(value: unknown, label = 'amount'): asserts value is number {
  if (!isValidKobo(value)) {
    throw new RangeError(`${label} must be a non-negative integer number of kobo, got ${String(value)}`);
  }
}

/** round(numerator / denominator), ties rounded up. Integers only, so no float error. */
export function divideRoundHalfUp(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || numerator < 0) {
    throw new RangeError(`numerator must be a non-negative safe integer, got ${numerator}`);
  }
  if (!Number.isSafeInteger(denominator) || denominator <= 0) {
    throw new RangeError(`denominator must be a positive safe integer, got ${denominator}`);
  }
  const remainder = numerator % denominator;
  const quotient = (numerator - remainder) / denominator; // exact: numerator - remainder is a multiple
  return remainder * 2 >= denominator ? quotient + 1 : quotient;
}

/**
 * Platform fee for one order (DEC-001, DEC-002, DEC-003).
 *  - Evaluated on the order's combined subtotal, not per ticket.
 *  - A zero subtotal always yields a zero fee (free orders never pay a fixed fee).
 */
export function calculateFeeKobo(subtotalKobo: number, rule: FeeRule): number {
  if (subtotalKobo === 0) return 0;
  assertKobo(subtotalKobo, 'subtotalKobo');
  if (
    !Number.isInteger(rule.percentageBasisPoints) ||
    rule.percentageBasisPoints < 0 ||
    rule.percentageBasisPoints > BASIS_POINTS_DENOMINATOR
  ) {
    throw new RangeError(`percentageBasisPoints must be an integer in 0..10000, got ${rule.percentageBasisPoints}`);
  }
  assertKobo(rule.fixedKobo ?? 0, 'fixedKobo');

  const product = subtotalKobo * rule.percentageBasisPoints;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError('subtotal × basis points exceeds the safe integer range');
  }
  const total = divideRoundHalfUp(product, BASIS_POINTS_DENOMINATOR) + (rule.fixedKobo ?? 0);
  if (total > MAX_SAFE_KOBO) throw new RangeError('fee exceeds the safe integer range');
  return total;
}

/**
 * Parse a naira amount typed by a human ("1500", "1,500.50", 1500.5) into kobo
 * WITHOUT floating-point multiplication. `Math.round(1.005 * 100)` is 100, not 101;
 * this returns 101. Returns `null` for anything that is not a valid amount
 * (negative, more than 2 decimals, NaN, empty).
 */
export function nairaToKobo(input: string | number): number | null {
  const text = typeof input === 'number' ? (Number.isFinite(input) ? String(input) : '') : input;
  const cleaned = text.trim().replace(/,/g, '');
  if (cleaned === '' || cleaned.includes('e') || cleaned.includes('E')) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const kobo = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(kobo) ? kobo : null;
}

export function formatNaira(kobo: number): string {
  const naira = kobo / 100;
  const hasKobo = kobo % 100 !== 0;
  return new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: hasKobo ? 2 : 0,
    maximumFractionDigits: hasKobo ? 2 : 0,
  }).format(naira);
}
