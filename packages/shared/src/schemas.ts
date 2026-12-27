/**
 * Zod request schemas shared by the API (route validation) and the web app (form validation).
 *
 * Scope: only payloads whose fields are already pinned down by the domain model,
 * the endpoint list and the business rules. Module-specific payloads that depend on
 * decisions made later (e.g. payout approval bodies) are added with their module.
 *
 * Deliberately NOT accepted from clients, because the server derives them:
 * prices/fees/totals on orders (only `expectedTotalKobo` for the PRICE_CHANGED check),
 * `nubanVerified` / `resolvedAccountName`, user ids, statuses, and checked-in operator labels.
 */
import { z } from 'zod';
import {
  DEFAULT_PER_ORDER_LIMIT,
  MAX_SAFE_KOBO,
  BASIS_POINTS_DENOMINATOR,
} from './constants';
import {
  EVENT_CATEGORIES,
  EVENT_CITIES,
  OTP_PURPOSES,
  REFUND_REASONS,
  SUPPORT_CASE_STATUSES,
} from './enums';

/* ───────────── primitives ───────────── */

/** Opaque identifier. Format (uuid vs prefixed) is decided by the DB schema in Phase 2. */
export const idSchema = z.string().trim().min(1).max(64);

/** Integer kobo, non-negative, safe for JSON and for JS arithmetic. */
export const koboSchema = z.number().int().nonnegative().max(MAX_SAFE_KOBO);

export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

/** 8..128: the upper bound stops multi-megabyte bodies being fed to Argon2id. */
export const passwordSchema = z.string().min(8).max(128);

/** Accepts 08012345678 and +2348012345678 (spaces ignored). */
export const phoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^\+?\d{10,15}$/, 'Enter a valid phone number'));

export const otpCodeSchema = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');
export const totpCodeSchema = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit authenticator code');

export const ianaTimeZoneSchema = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { message: 'Unknown time zone' },
);

/** Password re-entry + TOTP: required on payout / suspend / fee routes (§19.3). */
export const stepUpSchema = z.object({
  password: z.string().min(1).max(128),
  totpCode: totpCodeSchema,
});

/* ───────────── auth & account ───────────── */

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: emailSchema,
  password: passwordSchema,
  phone: phoneSchema.optional(),
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

export const otpRequestSchema = z.object({
  email: emailSchema,
  purpose: z.enum(OTP_PURPOSES),
});

export const otpVerifySchema = z.object({
  email: emailSchema,
  purpose: z.enum(OTP_PURPOSES),
  code: otpCodeSchema,
});

export const passwordResetSchema = z.object({
  email: emailSchema,
  code: otpCodeSchema,
  newPassword: passwordSchema,
});

export const accountDeleteSchema = z.object({
  password: z.string().min(1).max(128),
});

/** Password re-entry before starting TOTP enrolment (POST /auth/totp/setup). */
export const reauthSchema = z.object({
  password: z.string().min(1).max(128),
});

/** First authenticator code, proving the user scanned the secret (POST /auth/totp/enable). */
export const totpEnableSchema = z.object({
  code: totpCodeSchema,
});

/* ───────────── orders ───────────── */

export const orderItemInputSchema = z.object({
  tierId: idSchema,
  quantity: z.number().int().min(1).max(DEFAULT_PER_ORDER_LIMIT),
});

const orderItemsSchema = z
  .array(orderItemInputSchema)
  .min(1, 'Select at least one ticket')
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    let total = 0;
    for (const item of items) {
      if (seen.has(item.tierId)) {
        ctx.addIssue({ code: 'custom', message: `Duplicate tier ${item.tierId}; merge quantities into one line` });
      }
      seen.add(item.tierId);
      total += item.quantity;
    }
    // The per-tier `maxPerOrder` and the per-customer cap are enforced server-side.
    if (total > DEFAULT_PER_ORDER_LIMIT) {
      ctx.addIssue({ code: 'custom', message: `Maximum ${DEFAULT_PER_ORDER_LIMIT} tickets per order` });
    }
  });

/** POST /orders/quote: stateless preview. */
export const orderQuoteSchema = z.object({
  eventId: idSchema,
  items: orderItemsSchema,
});

/** POST /orders. `expectedTotalKobo` is the price the customer saw (409 PRICE_CHANGED on mismatch). */
export const createOrderSchema = orderQuoteSchema.extend({
  expectedTotalKobo: koboSchema,
  idempotencyKey: z
    .string()
    .min(16)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/, 'Use letters, digits, "-" and "_" only'),
});

/* ───────────── organizer onboarding (DEC-011) ───────────── */

