import { createHmac } from 'node:crypto';
import { AppError } from '../lib/errors';
import { PaystackError } from '../providers/paystack';
import type {
  Bank,
  CreatedRefund,
  InitializedTransaction,
  InitializeTransactionInput,
  MediaUpload,
  PaymentProvider,
  PresignedUpload,
  RefundInput,
  ResolvedAccount,
  StorageProvider,
  TransferInput,
  TransferRecipientInput,
  TransferResult,
  VerifiedTransaction,
} from '../providers';

export const WEBHOOK_SECRET = 'whsec_test_secret';

type InitBehaviour = 'ok' | 'error' | 'unknown';

/** Scriptable stand-in for Paystack. Tests decide what "the provider" says. */
export class FakePaymentProvider implements PaymentProvider {
  banks: Bank[] = [
    { name: 'Guaranty Trust Bank', code: '058' },
    { name: 'Access Bank', code: '044' },
  ];
  /** `${bankCode}:${accountNumber}` -> account holder name. Unlisted accounts fail to resolve. */
  accounts = new Map<string, string>();
  readonly initialized: InitializeTransactionInput[] = [];
  readonly transactions = new Map<string, VerifiedTransaction>();
  readonly refunds: RefundInput[] = [];
  readonly recipients: TransferRecipientInput[] = [];
  readonly transfers: TransferInput[] = [];
  readonly transferStatuses = new Map<string, string>();
  initializeBehaviour: InitBehaviour = 'ok';
  refundBehaviour: 'ok' | 'error' | 'unknown' = 'ok';
  refundStatus = 'pending';
  transferBehaviour: 'ok' | 'error' = 'ok';
  transferStatus = 'pending';
  verifyCalls = 0;
  failVerify = false;

  initializeTransaction(input: InitializeTransactionInput): Promise<InitializedTransaction> {
    this.initialized.push(input);
    if (this.initializeBehaviour === 'error') return Promise.reject(new PaystackError('Paystack rejected the request.', 422, false, 400));
    if (this.initializeBehaviour === 'unknown') return Promise.reject(new PaystackError('Paystack did not respond in time.', 504, true));
    return Promise.resolve({
      authorizationUrl: `https://checkout.paystack.test/${input.reference}`,
      accessCode: `ac_${input.reference}`,
      reference: input.reference,
    });
  }

  /** Marks a transaction as paid (or otherwise) the way Paystack's verify endpoint would report it. */
  setTransaction(reference: string, partial: Partial<VerifiedTransaction> & Pick<VerifiedTransaction, 'amountKobo'>): void {
    this.transactions.set(reference, {
      providerTransactionId: `tx_${reference}`,
      reference,
      status: 'success',
      currency: 'NGN',
      paidAt: new Date().toISOString(),
      gatewayResponse: 'Successful',
      customerEmail: null,
      ...partial,
    });
  }

  verifyTransaction(reference: string): Promise<VerifiedTransaction> {
    this.verifyCalls += 1;
    if (this.failVerify) return Promise.reject(new PaystackError('Paystack unreachable.', 504, false));
    const found = this.transactions.get(reference);
    if (found !== undefined) return Promise.resolve(found);
    return Promise.resolve({
      providerTransactionId: '',
      reference,
      status: 'pending',
      amountKobo: 0,
      currency: 'NGN',
      paidAt: null,
      gatewayResponse: '',
      customerEmail: null,
    });
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (signature === undefined) return false;
    const expected = createHmac('sha512', WEBHOOK_SECRET).update(rawBody).digest('hex');
    return signature === expected;
  }

  sign(rawBody: string): string {
    return createHmac('sha512', WEBHOOK_SECRET).update(rawBody).digest('hex');
  }

  listBanks(): Promise<Bank[]> {
    return Promise.resolve(this.banks);
  }

  resolveAccount(input: { bankCode: string; accountNumber: string }): Promise<ResolvedAccount> {
    const name = this.accounts.get(`${input.bankCode}:${input.accountNumber}`);
    if (name === undefined) return Promise.reject(new AppError('NUBAN_NOT_RESOLVED', 'We could not verify that bank account.', 422));
    return Promise.resolve({ accountName: name, accountNumber: input.accountNumber });
  }

  createRefund(input: RefundInput): Promise<CreatedRefund> {
    this.refunds.push(input);
    if (this.refundBehaviour === 'error') return Promise.reject(new PaystackError('Refund rejected.', 422, false, 400));
    if (this.refundBehaviour === 'unknown') return Promise.reject(new PaystackError('Refund timed out.', 504, true));
    return Promise.resolve({ providerRefundId: `rf_${this.refunds.length}`, status: this.refundStatus, amountKobo: input.amountKobo });
  }

  createTransferRecipient(input: TransferRecipientInput): Promise<{ recipientCode: string }> {
    this.recipients.push(input);
    return Promise.resolve({ recipientCode: `RCP_${input.accountNumber}` });
  }

  initiateTransfer(input: TransferInput): Promise<TransferResult> {
    if (this.transferBehaviour === 'error') return Promise.reject(new PaystackError('Transfer rejected.', 422, false, 400));
    if (this.transfers.some((t) => t.reference === input.reference)) {
      return Promise.reject(new PaystackError('Transfer reference already exists.', 422, false, 400));
    }
    this.transfers.push(input);
    this.transferStatuses.set(input.reference, this.transferStatus);
    return Promise.resolve({ transferCode: `TRF_${this.transfers.length}`, reference: input.reference, status: this.transferStatus, amountKobo: input.amountKobo });
  }

  verifyTransfer(reference: string): Promise<TransferResult> {
    const status = this.transferStatuses.get(reference);
    if (status === undefined) return Promise.reject(new PaystackError('Transfer not found.', 422, false, 404));
    const transfer = this.transfers.find((t) => t.reference === reference);
    return Promise.resolve({ transferCode: 'TRF', reference, status, amountKobo: transfer?.amountKobo ?? 0 });
  }
}

export class FakeStorageProvider implements StorageProvider {
  createKycUploadUrl(input: { userId: string; contentType: string; sizeBytes: number }): Promise<PresignedUpload> {
    const key = `kyc/${input.userId}/00000000-0000-4000-8000-000000000001.pdf`;
    return Promise.resolve({ key, uploadUrl: `https://r2.test/${key}?sig=x`, headers: { 'Content-Type': input.contentType }, expiresAt: new Date(Date.now() + 300_000).toISOString() });
  }

  createKycDownloadUrl(key: string): Promise<{ url: string; expiresAt: string }> {
    return Promise.resolve({ url: `https://r2.test/${key}?download=1`, expiresAt: new Date(Date.now() + 120_000).toISOString() });
  }

  createEventMediaUploadUrl(input: { organizerId: string; contentType: string; sizeBytes: number }): Promise<MediaUpload> {
    const key = `events/${input.organizerId}/00000000-0000-4000-8000-000000000002.png`;
    return Promise.resolve({
      key,
      uploadUrl: `https://r2.test/${key}?sig=x`,
      headers: { 'Content-Type': input.contentType },
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      publicUrl: `https://media.test/${key}`,
    });
  }
}
