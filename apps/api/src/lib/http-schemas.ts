import { z } from 'zod';

/** Response schema for DTOs we build by hand: typed for the handler, no runtime reshaping. */
export const typed = <T>() => z.custom<T>();

export const idParamSchema = z.object({ id: z.string().min(1).max(64) });
export const okSchema = z.object({ ok: z.literal(true) });
