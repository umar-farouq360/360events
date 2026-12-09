/** Email uniqueness policy (§5.1): trimmed, lower-cased. Used by the API and the forms. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
