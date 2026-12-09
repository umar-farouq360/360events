/**
 * Every enumerated value in the domain lives here ONCE, as a const tuple.
 * Types, Zod schemas and state-machine maps are all derived from these, so a
 * new status cannot be added in one place and forgotten in another.
 */

export const USER_ROLES = ['customer', 'organizer', 'admin'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  'events:approve',
  'finance:payout:approve',
  'finance:refund:process',
  'users:manage',
  'config:fees:write',
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export const ORGANIZER_STATUSES = ['none', 'active', 'suspended'] as const;
export type OrganizerStatus = (typeof ORGANIZER_STATUSES)[number];

export const ORGANIZER_ACCOUNT_TYPES = ['individual', 'business'] as const;
export type OrganizerAccountType = (typeof ORGANIZER_ACCOUNT_TYPES)[number];

export const ORGANIZER_APPLICATION_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'additional_information_required',
  'approved',
  'rejected',
  'withdrawn',
] as const;
export type OrganizerApplicationStatus = (typeof ORGANIZER_APPLICATION_STATUSES)[number];

export const EVENT_STATUSES = [
  'draft',
  'pending_review',
  'changes_requested',
  'approved',
  'published',
  'suspended',
  'cancelled',
  'completed',
  'rejected',
] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const EVENT_CATEGORIES = [
  'Music',
  'Tech & Design',
  'Arts & Culture',
  'Food & Drink',
  'Film & Lifestyle',
  'Community',
] as const;
export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export const EVENT_CITIES = ['Lagos', 'Abuja', 'Port Harcourt', 'Ibadan', 'Online'] as const;
export type EventCity = (typeof EVENT_CITIES)[number];

export const CHANGE_REQUEST_TYPES = ['reschedule', 'cancellation'] as const;
export type ChangeRequestType = (typeof CHANGE_REQUEST_TYPES)[number];

export const CHANGE_REQUEST_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export const ORDER_STATUSES = [
  'pending',
  'confirmed',
  'completed',
  'cancelled',
  'expired',
  'unfulfillable_late_payment',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const PAYMENT_ATTEMPT_STATUSES = [
  'pending',
  'processing',
  'pending_verification',
  'successful',
  'failed',
  'abandoned',
  'not_required',
] as const;
export type PaymentAttemptStatus = (typeof PAYMENT_ATTEMPT_STATUSES)[number];

export const PAYMENT_PROVIDERS = ['paystack', 'paystack_sandbox'] as const;
export type PaymentProvider = (typeof PAYMENT_PROVIDERS)[number];

export const REFUND_SUMMARY_STATUSES = ['none', 'partial', 'full'] as const;
export type RefundSummaryStatus = (typeof REFUND_SUMMARY_STATUSES)[number];

export const TICKET_STATUSES = ['issued', 'checked_in', 'revoked'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const REFUND_STATUSES = [
  'requested',
  'approved',
  'processing',
  'succeeded',
  'failed',
  'rejected',
] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export const REFUND_REASONS = [
  'organizer_cancellation',
  'rescheduled',
  'technical_fault',
  'discretionary_support',
] as const;
export type RefundReason = (typeof REFUND_REASONS)[number];

export const PAYOUT_STATUSES = [
  'pending',
  'eligible',
  'processing',
  'paid',
  'failed',
  'cancelled',
  'on_hold',
] as const;
export type PayoutStatus = (typeof PAYOUT_STATUSES)[number];

export const PAYOUT_MILESTONES = ['pre_event', 'post_event_reserve'] as const;
export type PayoutMilestone = (typeof PAYOUT_MILESTONES)[number];

export const LEDGER_ACCOUNTS = [
  'platform_clearing_asset',
  'platform_fee_revenue',
  'organizer_payable_liability',
  'organizer_reserve_liability',
  'refund_liability',
  'payout_clearing',
] as const;
export type LedgerAccount = (typeof LEDGER_ACCOUNTS)[number];

export const SUPPORT_CASE_STATUSES = ['open', 'investigating', 'resolved', 'closed'] as const;
export type SupportCaseStatus = (typeof SUPPORT_CASE_STATUSES)[number];

export const OTP_PURPOSES = ['verify_email', 'reset_password'] as const;
export type OtpPurpose = (typeof OTP_PURPOSES)[number];

export const WEBHOOK_EVENT_STATUSES = ['received', 'processed', 'failed', 'ignored'] as const;
export type WebhookEventStatus = (typeof WEBHOOK_EVENT_STATUSES)[number];
