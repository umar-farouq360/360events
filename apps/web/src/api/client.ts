import type { ApiErrorBody } from '@360events/shared';

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'ApiError';
  }
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  /** For the gate scanner, which signs in with a PIN-based token instead of the cookie session. */
  bearer?: string;
}

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' && value !== null && 'error' in value;

/** Same-origin only: the Vite proxy (dev) and Caddy (production) forward /api to Fastify. */
export async function api<T>(path: string, { method = 'GET', body, signal, bearer }: RequestOptions = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method,
    signal,
    credentials: 'include',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    if (isErrorBody(payload)) {
      const { code, message, details } = payload.error;
      throw new ApiError(response.status, code, message, details);
    }
    throw new ApiError(response.status, 'NETWORK_ERROR', 'The server could not be reached. Try again.');
  }
  return payload as T;
}

/** Plain-language text for any failure, including the field messages the API sends for invalid input. */
export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  if (error.code === 'VALIDATION_ERROR' && Array.isArray(error.details)) {
    const messages = error.details
      .map((d: unknown) => (typeof d === 'object' && d !== null && 'message' in d ? String((d as { message: unknown }).message) : ''))
      .filter((m) => m !== '');
    if (messages.length > 0) return messages.join(' ');
  }
  return error.message;
}
