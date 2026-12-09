import { bigint, timestamp, uuid } from 'drizzle-orm/pg-core';

/** Primary key: server-generated UUID (gen_random_uuid() is built into PostgreSQL 13+). */
export const pk = () => uuid('id').primaryKey().defaultRandom();

/**
 * Money is stored as integer kobo in a BIGINT column.
 * `mode: 'number'` is safe because every value is bounded below 2^53 (see MAX_SAFE_KOBO in shared)
 * and it matches the `number` kobo fields in the shared DTO types.
 */
export const kobo = (name: string) => bigint(name, { mode: 'number' });

/** TIMESTAMPTZ column. Always timezone-aware; event-local rendering uses events.timezone. */
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const createdAt = () => timestamptz('created_at').notNull().defaultNow();
