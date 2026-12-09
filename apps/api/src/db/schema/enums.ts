/**
 * PostgreSQL enums, generated from the const tuples in @360events/shared so the
 * database, the Zod schemas and the TypeScript types can never disagree.
 * schema-invariants.test.ts fails if a tuple and its enum drift apart.
 */
import { pgEnum } from 'drizzle-orm/pg-core';
import {
  ADMIN_PERMISSIONS,
  CHANGE_REQUEST_STATUSES,
  CHANGE_REQUEST_TYPES,
  EVENT_CATEGORIES,
  EVENT_CITIES,
  EVENT_STATUSES,
  LEDGER_ACCOUNTS,
  ORDER_STATUSES,
  ORGANIZER_ACCOUNT_TYPES,
  ORGANIZER_APPLICATION_STATUSES,
  ORGANIZER_STATUSES,
  OTP_PURPOSES,
  PAYMENT_ATTEMPT_STATUSES,
  PAYMENT_PROVIDERS,
  PAYOUT_MILESTONES,
  PAYOUT_STATUSES,
  REFUND_REASONS,
  REFUND_STATUSES,
  REFUND_SUMMARY_STATUSES,
  SUPPORT_CASE_STATUSES,
  TICKET_STATUSES,
  USER_ROLES,
  WEBHOOK_EVENT_STATUSES,
} from '@360events/shared';

export const userRoleEnum = pgEnum('user_role', USER_ROLES);
export const adminPermissionEnum = pgEnum('admin_permission', ADMIN_PERMISSIONS);
export const organizerStatusEnum = pgEnum('organizer_status', ORGANIZER_STATUSES);
export const organizerAccountTypeEnum = pgEnum('organizer_account_type', ORGANIZER_ACCOUNT_TYPES);
export const organizerApplicationStatusEnum = pgEnum(
  'organizer_application_status',
  ORGANIZER_APPLICATION_STATUSES,
);
export const otpPurposeEnum = pgEnum('otp_purpose', OTP_PURPOSES);

export const eventStatusEnum = pgEnum('event_status', EVENT_STATUSES);
export const eventCategoryEnum = pgEnum('event_category', EVENT_CATEGORIES);
export const eventCityEnum = pgEnum('event_city', EVENT_CITIES);
export const changeRequestTypeEnum = pgEnum('change_request_type', CHANGE_REQUEST_TYPES);
export const changeRequestStatusEnum = pgEnum('change_request_status', CHANGE_REQUEST_STATUSES);

export const orderStatusEnum = pgEnum('order_status', ORDER_STATUSES);
export const paymentAttemptStatusEnum = pgEnum('payment_attempt_status', PAYMENT_ATTEMPT_STATUSES);
export const paymentProviderEnum = pgEnum('payment_provider', PAYMENT_PROVIDERS);
export const refundSummaryStatusEnum = pgEnum('refund_summary_status', REFUND_SUMMARY_STATUSES);
export const webhookEventStatusEnum = pgEnum('webhook_event_status', WEBHOOK_EVENT_STATUSES);
export const ticketStatusEnum = pgEnum('ticket_status', TICKET_STATUSES);

export const refundStatusEnum = pgEnum('refund_status', REFUND_STATUSES);
export const refundReasonEnum = pgEnum('refund_reason', REFUND_REASONS);
export const payoutStatusEnum = pgEnum('payout_status', PAYOUT_STATUSES);
export const payoutMilestoneEnum = pgEnum('payout_milestone', PAYOUT_MILESTONES);
export const ledgerAccountEnum = pgEnum('ledger_account', LEDGER_ACCOUNTS);
export const supportCaseStatusEnum = pgEnum('support_case_status', SUPPORT_CASE_STATUSES);
