/**
 * Public DTOs: the shapes the API sends to the browser.
 *
 * Rules for this file:
 *  - No secrets, ever: no password hashes, TOTP secrets, session tokens, or raw scanner PINs
 *    (except `ScannerPinIssued`, returned exactly once at creation).
 *  - All money is integer kobo as a JS `number` (JSON has no bigint; every value is < 2^53).
 *  - All timestamps are ISO-8601 strings.
 */
import type {
  AdminPermission,
  ChangeRequestStatus,
  ChangeRequestType,
  EventCategory,
  EventCity,
  EventStatus,
  LedgerAccount,
  OrderStatus,
  OrganizerAccountType,
  OrganizerApplicationStatus,
  OrganizerStatus,
  PayoutMilestone,
  PayoutStatus,
  PaymentAttemptStatus,
  PaymentProvider,
  RefundReason,
  RefundStatus,
  RefundSummaryStatus,
  SupportCaseStatus,
  TicketStatus,
  UserRole,
} from './enums';

/** The signed-in user as the browser sees them. Replaces the prototype's `User`. */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  phone?: string;
  roles: UserRole[];
  adminPermissions: AdminPermission[];
  emailVerifiedAt: string | null;
  totpEnabled: boolean;
  organizerStatus: OrganizerStatus;
  anonymizedAt: string | null;
  createdAt: string;
}

