/** Provider contracts. Modules depend on these interfaces; tests inject fakes. */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<void>;
}

export interface Bank {
  name: string;
  code: string;
}

export interface InitializeTransactionInput {
  email: string;
  amountKobo: number;
  reference: string;
  callbackUrl: string;
  metadata?: Record<string, string | number>;
}

export interface InitializedTransaction {
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export type ProviderTransactionStatus =
  | 'success'
  | 'failed'
  | 'abandoned'
  | 'pending'
  | 'ongoing'
  | 'reversed'
  | 'queued';

export interface VerifiedTransaction {
  providerTransactionId: string;
  reference: string;
  status: ProviderTransactionStatus;
  amountKobo: number;
  currency: string;
  paidAt: string | null;
  gatewayResponse: string;
  customerEmail: string | null;
}

export interface ResolvedAccount {
  accountName: string;
  accountNumber: string;
}

export interface RefundInput {
  /** Reference of the original successful transaction. */
  transactionReference: string;
  amountKobo: number;
  customerNote?: string;
  merchantNote?: string;
}

export interface CreatedRefund {
  providerRefundId: string;
  status: string;
  amountKobo: number;
}

export interface TransferRecipientInput {
  name: string;
  accountNumber: string;
  bankCode: string;
}

export interface TransferInput {
  amountKobo: number;
  recipientCode: string;
  /** Doubles as the idempotency key: Paystack rejects a second transfer with the same reference. */
  reference: string;
  reason: string;
}

export interface TransferResult {
  transferCode: string;
  reference: string;
  status: string;
  amountKobo: number;
}

/** Direct platform collection (DEC-010): no subaccounts and no split payments exist on this interface. */
export interface PaymentProvider {
  initializeTransaction(input: InitializeTransactionInput): Promise<InitializedTransaction>;
  verifyTransaction(reference: string): Promise<VerifiedTransaction>;
  /** True only if `signature` is the HMAC-SHA512 of the exact raw body. */
  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean;
  listBanks(): Promise<Bank[]>;
  resolveAccount(input: { bankCode: string; accountNumber: string }): Promise<ResolvedAccount>;
  createRefund(input: RefundInput): Promise<CreatedRefund>;
  createTransferRecipient(input: TransferRecipientInput): Promise<{ recipientCode: string }>;
  initiateTransfer(input: TransferInput): Promise<TransferResult>;
  verifyTransfer(reference: string): Promise<TransferResult>;
}

export interface PresignedUpload {
  key: string;
  uploadUrl: string;
  /** The browser must send exactly these headers with the PUT, or the signature is rejected. */
  headers: Record<string, string>;
  expiresAt: string;
}

export interface MediaUpload extends PresignedUpload {
  publicUrl: string;
}

export interface StorageProvider {
  createKycUploadUrl(input: { userId: string; contentType: string; sizeBytes: number }): Promise<PresignedUpload>;
  createKycDownloadUrl(key: string, options?: { ttlSeconds?: number }): Promise<{ url: string; expiresAt: string }>;
  createEventMediaUploadUrl(input: { organizerId: string; contentType: string; sizeBytes: number }): Promise<MediaUpload>;
}

export interface Providers {
  email: EmailProvider;
  payments: PaymentProvider;
  storage: StorageProvider;
}
