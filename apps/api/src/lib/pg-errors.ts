/** Drizzle wraps driver errors; the PostgreSQL error (code, constraint) sits on `cause`. */
interface PgErrorShape {
  code?: string;
  constraint?: string;
}

export function pgErrorOf(error: unknown): PgErrorShape {
  if (typeof error === 'object' && error !== null) {
    const outer = error as { cause?: unknown } & PgErrorShape;
    if (typeof outer.cause === 'object' && outer.cause !== null) return outer.cause as PgErrorShape;
    return outer;
  }
  return {};
}

export const isUniqueViolation = (error: unknown): boolean => pgErrorOf(error).code === '23505';
