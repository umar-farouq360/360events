/**
 * Business constants shared by the API, the worker and the web app.
 * Values come from business-requirements-and-rules.md (DEC-016, DEC-017).
 */

/** DEC-017: default per-order cap (a tier's own `maxPerOrder` may be lower, never higher). */
export const DEFAULT_PER_ORDER_LIMIT = 10;

/** DEC-017: cap across all of one customer's active orders for a single event. */
export const DEFAULT_PER_CUSTOMER_EVENT_LIMIT = 20;

/** DEC-016: unpaid reservation hold. */
export const RESERVATION_DURATION_MS = 10 * 60 * 1000;

/** DEC-016: extra time granted once the customer starts paying (3-D Secure / OTP delays). */
export const PAYMENT_GRACE_MS = 5 * 60 * 1000;

/** Largest integer JS represents exactly. Every kobo value must stay below this. */
export const MAX_SAFE_KOBO = Number.MAX_SAFE_INTEGER;

/** 10,000 basis points = 100%. */
export const BASIS_POINTS_DENOMINATOR = 10_000;

/**
 * Seed / fallback bank list carried over from the prototype.
 *
 * Do NOT treat this as authoritative for real NUBAN resolution: Paystack's
 * `GET /bank?country=nigeria` is the source of truth for bank codes. The API
 * will fetch and cache that list in Phase 3; this stays for seeds and tests.
 */
export const NIGERIAN_BANKS = [
  { code: '058', name: 'Guaranty Trust Bank (GTBank)' },
  { code: '044', name: 'Access Bank' },
  { code: '057', name: 'Zenith Bank' },
  { code: '033', name: 'United Bank for Africa (UBA)' },
  { code: '011', name: 'First Bank of Nigeria' },
  { code: '035', name: 'Wema Bank' },
  { code: '232', name: 'Sterling Bank' },
  { code: '070', name: 'Fidelity Bank' },
  { code: '100', name: 'SunTrust / Kuda MFB' },
] as const;
