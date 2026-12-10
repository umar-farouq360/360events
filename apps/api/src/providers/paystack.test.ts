import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AppError } from '../lib/errors';
import { PaystackError, PaystackProvider } from './paystack';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(responder: (call: Call) => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string>,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(call);
    return responder(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const config = { secretKey: 'sk_test_abc', webhookSecret: 'whsec_abc', baseUrl: 'https://api.paystack.test' };

describe('PaystackProvider', () => {
  it('initialises a transaction in kobo/NGN with bearer auth and NO split/subaccount fields (DEC-010)', async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json({ status: true, data: { authorization_url: 'https://checkout.paystack.test/x', access_code: 'ac', reference: 'ref_1' } }),
    );
    const result = await new PaystackProvider(config, { fetchImpl }).initializeTransaction({
      email: 'a@b.com',
      amountKobo: 1_050_000,
      reference: 'ref_1',
      callbackUrl: 'https://360events.ng/orders/1',
      metadata: { orderId: 'o1' },
    });
    expect(result).toEqual({ authorizationUrl: 'https://checkout.paystack.test/x', accessCode: 'ac', reference: 'ref_1' });
    const call = calls[0];
    expect(call?.url).toBe('https://api.paystack.test/transaction/initialize');
    expect(call?.headers['Authorization']).toBe('Bearer sk_test_abc');
    expect(call?.body).toMatchObject({ amount: 1_050_000, currency: 'NGN', reference: 'ref_1', email: 'a@b.com' });
    expect(Object.keys(call?.body as object)).not.toContain('subaccount');
    expect(Object.keys(call?.body as object)).not.toContain('split_code');
  });

  it('maps a verified transaction and treats unknown statuses as pending, never success', async () => {
    const make = (status: string) =>
      new PaystackProvider(config, {
        fetchImpl: fakeFetch(() =>
          json({
            status: true,
            data: { id: 42, status, reference: 'ref 1', amount: 500_000, currency: 'NGN', paid_at: '2030-01-01T10:00:00Z', gateway_response: 'Successful', customer: { email: 'a@b.com' } },
          }),
        ).fetchImpl,
      });
    const ok = await make('success').verifyTransaction('ref 1');
    expect(ok).toMatchObject({ providerTransactionId: '42', status: 'success', amountKobo: 500_000, currency: 'NGN', customerEmail: 'a@b.com' });
    expect((await make('something_new').verifyTransaction('ref 1')).status).toBe('pending');
  });

  it('url-encodes the reference when verifying', async () => {
    const { fetchImpl, calls } = fakeFetch(() =>
      json({ status: true, data: { id: 1, status: 'success', reference: 'a/b', amount: 1, currency: 'NGN' } }),
    );
    await new PaystackProvider(config, { fetchImpl }).verifyTransaction('a/b?x=1');
    expect(calls[0]?.url).toBe('https://api.paystack.test/transaction/verify/a%2Fb%3Fx%3D1');
  });

  describe('webhook signature', () => {
    const provider = new PaystackProvider(config, { fetchImpl: fakeFetch(() => json({})).fetchImpl });
    const raw = JSON.stringify({ event: 'charge.success', data: { reference: 'ref_1' } });
    const sign = (body: string, secret = 'whsec_abc') => createHmac('sha512', secret).update(body).digest('hex');

    it('accepts the exact raw body signed with the webhook secret', () => {
      expect(provider.verifyWebhookSignature(raw, sign(raw))).toBe(true);
      expect(provider.verifyWebhookSignature(Buffer.from(raw), sign(raw))).toBe(true);
    });

    it('rejects a missing, malformed, wrong-secret or body-altered signature', () => {
      expect(provider.verifyWebhookSignature(raw, undefined)).toBe(false);
      expect(provider.verifyWebhookSignature(raw, '')).toBe(false);
      expect(provider.verifyWebhookSignature(raw, 'not-hex')).toBe(false);
      expect(provider.verifyWebhookSignature(raw, sign(raw, 'other-secret'))).toBe(false);
      expect(provider.verifyWebhookSignature(raw + ' ', sign(raw))).toBe(false);
      expect(provider.verifyWebhookSignature(raw, sign(raw).slice(0, 20))).toBe(false);
    });
  });

  describe('banks', () => {
    const bank = (code: string, name: string, extra: object = {}) => ({ name, code, active: true, is_deleted: false, type: 'nuban', ...extra });

    it('fetches Nigerian banks, filters inactive/non-NUBAN, de-duplicates, sorts, and caches', async () => {
      const { fetchImpl, calls } = fakeFetch(() =>
        json({
          status: true,
          data: [bank('058', 'GTBank'), bank('044', 'Access Bank'), bank('044', 'Access Bank dup'), bank('999', 'Closed', { active: false }), bank('888', 'Momo', { type: 'mobile_money' })],
        }),
      );
      let now = 0;
      const provider = new PaystackProvider(config, { fetchImpl, now: () => now, bankCacheTtlMs: 1000 });
      const banks = await provider.listBanks();
      expect(banks).toEqual([{ name: 'Access Bank', code: '044' }, { name: 'GTBank', code: '058' }]);
      expect(calls[0]?.url).toContain('/bank?country=nigeria');
      await provider.listBanks();
      expect(calls).toHaveLength(1);
      now = 1001;
      await provider.listBanks();
      expect(calls).toHaveLength(2);
    });

    it('shares one in-flight request between concurrent callers', async () => {
      const { fetchImpl, calls } = fakeFetch(() => json({ status: true, data: [bank('058', 'GTBank')] }));
      const provider = new PaystackProvider(config, { fetchImpl });
      await Promise.all([provider.listBanks(), provider.listBanks(), provider.listBanks()]);
      expect(calls).toHaveLength(1);
    });

    it('follows pagination until a short page', async () => {
      const page1 = Array.from({ length: 100 }, (_, i) => bank(String(100 + i), `Bank ${i}`));
      const { fetchImpl, calls } = fakeFetch((call) =>
        json({ status: true, data: call.url.includes('page=1') ? page1 : [bank('900', 'Last Bank')] }),
      );
      const banks = await new PaystackProvider(config, { fetchImpl }).listBanks();
      expect(banks).toHaveLength(101);
      expect(calls).toHaveLength(2);
    });
  });

  describe('NUBAN resolution', () => {
    it('returns the resolved account name', async () => {
      const { fetchImpl, calls } = fakeFetch(() => json({ status: true, data: { account_number: '0123456789', account_name: 'CHINEDU OKAFOR' } }));
      const resolved = await new PaystackProvider(config, { fetchImpl }).resolveAccount({ bankCode: '058', accountNumber: '0123456789' });
      expect(resolved).toEqual({ accountName: 'CHINEDU OKAFOR', accountNumber: '0123456789' });
      expect(calls[0]?.url).toBe('https://api.paystack.test/bank/resolve?account_number=0123456789&bank_code=058');
    });

    it('maps a Paystack 422 to a friendly NUBAN_NOT_RESOLVED, but leaves 5xx as provider errors', async () => {
      const bad = new PaystackProvider(config, { fetchImpl: fakeFetch(() => json({ status: false, message: 'Could not resolve account name' }, 422)).fetchImpl });
      await expect(bad.resolveAccount({ bankCode: '058', accountNumber: '0000000000' })).rejects.toMatchObject({ code: 'NUBAN_NOT_RESOLVED', statusCode: 422 });
      const down = new PaystackProvider(config, { fetchImpl: fakeFetch(() => json({ status: false, message: 'boom' }, 503)).fetchImpl });
      await expect(down.resolveAccount({ bankCode: '058', accountNumber: '0123456789' })).rejects.toMatchObject({ code: 'PAYSTACK_ERROR' });
    });
  });

  describe('refunds and transfers', () => {
    it('creates a refund against the original transaction reference', async () => {
      const { fetchImpl, calls } = fakeFetch(() => json({ status: true, data: { id: 777, status: 'pending', amount: 250_000 } }));
      const refund = await new PaystackProvider(config, { fetchImpl }).createRefund({ transactionReference: 'ref_1', amountKobo: 250_000, merchantNote: 'cancelled' });
      expect(refund).toEqual({ providerRefundId: '777', status: 'pending', amountKobo: 250_000 });
      expect(calls[0]?.body).toMatchObject({ transaction: 'ref_1', amount: 250_000, currency: 'NGN', merchant_note: 'cancelled' });
    });

    it('creates a NUBAN recipient, then a balance transfer keyed by a caller-supplied reference', async () => {
      const { fetchImpl, calls } = fakeFetch((call) =>
        call.url.endsWith('/transferrecipient')
          ? json({ status: true, data: { recipient_code: 'RCP_1' } })
          : json({ status: true, data: { transfer_code: 'TRF_1', reference: 'payout-evt1-pre_event', status: 'pending', amount: 800_000 } }),
      );
      const provider = new PaystackProvider(config, { fetchImpl });
      const recipient = await provider.createTransferRecipient({ name: 'OKAFOR LIVE', accountNumber: '0123456789', bankCode: '058' });
      expect(recipient.recipientCode).toBe('RCP_1');
      const transfer = await provider.initiateTransfer({ amountKobo: 800_000, recipientCode: 'RCP_1', reference: 'payout-evt1-pre_event', reason: 'Event payout' });
      expect(transfer).toMatchObject({ transferCode: 'TRF_1', status: 'pending', amountKobo: 800_000 });
      expect(calls[1]?.body).toMatchObject({ source: 'balance', recipient: 'RCP_1', reference: 'payout-evt1-pre_event', currency: 'NGN' });
    });
  });

  describe('failure handling', () => {
    it('marks a timed-out POST as outcome-unknown so callers verify instead of assuming failure (§11.3)', async () => {
      const timeout = fakeFetch(() => {
        throw new DOMException('timed out', 'TimeoutError');
      });
      const error = await new PaystackProvider(config, { fetchImpl: timeout.fetchImpl })
        .initializeTransaction({ email: 'a@b.com', amountKobo: 1, reference: 'r', callbackUrl: 'https://x.test' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PaystackError);
      expect(error).toMatchObject({ code: 'PAYSTACK_OUTCOME_UNKNOWN', outcomeUnknown: true, statusCode: 504 });
    });

    it('does not mark a timed-out GET as outcome-unknown (reads are safe to retry)', async () => {
      const timeout = fakeFetch(() => {
        throw new DOMException('timed out', 'TimeoutError');
      });
      const error = await new PaystackProvider(config, { fetchImpl: timeout.fetchImpl }).verifyTransaction('r').catch((e: unknown) => e);
      expect(error).toMatchObject({ outcomeUnknown: false });
    });

    it('rejects a malformed provider body and a status:false envelope', async () => {
      const malformed = new PaystackProvider(config, { fetchImpl: fakeFetch(() => json({ status: true, data: { nope: 1 } })).fetchImpl });
      await expect(malformed.verifyTransaction('r')).rejects.toBeInstanceOf(AppError);
      const unsuccessful = new PaystackProvider(config, {
        fetchImpl: fakeFetch(() => json({ status: false, message: 'no', data: { id: 1, status: 'success', reference: 'r', amount: 1, currency: 'NGN' } })).fetchImpl,
      });
      await expect(unsuccessful.verifyTransaction('r')).rejects.toMatchObject({ code: 'PAYSTACK_ERROR' });
    });
  });
});
