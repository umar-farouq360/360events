import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { PaystackConfig } from '../config';
import { AppError } from '../lib/errors';
import type {
  Bank,
  CreatedRefund,
  InitializedTransaction,
  InitializeTransactionInput,
  PaymentProvider,
  RefundInput,
  ResolvedAccount,
  TransferInput,
  TransferRecipientInput,
  TransferResult,
  VerifiedTransaction,
} from './types';

/**
 * A Paystack call failed. `outcomeUnknown` is true when the request may have reached Paystack
 * (timeout / network drop) so the caller MUST verify before assuming it failed (§11.3).
 */
export class PaystackError extends AppError {
  constructor(
    message: string,
    statusCode: number,
    readonly outcomeUnknown: boolean,
    readonly providerStatus?: number,
  ) {
    super(outcomeUnknown ? 'PAYSTACK_OUTCOME_UNKNOWN' : 'PAYSTACK_ERROR', message, statusCode);
    this.name = 'PaystackError';
  }
}

type FetchFn = typeof fetch;

export interface PaystackOptions {
  fetchImpl?: FetchFn;
  timeoutMs?: number;
  bankCacheTtlMs?: number;
  now?: () => number;
}

const envelope = <T extends z.ZodType>(data: T) =>
  z.object({ status: z.boolean(), message: z.string().optional(), data });

const initializeSchema = envelope(
  z.object({ authorization_url: z.string(), access_code: z.string(), reference: z.string() }),
);

const verifySchema = envelope(
  z.object({
    id: z.union([z.number(), z.string()]),
    status: z.string(),
    reference: z.string(),
    amount: z.number().int(),
    currency: z.string(),
    paid_at: z.string().nullable().optional(),
    gateway_response: z.string().nullable().optional(),
    customer: z.object({ email: z.string().nullable().optional() }).nullable().optional(),
  }),
);

const bankSchema = z.object({
  name: z.string(),
  code: z.string(),
  active: z.boolean().optional(),
  is_deleted: z.boolean().nullable().optional(),
  type: z.string().nullable().optional(),
});
const banksSchema = envelope(z.array(bankSchema));

const resolveSchema = envelope(z.object({ account_number: z.string(), account_name: z.string() }));

const refundSchema = envelope(
  z.object({
    id: z.union([z.number(), z.string()]).optional(),
    status: z.string().optional(),
    amount: z.number().int().optional(),
  }),
);

const recipientSchema = envelope(z.object({ recipient_code: z.string() }));

const transferSchema = envelope(
  z.object({
    transfer_code: z.string(),
    reference: z.string(),
    status: z.string(),
    amount: z.number().int(),
  }),
);

const BANK_PAGE_SIZE = 100;
const MAX_BANK_PAGES = 10;

export class PaystackProvider implements PaymentProvider {
  private readonly fetchImpl: FetchFn;
  private readonly timeoutMs: number;
  private readonly bankCacheTtlMs: number;
  private readonly now: () => number;
  private bankCache: { banks: Bank[]; expiresAt: number } | null = null;
  private bankRequest: Promise<Bank[]> | null = null;

