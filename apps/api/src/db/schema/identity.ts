import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, index, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, timestamptz } from './columns';
import {
  adminPermissionEnum,
  organizerAccountTypeEnum,
  organizerApplicationStatusEnum,
  organizerStatusEnum,
  otpPurposeEnum,
  userRoleEnum,
} from './enums';

export const users = pgTable(
  'users',
  {
    id: pk(),
    name: text('name').notNull(),
    email: text('email').notNull().unique('users_email_key'),
    phone: text('phone'),
    passwordHash: text('password_hash').notNull(),
    roles: userRoleEnum('roles')
      .array()
      .notNull()
      .default(sql`ARRAY['customer']::user_role[]`),
    adminPermissions: adminPermissionEnum('admin_permissions')
      .array()
      .notNull()
      .default(sql`ARRAY[]::admin_permission[]`),
    emailVerifiedAt: timestamptz('email_verified_at'),
    totpEnabled: boolean('totp_enabled').notNull().default(false),
    /** AES-GCM ciphertext (Phase 3). Never store the raw TOTP secret. */
    totpSecretEnc: text('totp_secret_enc'),
    /** Highest TOTP time-step already accepted. Blocks replay of a code within its validity window. */
    totpLastUsedStep: bigint('totp_last_used_step', { mode: 'number' }),
    organizerStatus: organizerStatusEnum('organizer_status').notNull().default('none'),
    /** NDPR anonymisation marker (DEC-015). The row is kept so ledger/ticket FKs stay valid. */
    anonymizedAt: timestamptz('anonymized_at'),
    createdAt: createdAt(),
  },
  (t) => [
    // §5.1: email uniqueness is on the trimmed, lower-cased value (normalizeEmail in shared).
    check('users_email_normalized_chk', sql`${t.email} = lower(btrim(${t.email}))`),
  ],
);

export const sessions = pgTable(
  'sessions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** SHA-256 of the cookie token. The raw token only ever lives in the browser cookie. */
    tokenHash: text('token_hash').notNull().unique('sessions_token_hash_key'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamptz('expires_at').notNull(),
    revokedAt: timestamptz('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('sessions_user_id_idx').on(t.userId)],
);

export const otpTokens = pgTable(
  'otp_tokens',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    purpose: otpPurposeEnum('purpose').notNull(),
    codeHash: text('code_hash').notNull(),
    attempts: integer('attempts').notNull().default(0),
    expiresAt: timestamptz('expires_at').notNull(),
    consumedAt: timestamptz('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('otp_tokens_user_purpose_idx').on(t.userId, t.purpose),
    check('otp_tokens_attempts_chk', sql`${t.attempts} >= 0`),
  ],
);

export const organizerApplications = pgTable(
  'organizer_applications',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    accountType: organizerAccountTypeEnum('account_type').notNull(),
    legalName: text('legal_name').notNull(),
    businessName: text('business_name'),
    phone: text('phone').notNull(),
    dob: date('dob', { mode: 'string' }),
    /** Encrypted at rest (Phase 3). API responses only ever expose the last 4 digits. */
    ninEnc: text('nin_enc'),
    cacNumber: text('cac_number'),
    tin: text('tin'),
    bankCode: text('bank_code').notNull(),
    bankName: text('bank_name').notNull(),
    accountNumber: text('account_number').notNull(),
    resolvedAccountName: text('resolved_account_name').notNull(),
    nubanVerified: boolean('nuban_verified').notNull().default(false),
    /** Object key in the private R2 KYC bucket. Admins get short-lived signed URLs, never the key. */
    documentKey: text('document_key'),
    status: organizerApplicationStatusEnum('status').notNull().default('draft'),
    reviewNote: text('review_note'),
    reviewedBy: uuid('reviewed_by').references(() => users.id),
    reviewedAt: timestamptz('reviewed_at'),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('organizer_applications_user_id_idx').on(t.userId),
    index('organizer_applications_status_idx').on(t.status),
  ],
);