export const nubanResolveSchema = z.object({
  bankCode: z.string().trim().regex(/^\d{3,6}$/),
  accountNumber: z.string().trim().regex(/^\d{10}$/, 'NUBAN must be 10 digits'),
});

const applicationBase = {
  legalName: z.string().trim().min(2).max(160),
  phone: phoneSchema,
  bankCode: nubanResolveSchema.shape.bankCode,
  accountNumber: nubanResolveSchema.shape.accountNumber,
  /** R2 object key returned by POST /organizer/kyc/upload-url. */
  documentKey: z.string().trim().min(1).max(512).optional(),
};

export const organizerApplicationSchema = z.discriminatedUnion('accountType', [
  z.object({
    ...applicationBase,
    accountType: z.literal('individual'),
    dob: z.iso.date(),
    nin: z.string().trim().regex(/^\d{11}$/, 'NIN must be 11 digits'),
  }),
  z.object({
    ...applicationBase,
    accountType: z.literal('business'),
    businessName: z.string().trim().min(2).max(160),
    cacNumber: z.string().trim().min(4).max(32),
    tin: z.string().trim().min(5).max(32),
  }),
]);

/* ───────────── events (§7) ───────────── */

export const ticketTierInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(500).default(''),
    priceKobo: koboSchema,
    capacity: z.number().int().min(1).max(1_000_000),
    maxPerOrder: z.number().int().min(1).max(DEFAULT_PER_ORDER_LIMIT).default(DEFAULT_PER_ORDER_LIMIT),
    salesStartAt: isoDateTimeSchema,
    salesEndAt: isoDateTimeSchema,
  })
  .refine((t) => Date.parse(t.salesEndAt) > Date.parse(t.salesStartAt), {
    message: 'Sales must end after they start',
    path: ['salesEndAt'],
  });

const eventFields = z.object({
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().min(10).max(5000),
  faq: z.string().trim().max(5000).default(''),
  category: z.enum(EVENT_CATEGORIES),
  city: z.enum(EVENT_CITIES),
  venue: z.string().trim().min(2).max(200),
  timezone: ianaTimeZoneSchema.default('Africa/Lagos'),
  startAt: isoDateTimeSchema,
  endAt: isoDateTimeSchema,
  coverImage: z.string().trim().min(1).max(1024).optional(),
  tiers: z.array(ticketTierInputSchema).min(1).max(10),
});

const endAfterStart = (e: { startAt?: string; endAt?: string }) =>
  e.startAt === undefined || e.endAt === undefined || Date.parse(e.endAt) > Date.parse(e.startAt);

/** POST /organizer/events */
export const createEventSchema = eventFields.refine(endAfterStart, {
  message: 'Event must end after it starts',
  path: ['endAt'],
});

/** PATCH /organizer/events/:id while the event is a draft. Which fields stay editable after approval is a service rule (§7.4). */
export const updateEventDraftSchema = eventFields
  .partial()
  // Zod keeps `.default()` values inside `.partial()`, which would silently reset omitted fields on every PATCH.
  .extend({
    faq: z.string().trim().max(5000).optional(),
    timezone: ianaTimeZoneSchema.optional(),
  })
  .refine(endAfterStart, {
  message: 'Event must end after it starts',
  path: ['endAt'],
});

/** Low-risk edits allowed on approved/published events (DEC-012). */
export const updateEventLowRiskSchema = z.object({
  description: eventFields.shape.description,
  faq: eventFields.shape.faq,
  coverImage: eventFields.shape.coverImage,
});

export const rescheduleRequestSchema = z
  .object({
    reason: z.string().trim().min(10).max(1000),
    proposedStartAt: isoDateTimeSchema,
    proposedEndAt: isoDateTimeSchema,
    proposedVenue: z.string().trim().min(2).max(200).optional(),
    proposedCity: z.enum(EVENT_CITIES).optional(),
  })
  .refine((r) => Date.parse(r.proposedEndAt) > Date.parse(r.proposedStartAt), {
    message: 'Event must end after it starts',
    path: ['proposedEndAt'],
  });

/** Used for both direct cancel (0 tickets sold) and the cancellation request (DEC-021). */
export const cancellationSchema = z.object({
  reason: z.string().trim().min(10).max(1000),
});

/* ───────────── gate scanner (DEC-024) ───────────── */

export const createScannerPinSchema = z.object({
  label: z.string().trim().min(1).max(60),
  hoursValid: z.number().int().min(1).max(168),
});

/** Length range, not digits-only: Phase 4 chooses the PIN format (see hand-off notes on 4-digit PINs). */
export const scannerAuthSchema = z.object({
  eventId: idSchema,
  pin: z.string().trim().min(4).max(16),
});