export interface OrganizerApplication {
  id: string;
  userId: string;
  accountType: OrganizerAccountType;
  legalName: string;
  businessName?: string;
  phone: string;
  dob?: string;
  /** Masked in API responses (last 4 digits only). The full NIN is encrypted at rest. */
  nin?: string;
  cacNumber?: string;
  tin?: string;
  bankCode: string;
  bankName: string;
  accountNumber: string;
  resolvedAccountName: string;
  nubanVerified: boolean;
  /** Opaque reference to the KYC document. Admins fetch a short-lived signed URL, never the raw key. */
  documentRef?: string;
  status: OrganizerApplicationStatus;
  reviewNote?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TicketTier {
  id: string;
  eventId: string;
  name: string;
  description: string;
  priceKobo: number;
  capacity: number;
  soldCount: number;
  reservedCount: number;
  maxPerOrder: number;
  salesStartAt: string;
  salesEndAt: string;
  isActive: boolean;
}

export interface EventItem {
  id: string;
  organizerId: string;
  organizerName: string;
  title: string;
  slug: string;
  description: string;
  faq: string;
  category: EventCategory;
  city: EventCity;
  venue: string;
  /** IANA zone, e.g. "Africa/Lagos". Server-rendered times (emails) must format in this zone. */
  timezone: string;
  startAt: string;
  endAt: string;
  coverImage: string;
  status: EventStatus;
  reviewNote?: string;
  suspensionReason?: string;
  suspendedAt?: string;
  rescheduledAt?: string;
  rescheduleRefundDeadline?: string;
  tiers: TicketTier[];
  createdAt: string;
  updatedAt: string;
}

export interface EventChangeRequest {
  id: string;
  eventId: string;
  organizerId: string;
  type: ChangeRequestType;
  reason: string;
  proposedStartAt?: string;
  proposedEndAt?: string;
  proposedVenue?: string;
  proposedCity?: EventCity;
  status: ChangeRequestStatus;
  reviewedBy?: string;
  reviewedAt?: string;
  createdAt: string;
}

export interface OrderLineItem {
  tierId: string;
  tierName: string;
  quantity: number;
  unitPriceKobo: number;
  lineSubtotalKobo: number;
}

export interface Order {
  id: string;
  userId: string;
  eventId: string;
  eventTitle: string;
  items: OrderLineItem[];
  subtotalKobo: number;
  feeKobo: number;
  totalKobo: number;
  feeSnapshotId: string;
  feePercentageBps: number;
  currency: 'NGN';
  status: OrderStatus;
  paymentStatus: PaymentAttemptStatus;
  refundStatus: RefundSummaryStatus;
  refundedAmountKobo: number;
  reservationExpiresAt: string;
  paymentGraceUntil?: string;
  idempotencyKey: string;
  createdAt: string;
  confirmedAt?: string;
}

export interface PaymentAttempt {
  id: string;
  orderId: string;
  reference: string;
  provider: PaymentProvider;
  amountKobo: number;
  status: PaymentAttemptStatus;
  gatewayResponse?: string;
  createdAt: string;
  verifiedAt?: string;
}

export interface Ticket {
  id: string;
  orderId: string;
  eventId: string;
  tierId: string;
  tierName: string;
  userId: string;
  holderName: string;
  credentialCode: string;
  signature: string;
  status: TicketStatus;
  checkedInAt?: string;
  checkedInBy?: string;
  revokedReason?: string;
  createdAt: string;
}

/** Scanner PIN as listed afterwards. The server only stores a hash, so the PIN is not recoverable. */
export interface ScannerPin {
  id: string;
  eventId: string;
  label: string;
  expiresAt: string;
  createdBy: string;
  createdAt: string;
  revoked: boolean;
}

/** Returned ONCE by the create-PIN endpoint; show it to the organizer immediately. */
export interface ScannerPinIssued extends ScannerPin {
  pinCode: string;
}

export interface RefundRecord {
  id: string;
  orderId: string;
  eventId: string;
  userId: string;
  reason: RefundReason;
  ticketAmountKobo: number;
  feeAmountKobo: number;
  totalRefundKobo: number;
  status: RefundStatus;
  providerRef?: string;
  note: string;
  createdAt: string;
  submittedAt?: string;
  completedAt?: string;
}

export interface PayoutRecord {
  id: string;
  eventId: string;
  eventTitle: string;
  organizerId: string;
  organizerName: string;
  milestoneType: PayoutMilestone;
  grossSalesKobo: number;
  platformFeesKobo: number;
  refundsDeductedKobo: number;
  reserveHeldKobo: number;
  amountKobo: number;
  bankSummary: string;
  status: PayoutStatus;
  transferRef?: string;
  approvedBy?: string;
  approvedAt?: string;
  paidAt?: string;
  holdReason?: string;
  createdAt: string;
}

export interface LedgerEntry {
  id: string;
  journalGroupId: string;
  eventId?: string;
  orderId?: string;
  refundId?: string;
  payoutId?: string;
  account: LedgerAccount;
  debitKobo: number;
  creditKobo: number;
  description: string;
  createdAt: string;
}

export interface FeeConfig {
  id: string;
  percentageBasisPoints: number;
  fixedKobo: number;
  updatedBy: string;
  effectiveFrom: string;
}

export interface SettlementConfig {
  id: string;
  daysBeforeEvent: number;
  preEventCapPercent: number;
  postEventReserveHours: number;
  minimumPayoutKobo: number;
  updatedBy: string;
  effectiveFrom: string;
}

export interface SupportCase {
  id: string;
  userId: string;
  userEmail: string;
  orderId?: string;
  eventId?: string;
  subject: string;
  message: string;
  status: SupportCaseStatus;
  adminNote?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  actorId: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId: string;
  previousState?: string;
  newState?: string;
  justification: string;
  ipAddress: string;
  createdAt: string;
}

/** Standard error body returned by every API route (Phase 3 error handler). */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

/** Server-computed price for a cart; the browser never calculates money. */
export interface OrderQuote {
  eventId: string;
  items: OrderLineItem[];
  subtotalKobo: number;
  feeKobo: number;
  totalKobo: number;
  feePercentageBps: number;
  currency: 'NGN';
}

export type PaymentOutcome =
  | 'confirmed'
  | 'already_processed'
  | 'not_successful'
  | 'unknown_reference'
  | 'amount_mismatch'
  | 'unfulfillable_refunded'
  | 'duplicate_refunded';

/** A short-lived URL the browser PUTs one file to, sending exactly these headers. */
export interface PresignedUpload {
  key: string;
  uploadUrl: string;
  headers: Record<string, string>;
  expiresAt: string;
}

/** Event media is publicly readable once uploaded. */
export interface MediaUpload extends PresignedUpload {
  publicUrl: string;
}

/** A ticket plus what the wallet needs to show it. `qrPayload` is signed on the server. */
export interface TicketView {
  ticket: Ticket;
  qrPayload: string;
  event: { title: string; startAt: string; endAt: string; venue: string; city: string; timezone: string; status: string };
}

/** Per-event money totals, read from the ledger. */
export interface EventFinancials {
  eventId: string;
  grossSalesKobo: number;
  platformFeesKobo: number;
  refundsDeductedKobo: number;
  /** What we still owe the organizer for this event right now (can be negative after post-payout refunds). */
  payableKobo: number;
  paidOutKobo: number;
  inFlightKobo: number;
}

/** DEC-009: one freeze on an organizer's or an event's payouts. */
export interface BalanceHold {
  id: string;
  organizerId: string | null;
  eventId: string | null;
  reason: string;
  placedBy: string;
  placedAt: string;
  releasedBy: string | null;
  releasedAt: string | null;
  releaseReason: string | null;
}
