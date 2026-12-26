import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, kobo, pk, timestamptz } from './columns';
import {
  adminPermissionEnum,
  ledgerAccountEnum,
  payoutMilestoneEnum,
  payoutStatusEnum,
  refundReasonEnum,
  refundStatusEnum,
  supportCaseStatusEnum,
} from './enums';
import { events } from './events';
import { users } from './identity';
import { orders, paymentAttempts } from './orders';

export const refunds = pgTable(
  'refunds',
  {
    id: pk(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => orders.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    reason: refundReasonEnum('reason').notNull(),
    ticketAmountKobo: kobo('ticket_amount_kobo').notNull(),
    feeAmountKobo: kobo('fee_amount_kobo').notNull(),
    totalRefundKobo: kobo('total_refund_kobo').notNull(),
    /** The payment this refund gives back. Refunds must hit exactly this Paystack transaction, never another. */
    paymentAttemptId: uuid('payment_attempt_id').references(() => paymentAttempts.id),
    status: refundStatusEnum('status').notNull().default('requested'),
    providerRef: text('provider_ref'),
    note: text('note').notNull().default(''),
    submittedAt: timestamptz('submitted_at'),
    completedAt: timestamptz('completed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('refunds_order_id_idx').on(t.orderId),
    index('refunds_event_id_idx').on(t.eventId),
    // The sla-monitor worker scans non-terminal refunds by age.
    index('refunds_status_created_idx').on(t.status, t.createdAt),
    check('refunds_amounts_chk', sql`${t.ticketAmountKobo} >= 0 AND ${t.feeAmountKobo} >= 0`),
    check('refunds_total_chk', sql`${t.totalRefundKobo} = ${t.ticketAmountKobo} + ${t.feeAmountKobo}`),
  ],
);

export const payouts = pgTable(
  'payouts',
  {
    id: pk(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    organizerId: uuid('organizer_id')
      .notNull()
      .references(() => users.id),
    milestoneType: payoutMilestoneEnum('milestone_type').notNull(),
    grossSalesKobo: kobo('gross_sales_kobo').notNull(),
    platformFeesKobo: kobo('platform_fees_kobo').notNull(),
    refundsDeductedKobo: kobo('refunds_deducted_kobo').notNull().default(0),
    reserveHeldKobo: kobo('reserve_held_kobo').notNull().default(0),
    amountKobo: kobo('amount_kobo').notNull(),
    bankSummary: text('bank_summary').notNull(),
    status: payoutStatusEnum('status').notNull().default('pending'),
    transferRef: text('transfer_ref'),
    approvedBy: uuid('approved_by').references(() => users.id),
    approvedAt: timestamptz('approved_at'),
    paidAt: timestamptz('paid_at'),
    holdReason: text('hold_reason'),
    createdAt: createdAt(),
  },
  (t) => [
    // One payout per milestone per event: a retried job can never pay the same milestone twice.
    unique('payouts_event_milestone_key').on(t.eventId, t.milestoneType),
    index('payouts_organizer_id_idx').on(t.organizerId),
    index('payouts_status_idx').on(t.status),
    check('payouts_amount_chk', sql`${t.amountKobo} >= 0`),
  ],
);

/**
 * Double-entry ledger. APPEND-ONLY: corrections are new reversing entries, never edits.
 * Every journal_group_id must balance (sum of debits = sum of credits). Both rules are
 * enforced by triggers in the `append_only_and_ledger_balance` migration.
 */
export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: pk(),
    journalGroupId: uuid('journal_group_id').notNull(),
    eventId: uuid('event_id').references(() => events.id),
    orderId: uuid('order_id').references(() => orders.id),
    refundId: uuid('refund_id').references(() => refunds.id),
    payoutId: uuid('payout_id').references(() => payouts.id),
    account: ledgerAccountEnum('account').notNull(),
    debitKobo: kobo('debit_kobo').notNull().default(0),
    creditKobo: kobo('credit_kobo').notNull().default(0),
    description: text('description').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('ledger_entries_journal_idx').on(t.journalGroupId),
    index('ledger_entries_event_account_idx').on(t.eventId, t.account),
    index('ledger_entries_order_id_idx').on(t.orderId),
    check(
      'ledger_entries_amounts_chk',
      sql`${t.debitKobo} >= 0 AND ${t.creditKobo} >= 0 AND (${t.debitKobo} > 0 OR ${t.creditKobo} > 0)`,
    ),
  ],
);

export const supportCases = pgTable(
  'support_cases',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    orderId: uuid('order_id').references(() => orders.id),
    eventId: uuid('event_id').references(() => events.id),
    subject: text('subject').notNull(),
    message: text('message').notNull(),
    status: supportCaseStatusEnum('status').notNull().default('open'),
    adminNote: text('admin_note'),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('support_cases_user_id_idx').on(t.userId),
    index('support_cases_status_idx').on(t.status),
  ],
);

/** Append-only (trigger-enforced): who did what, with which permission, from where, and why. */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: pk(),
    /** NULL for system actors (workers, webhooks); `actorLabel` then names the system. */
    actorId: uuid('actor_id').references(() => users.id),
    actorLabel: text('actor_label').notNull(),
    permission: adminPermissionEnum('permission'),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    previousState: jsonb('previous_state'),
    newState: jsonb('new_state'),
    justification: text('justification').notNull().default(''),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_entity_idx').on(t.entityType, t.entityId),
    index('audit_logs_actor_idx').on(t.actorId),
    index('audit_logs_created_at_idx').on(t.createdAt),
  ],
);

/** DEC-009: a hold freezes payouts for one organizer or one event until an admin releases it. */
export const balanceHolds = pgTable(
  'balance_holds',
  {
    id: pk(),
    organizerId: uuid('organizer_id').references(() => users.id),
    eventId: uuid('event_id').references(() => events.id),
    reason: text('reason').notNull(),
    placedBy: uuid('placed_by')
      .notNull()
      .references(() => users.id),
    placedAt: timestamptz('placed_at').notNull().defaultNow(),
    releasedBy: uuid('released_by').references(() => users.id),
    releasedAt: timestamptz('released_at'),
    releaseReason: text('release_reason'),
  },
  (t) => [
    check('balance_holds_one_target_chk', sql`(${t.organizerId} IS NULL) <> (${t.eventId} IS NULL)`),
    index('balance_holds_active_idx').on(t.organizerId, t.eventId).where(sql`${t.releasedAt} IS NULL`),
  ],
);