/** Event is taken from the scanner token, never from the body. */
export const scannerCheckInSchema = z.object({
  code: z.string().trim().min(1).max(64),
});

/* ───────────── support (DEC-018) ───────────── */

export const createSupportCaseSchema = z.object({
  subject: z.string().trim().min(3).max(120),
  message: z.string().trim().min(10).max(2000),
  orderId: idSchema.optional(),
  eventId: idSchema.optional(),
});

/* ───────────── admin ───────────── */

const reviewNote = z.string().trim().max(1000).default('');
const requireNoteUnlessApproved = <T extends { decision: string; note: string }>(d: T) =>
  d.decision === 'approved' || d.note.length > 0;
const noteRequiredMessage = { message: 'A note is required unless approving', path: ['note'] };

export const reviewOrganizerApplicationSchema = z
  .object({
    decision: z.enum(['approved', 'rejected', 'additional_information_required']),
    note: reviewNote,
  })
  .refine(requireNoteUnlessApproved, noteRequiredMessage);

export const reviewEventSchema = z
  .object({
    decision: z.enum(['approved', 'changes_requested', 'rejected']),
    note: reviewNote,
  })
  .refine(requireNoteUnlessApproved, noteRequiredMessage);

export const reviewChangeRequestSchema = z.object({
  approve: z.boolean(),
  note: reviewNote,
});

/** Suspend / reinstate / force-cancel: mandatory, auditable reason + MFA step-up (DEC-013). */
export const adminEventActionSchema = stepUpSchema.extend({
  reason: z.string().trim().min(10).max(1000),
});

/** DEC-009: freezes payouts for one organizer or one event. Exactly one target is required. */
export const placeBalanceHoldSchema = stepUpSchema
  .extend({
    organizerId: idSchema.optional(),
    eventId: idSchema.optional(),
    reason: z.string().trim().min(10).max(1000),
  })
  .refine((v) => (v.organizerId === undefined) !== (v.eventId === undefined), {
    message: 'Choose either an organizer or an event to hold, not both.',
    path: ['organizerId'],
  });

export const releaseBalanceHoldSchema = adminEventActionSchema;

/** Holding or releasing a single payout changes who gets paid, so it needs a password and authenticator code. */
export const payoutHoldSchema = adminEventActionSchema;

export const discretionaryRefundSchema = stepUpSchema.extend({
  orderId: idSchema,
  reason: z.enum(REFUND_REASONS),
  note: z.string().trim().min(10).max(1000),
});

export const feeConfigSchema = stepUpSchema.extend({
  percentageBasisPoints: z.number().int().min(0).max(BASIS_POINTS_DENOMINATOR),
  fixedKobo: koboSchema,
});

export const settlementConfigSchema = stepUpSchema.extend({
  daysBeforeEvent: z.number().int().min(0).max(30),
  preEventCapPercent: z.number().int().min(0).max(100),
  postEventReserveHours: z.number().int().min(0).max(720),
  minimumPayoutKobo: koboSchema,
});

export const updateSupportCaseSchema = z.object({
  status: z.enum(SUPPORT_CASE_STATUSES),
  adminNote: z.string().trim().max(2000).default(''),
});

/* ───────────── inferred input types ───────────── */

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type OtpRequestInput = z.infer<typeof otpRequestSchema>;
export type OtpVerifyInput = z.infer<typeof otpVerifySchema>;
export type PasswordResetInput = z.infer<typeof passwordResetSchema>;
export type OrderQuoteInput = z.infer<typeof orderQuoteSchema>;
export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type NubanResolveInput = z.infer<typeof nubanResolveSchema>;
export type OrganizerApplicationInput = z.infer<typeof organizerApplicationSchema>;
export type TicketTierInput = z.infer<typeof ticketTierInputSchema>;
export type CreateEventInput = z.infer<typeof createEventSchema>;
export type UpdateEventDraftInput = z.infer<typeof updateEventDraftSchema>;
export type UpdateEventLowRiskInput = z.infer<typeof updateEventLowRiskSchema>;
export type RescheduleRequestInput = z.infer<typeof rescheduleRequestSchema>;
export type CreateScannerPinInput = z.infer<typeof createScannerPinSchema>;
export type ScannerAuthInput = z.infer<typeof scannerAuthSchema>;
export type ScannerCheckInInput = z.infer<typeof scannerCheckInSchema>;
export type CreateSupportCaseInput = z.infer<typeof createSupportCaseSchema>;
export type FeeConfigInput = z.infer<typeof feeConfigSchema>;
export type SettlementConfigInput = z.infer<typeof settlementConfigSchema>;

export type PlaceBalanceHoldInput = z.infer<typeof placeBalanceHoldSchema>;
