/**
 * Compatibility shim (Phase 1).
 *
 * Public DTO types now live in @360events/shared and are re-exported here so existing
 * imports keep working. The three types below are the prototype's secret-carrying or
 * browser-only shapes; they exist only until platformStore is replaced in Phase 5.
 */
import type { PublicUser, ScannerPinIssued } from '@360events/shared';

export * from '@360events/shared';

/** Prototype-only: the in-memory store keeps password hashes and TOTP secrets in the browser. */
export interface User extends PublicUser {
  passwordHash: string;
  totpSecret: string;
}

/** Prototype-only: the store keeps the plaintext PIN. The API returns it once, then stores a hash. */
export type ScannerPin = ScannerPinIssued;

/** Prototype-only: the real API sends email through Resend; this powers the dev inbox drawer. */
export interface SimulatedEmail {
  id: string;
  toEmail: string;
  subject: string;
  body: string;
  otpCode?: string;
  category: 'verification' | 'order' | 'event_update' | 'refund' | 'payout';
  createdAt: string;
  read: boolean;
}