  constructor(
    private readonly config: PaystackConfig,
    options: PaystackOptions = {},
  ) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.bankCacheTtlMs = options.bankCacheTtlMs ?? 6 * 60 * 60 * 1000;
    this.now = options.now ?? Date.now;
  }

  /* ───────────── transport ───────────── */

  private async request<T extends z.ZodType>(
    method: 'GET' | 'POST',
    path: string,
    schema: T,
    body?: unknown,
  ): Promise<z.output<T>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.secretKey}`,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error: unknown) {
      // The request may or may not have been processed: never report this as a clean failure.
      const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new PaystackError(
        timedOut ? 'Paystack did not respond in time.' : 'Could not reach Paystack.',
        504,
        method === 'POST',
      );
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      throw new PaystackError('Paystack returned an unreadable response.', 502, method === 'POST' && response.ok, response.status);
    }

    if (!response.ok) {
      const message = z.object({ message: z.string() }).safeParse(json);
      throw new PaystackError(
        message.success ? message.data.message : `Paystack responded with HTTP ${response.status}.`,
        response.status >= 500 ? 502 : 422,
        response.status >= 500 && method === 'POST',
        response.status,
      );
    }

    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new PaystackError('Paystack returned an unexpected response shape.', 502, method === 'POST', response.status);
    }
    const checked = z.object({ status: z.boolean() }).parse(parsed.data);
    if (!checked.status) {
      throw new PaystackError('Paystack reported the request as unsuccessful.', 422, false, response.status);
    }
    return parsed.data;
  }

  /* ───────────── checkout & verification ───────────── */

  async initializeTransaction(input: InitializeTransactionInput): Promise<InitializedTransaction> {
    const result = await this.request('POST', '/transaction/initialize', initializeSchema, {
      email: input.email,
      amount: input.amountKobo,
      currency: 'NGN',
      reference: input.reference,
      callback_url: input.callbackUrl,
      ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
    });
    return {
      authorizationUrl: result.data.authorization_url,
      accessCode: result.data.access_code,
      reference: result.data.reference,
    };
  }

  async verifyTransaction(reference: string): Promise<VerifiedTransaction> {
    const { data } = await this.request('GET', `/transaction/verify/${encodeURIComponent(reference)}`, verifySchema);
    return {
      providerTransactionId: String(data.id),
      reference: data.reference,
      status: normaliseTransactionStatus(data.status),
      amountKobo: data.amount,
      currency: data.currency,
      paidAt: data.paid_at ?? null,
      gatewayResponse: data.gateway_response ?? '',
      customerEmail: data.customer?.email ?? null,
    };
  }

  /** HMAC-SHA512 of the raw body, keyed with the webhook secret, compared in constant time. */
  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (signature === undefined || signature === '') return false;
    const expected = createHmac('sha512', this.config.webhookSecret).update(rawBody).digest();
    let provided: Buffer;
    try {
      provided = Buffer.from(signature, 'hex');
    } catch {
      return false;
    }
    return provided.length === expected.length && timingSafeEqual(provided, expected);
  }

  /* ───────────── banks & NUBAN ───────────── */

  /** Cached `GET /bank?country=nigeria` (source of truth for bank codes). One in-flight fetch at a time. */
  async listBanks(): Promise<Bank[]> {
    if (this.bankCache !== null && this.bankCache.expiresAt > this.now()) return this.bankCache.banks;
    this.bankRequest ??= this.fetchAllBanks().finally(() => {
      this.bankRequest = null;
    });
    const banks = await this.bankRequest;
    this.bankCache = { banks, expiresAt: this.now() + this.bankCacheTtlMs };
    return banks;
  }

  private async fetchAllBanks(): Promise<Bank[]> {
    const byCode = new Map<string, Bank>();
    for (let page = 1; page <= MAX_BANK_PAGES; page += 1) {
      const result = await this.request(
        'GET',
        `/bank?country=nigeria&perPage=${BANK_PAGE_SIZE}&page=${page}`,
        banksSchema,
      );
      for (const bank of result.data) {
        const usable =
          bank.active !== false && bank.is_deleted !== true && (bank.type === undefined || bank.type === null || bank.type === 'nuban');
        if (usable && !byCode.has(bank.code)) byCode.set(bank.code, { name: bank.name, code: bank.code });
      }
      if (result.data.length < BANK_PAGE_SIZE) break;
    }
    return [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async resolveAccount(input: { bankCode: string; accountNumber: string }): Promise<ResolvedAccount> {
    try {
      const { data } = await this.request(
        'GET',
        `/bank/resolve?account_number=${encodeURIComponent(input.accountNumber)}&bank_code=${encodeURIComponent(input.bankCode)}`,
        resolveSchema,
      );
      return { accountName: data.account_name, accountNumber: data.account_number };
    } catch (error: unknown) {
      if (error instanceof PaystackError && !error.outcomeUnknown && error.providerStatus !== undefined && error.providerStatus < 500) {
        throw new AppError('NUBAN_NOT_RESOLVED', 'We could not verify that bank account. Check the bank and account number.', 422);
      }
      throw error;
    }
  }

  /* ───────────── refunds & transfers ───────────── */

  async createRefund(input: RefundInput): Promise<CreatedRefund> {
    const { data } = await this.request('POST', '/refund', refundSchema, {
      transaction: input.transactionReference,
      amount: input.amountKobo,
      currency: 'NGN',
      ...(input.customerNote === undefined ? {} : { customer_note: input.customerNote }),
      ...(input.merchantNote === undefined ? {} : { merchant_note: input.merchantNote }),
    });
    return {
      providerRefundId: data.id === undefined ? '' : String(data.id),
      status: data.status ?? 'pending',
      amountKobo: data.amount ?? input.amountKobo,
    };
  }

  async createTransferRecipient(input: TransferRecipientInput): Promise<{ recipientCode: string }> {
    const { data } = await this.request('POST', '/transferrecipient', recipientSchema, {
      type: 'nuban',
      name: input.name,
      account_number: input.accountNumber,
      bank_code: input.bankCode,
      currency: 'NGN',
    });
    return { recipientCode: data.recipient_code };
  }

  async initiateTransfer(input: TransferInput): Promise<TransferResult> {
    const { data } = await this.request('POST', '/transfer', transferSchema, {
      source: 'balance',
      amount: input.amountKobo,
      currency: 'NGN',
      recipient: input.recipientCode,
      reference: input.reference,
      reason: input.reason,
    });
    return { transferCode: data.transfer_code, reference: data.reference, status: data.status, amountKobo: data.amount };
  }

  async verifyTransfer(reference: string): Promise<TransferResult> {
    const { data } = await this.request('GET', `/transfer/verify/${encodeURIComponent(reference)}`, transferSchema);
    return { transferCode: data.transfer_code, reference: data.reference, status: data.status, amountKobo: data.amount };
  }
}

const KNOWN_STATUSES = ['success', 'failed', 'abandoned', 'pending', 'ongoing', 'reversed', 'queued'] as const;

/** Unknown provider statuses are treated as 'pending' so they are never mistaken for success. */
function normaliseTransactionStatus(status: string): VerifiedTransaction['status'] {
  const found = KNOWN_STATUSES.find((known) => known === status);
  return found ?? 'pending';
}
