import { describe, expect, it } from 'vitest';
import { calculateFeeKobo, divideRoundHalfUp, formatNaira, isValidKobo, nairaToKobo } from './money';

describe('divideRoundHalfUp', () => {
  it('rounds ties up and sub-ties down', () => {
    expect(divideRoundHalfUp(5, 10)).toBe(1); // 0.5 -> 1
    expect(divideRoundHalfUp(4, 10)).toBe(0); // 0.4 -> 0
    expect(divideRoundHalfUp(15, 10)).toBe(2); // 1.5 -> 2
    expect(divideRoundHalfUp(14, 10)).toBe(1);
    expect(divideRoundHalfUp(0, 10_000)).toBe(0);
  });

  it('is exact near the top of the safe-integer range', () => {
    const n = Number.MAX_SAFE_INTEGER - (Number.MAX_SAFE_INTEGER % 10_000);
    expect(divideRoundHalfUp(n, 10_000)).toBe(n / 10_000);
  });

  it('rejects bad input', () => {
    expect(() => divideRoundHalfUp(-1, 10)).toThrow(RangeError);
    expect(() => divideRoundHalfUp(1.5, 10)).toThrow(RangeError);
    expect(() => divideRoundHalfUp(1, 0)).toThrow(RangeError);
  });
});

describe('calculateFeeKobo (DEC-001..003)', () => {
  const fivePercent = { percentageBasisPoints: 500, fixedKobo: 0 };

  it('charges 5% on the order subtotal', () => {
    expect(calculateFeeKobo(1_000_000, fivePercent)).toBe(50_000); // N10,000 -> N500
  });

  it('rounds half up to the nearest kobo', () => {
    // 5% of 10 kobo = 0.5 -> 1 ; 5% of 9 kobo = 0.45 -> 0 ; 5% of 30 = 1.5 -> 2
    expect(calculateFeeKobo(10, fivePercent)).toBe(1);
    expect(calculateFeeKobo(9, fivePercent)).toBe(0);
    expect(calculateFeeKobo(30, fivePercent)).toBe(2);
  });

  it('adds the optional fixed component after the percentage', () => {
    expect(calculateFeeKobo(1_000_000, { percentageBasisPoints: 500, fixedKobo: 10_000 })).toBe(60_000);
  });

  it('charges nothing on a free order, even with a fixed fee configured (DEC-002)', () => {
    expect(calculateFeeKobo(0, { percentageBasisPoints: 500, fixedKobo: 10_000 })).toBe(0);
  });

  it('rejects invalid subtotals and policies instead of guessing', () => {
    expect(() => calculateFeeKobo(-1, fivePercent)).toThrow(RangeError);
    expect(() => calculateFeeKobo(10.5, fivePercent)).toThrow(RangeError);
    expect(() => calculateFeeKobo(100, { percentageBasisPoints: 10_001, fixedKobo: 0 })).toThrow(RangeError);
    expect(() => calculateFeeKobo(100, { percentageBasisPoints: 1.5, fixedKobo: 0 })).toThrow(RangeError);
    expect(() => calculateFeeKobo(100, { percentageBasisPoints: 500, fixedKobo: -1 })).toThrow(RangeError);
  });

  it('refuses amounts whose intermediate product would lose precision', () => {
    expect(() => calculateFeeKobo(Number.MAX_SAFE_INTEGER, fivePercent)).toThrow(RangeError);
  });
});

describe('nairaToKobo', () => {
  it('parses human-typed amounts without float error', () => {
    expect(nairaToKobo('1500')).toBe(150_000);
    expect(nairaToKobo('1,500.50')).toBe(150_050);
    expect(nairaToKobo('1.005')).toBeNull(); // 3 decimals is not a valid naira amount
    expect(nairaToKobo('1.1')).toBe(110);
    expect(nairaToKobo(19.99)).toBe(1999); // 19.99 * 100 === 1998.9999999999998 in floats
    expect(nairaToKobo(0)).toBe(0);
  });

  it('rejects junk', () => {
    for (const bad of ['', ' ', '-5', 'abc', '1e3', '1.2.3', NaN, Infinity]) {
      expect(nairaToKobo(bad as string | number)).toBeNull();
    }
  });
});

describe('isValidKobo', () => {
  it('accepts only non-negative safe integers', () => {
    expect(isValidKobo(0)).toBe(true);
    expect(isValidKobo(199)).toBe(true);
    expect(isValidKobo(-1)).toBe(false);
    expect(isValidKobo(1.5)).toBe(false);
    expect(isValidKobo('100')).toBe(false);
    expect(isValidKobo(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
  });
});

describe('formatNaira', () => {
  // Intl inserts non-breaking spaces on some ICU builds; normalise before comparing.
  const clean = (s: string) => s.replace(/\u00a0/g, ' ');

  it('hides kobo when the amount is whole naira', () => {
    expect(clean(formatNaira(150_000))).toBe('₦1,500');
    expect(clean(formatNaira(0))).toBe('₦0');
  });

  it('shows two decimals when there are kobo', () => {
    expect(clean(formatNaira(150_050))).toBe('₦1,500.50');
  });
});
