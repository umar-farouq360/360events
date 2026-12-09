/**
 * Date formatting shared by the browser and the server (emails, receipts).
 *
 * `timeZone` is optional so the web app keeps its current behaviour (viewer's zone).
 * Server code MUST pass the event's IANA zone: Railway containers run in UTC, so
 * omitting it would print every email time one hour early for Nigerian readers.
 */

export function formatShortDate(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-NG', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(iso));
}

export function formatDateTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(iso));
}
