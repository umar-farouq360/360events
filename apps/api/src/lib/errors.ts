/**
 * Every expected failure is an AppError so the central error handler can turn it into the
 * ApiErrorBody shape ({ error: { code, message, details? } }) without leaking internals.
 */
export class AppError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number = 400,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (code: string, message: string, details?: unknown): AppError =>
  new AppError(code, message, 400, details);

export const unauthenticated = (message = 'Please sign in to continue.'): AppError =>
  new AppError('UNAUTHENTICATED', message, 401);

export const forbidden = (code: string, message: string, details?: unknown): AppError =>
  new AppError(code, message, 403, details);

export const notFound = (message = 'Not found.'): AppError => new AppError('NOT_FOUND', message, 404);

export const conflict = (code: string, message: string, details?: unknown): AppError =>
  new AppError(code, message, 409, details);

export const tooManyRequests = (code: string, message: string): AppError =>
  new AppError(code, message, 429);

export const serviceUnavailable = (code: string, message: string): AppError =>
  new AppError(code, message, 503);
