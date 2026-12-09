/**
 * Compatibility shim (Phase 1).
 *
 * Money math, formatting, limits and the bank list now live in @360events/shared so
 * the API and the browser compute identical numbers. This file re-exports them under
 * the old import path so no component has to change yet.
 *
 * `simpleHash` and `buildSignedCredential` stay here ON PURPOSE: they only power the
 * in-browser prototype (platformStore). They are insecure by design (non-cryptographic
 * hash, Math.random) and are deleted in Phase 5 when platformStore is replaced by the
 * API. Never move them into the shared package.
 */
export {
  DEFAULT_PER_CUSTOMER_EVENT_LIMIT,
  DEFAULT_PER_ORDER_LIMIT,
  NIGERIAN_BANKS,
  PAYMENT_GRACE_MS,
  RESERVATION_DURATION_MS,
  calculateFeeKobo,
  formatDateTime,
  formatNaira,
  formatShortDate,
  normalizeEmail,
} from '@360events/shared';

/** @deprecated Prototype only. The API uses Argon2id for passwords and HMAC-SHA256 for tickets. */
export function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

/** @deprecated Prototype only. Server-side HMAC signing replaces this in Phase 4. */
export function buildSignedCredential(ticketId: string, eventId: string): {
  credentialCode: string;
  signature: string;
} {
  const randomSuffix = Math.random().toString(36).slice(2, 7).toUpperCase();
  const credentialCode = `360-${eventId.slice(-3).toUpperCase()}-${ticketId.slice(-4).toUpperCase()}-${randomSuffix}`;
  const signature = `SIG-${simpleHash(`${credentialCode}:${eventId}:360EVENTS`)}`;
  return { credentialCode, signature };
}
