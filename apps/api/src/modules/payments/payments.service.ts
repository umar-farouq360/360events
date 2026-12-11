import { createHash, randomBytes } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { assertTransition, ORDER_TRANSITIONS, PAYMENT_GRACE_MS, type Order } from '@360events/shared';
import { events, orders, paymentAttempts, webhookEvents } from '../../db/schema';
import { AfterCommit } from '../../lib/after-commit';
import { recordAudit, type DbExecutor } from '../../lib/audit';
import { AppError, conflict, notFound } from '../../lib/errors';
import type { AuthUser } from '../auth/types';
import type { ServiceDeps } from '../deps';
import { createRefundTx } from '../finance/refund-core';
import { fulfilOrder, type OrderRow } from '../orders/fulfillment';
import { orderToDto } from '../orders/order.mapper';
import { PaystackError } from '../../providers/paystack';

export type PaymentOutcome =
  | 'confirmed'
  | 'already_processed'
  | 'not_successful'
  | 'unknown_reference'
  | 'amount_mismatch'
  | 'unfulfillable_refunded'
  | 'duplicate_refunded';

const SYSTEM = { actorId: null, actorLabel: 'system:payments' } as const;
const SYSTEM_CTX = { ip: 'system', userAgent: null } as const;

const webhookSchema = z.object({ event: z.string(), data: z.record(z.string(), z.unknown()) });

export type WebhookHandler = (data: Record<string, unknown>) => Promise<void>;

export class PaymentsService {
  private readonly webhookHandlers = new Map<string, WebhookHandler>();

  constructor(private readonly deps: ServiceDeps) {}

  private get db() {
    return this.deps.db;
  }

  /** Paystack test keys (sk_test_) are tagged sandbox so test traffic can never be mistaken for live money. */
  providerName(): 'paystack' | 'paystack_sandbox' {
    return this.deps.config.paystack?.secretKey.startsWith('sk_live_') === true ? 'paystack' : 'paystack_sandbox';
  }

  /** Other modules (refunds, payouts) subscribe to the provider events they own. */
  registerWebhookHandler(event: string, handler: WebhookHandler): void {
    this.webhookHandlers.set(event, handler);
  }

  /* ───────────── checkout ───────────── */

  async initiate(user: AuthUser, orderId: string): Promise<{ authorizationUrl: string; reference: string }> {
    const nowMs = this.deps.now();
    const attempt = await this.db.transaction(async (tx) => {
      const [order] = await tx.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, user.id))).limit(1).for('update');
      if (order === undefined) throw notFound('Order not found.');
      if (order.status !== 'pending') throw conflict('INVALID_STATE', `An order that is ${order.status} cannot be paid.`);
      if (order.totalKobo === 0) throw conflict('NO_PAYMENT_REQUIRED', 'This order is free and needs no payment.');
      if (Math.max(order.reservationExpiresAt.getTime(), order.paymentGraceUntil?.getTime() ?? 0) <= nowMs) {
        throw conflict('RESERVATION_EXPIRED', 'Your reservation has expired. Please start a new order.');
      }
      // One live attempt at a time; older unfinished ones are abandoned (they can still succeed later: abandoned -> successful).
      await tx.update(paymentAttempts).set({ status: 'abandoned' }).where(and(eq(paymentAttempts.orderId, orderId), inArray(paymentAttempts.status, ['pending', 'processing'])));
      const [created] = await tx
        .insert(paymentAttempts)
        .values({ orderId, reference: `360e-${randomBytes(12).toString('hex')}`, provider: this.providerName(), amountKobo: order.totalKobo })
        .returning();
      if (created === undefined) throw new Error('attempt insert failed');
      // §8.4: starting a payment extends the hold by the grace period so a slow checkout is not cut off.
      await tx.update(orders).set({ paymentGraceUntil: new Date(Math.max(order.paymentGraceUntil?.getTime() ?? 0, nowMs + PAYMENT_GRACE_MS)) }).where(eq(orders.id, orderId));
      return created;
    });

    try {
      const init = await this.deps.providers.payments.initializeTransaction({
        email: user.email,
        amountKobo: attempt.amountKobo,
        reference: attempt.reference,
        callbackUrl: `${this.deps.config.appUrl}/checkout/callback?order=${orderId}`,
        metadata: { orderId },
      });
      await this.db.update(paymentAttempts).set({ status: 'processing' }).where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.status, 'pending')));
      return { authorizationUrl: init.authorizationUrl, reference: attempt.reference };
    } catch (error: unknown) {
      const unknown = error instanceof PaystackError && error.outcomeUnknown;
      await this.db
        .update(paymentAttempts)
        .set({ status: unknown ? 'pending_verification' : 'failed', gatewayResponse: error instanceof Error ? error.message : 'unknown error' })
        .where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.status, 'pending')));
      if (unknown) {
        throw new AppError('PAYMENT_PROVIDER_TIMEOUT', 'The payment service is slow to respond. Please try again in a moment.', 504);
      }
      throw new AppError('PAYMENT_PROVIDER_ERROR', 'We could not start the payment. Please try again.', 502);
    }
  }

  async verifyForUser(user: AuthUser, reference: string): Promise<{ outcome: PaymentOutcome; order: Order }> {
    const [attempt] = await this.db.select().from(paymentAttempts).where(eq(paymentAttempts.reference, reference)).limit(1);
    if (attempt === undefined) throw notFound('Payment not found.');
    const [owned] = await this.db.select().from(orders).where(and(eq(orders.id, attempt.orderId), eq(orders.userId, user.id))).limit(1);
    if (owned === undefined) throw notFound('Payment not found.');

    const outcome = await this.applyPayment(reference);
    const [order] = await this.db.select().from(orders).where(eq(orders.id, attempt.orderId)).limit(1);
    const [items, [event]] = await Promise.all([
      this.db.query.orderItems.findMany({ where: (t, { eq: equals }) => equals(t.orderId, attempt.orderId) }),
      this.db.select({ title: events.title }).from(events).where(eq(events.id, owned.eventId)).limit(1),
    ]);
    return { outcome, order: orderToDto(order ?? owned, items, event?.title ?? '') };
  }

  /* ───────────── the single payment-confirmation path ───────────── */

  /**
   * Used by the webhook, the browser callback and the reconcile job. Never trusts the caller: the amount,
   * currency, reference and status are all re-read from Paystack. Idempotent under concurrent calls.
   */
  async applyPayment(reference: string): Promise<PaymentOutcome> {
    const [known] = await this.db.select().from(paymentAttempts).where(eq(paymentAttempts.reference, reference)).limit(1);
    if (known === undefined) return 'unknown_reference';
    if (known.status === 'successful') return 'already_processed';

    const verified = await this.deps.providers.payments.verifyTransaction(reference);
    if (verified.status !== 'success') {
      if (['failed', 'abandoned', 'reversed'].includes(verified.status) && ['pending', 'processing', 'pending_verification'].includes(known.status)) {
        await this.db.update(paymentAttempts).set({ status: 'failed', gatewayResponse: verified.gatewayResponse }).where(and(eq(paymentAttempts.id, known.id), inArray(paymentAttempts.status, ['pending', 'processing', 'pending_verification'])));
      }
      return 'not_successful';
    }
    if (verified.reference !== reference || verified.currency !== 'NGN' || verified.amountKobo !== known.amountKobo) {
      // Money moved but not the amount we asked for: never auto-confirm. A human must look at it.
      await this.db.update(paymentAttempts).set({ status: 'pending_verification', gatewayResponse: `AMOUNT_MISMATCH expected=${known.amountKobo} got=${verified.amountKobo} ${verified.currency}` }).where(and(eq(paymentAttempts.id, known.id), inArray(paymentAttempts.status, ['pending', 'processing'])));
      await recordAudit(this.db, { ...SYSTEM, action: 'payment.amount_mismatch', entityType: 'payment_attempt', entityId: known.id, newState: { expectedKobo: known.amountKobo, receivedKobo: verified.amountKobo, currency: verified.currency } }, SYSTEM_CTX);
      this.deps.logger.error({ reference, expected: known.amountKobo, got: verified.amountKobo }, 'payment amount mismatch');
      return 'amount_mismatch';
    }

    const after = new AfterCommit();
    const outcome = await this.db.transaction(async (tx): Promise<PaymentOutcome> => {
      const [order] = await tx.select().from(orders).where(eq(orders.id, known.orderId)).limit(1).for('update');
      const [attempt] = await tx.select().from(paymentAttempts).where(eq(paymentAttempts.id, known.id)).limit(1).for('update');
      if (order === undefined || attempt === undefined) throw new Error('payment without order');
      if (attempt.status === 'successful') return 'already_processed';

      await tx.update(paymentAttempts).set({ status: 'successful', verifiedAt: new Date(this.deps.now()), gatewayResponse: verified.gatewayResponse }).where(eq(paymentAttempts.id, attempt.id));

      if (order.status === 'pending' || order.status === 'expired') {
        const result = await fulfilOrder(this.deps, tx, order, { reclaim: order.status === 'expired', attemptId: attempt.id }, after);
        if (result === 'confirmed') return 'confirmed';
        return this.refundUnfulfillable(tx, order, attempt.id, after);
      }
      if (order.status === 'cancelled') return this.refundUnfulfillable(tx, order, attempt.id, after);

      // confirmed / completed / already refunded as unfulfillable: this is a second payment for the same order.
      return this.refundDuplicate(tx, order, attempt.id, after);
    });
    await after.run(this.deps.logger);
    return outcome;
  }

  private async refundUnfulfillable(tx: DbExecutor, order: OrderRow, attemptId: string, after: AfterCommit): Promise<PaymentOutcome> {
    assertTransition('order', ORDER_TRANSITIONS, order.status, 'unfulfillable_late_payment');
    await tx.update(orders).set({ status: 'unfulfillable_late_payment', paymentStatus: 'successful' }).where(eq(orders.id, order.id));
    await createRefundTx(
      this.deps,
      tx,
      { order, kind: 'unfulfilled', reason: 'technical_fault', paymentAttemptId: attemptId, ticketAmountKobo: order.subtotalKobo, feeAmountKobo: order.feeKobo, note: 'Payment received after the order could no longer be fulfilled; refunded in full.' },
      after,
    );
    await recordAudit(tx, { ...SYSTEM, action: 'payment.unfulfillable_refunded', entityType: 'order', entityId: order.id, previousState: { status: order.status } }, SYSTEM_CTX);
    return 'unfulfillable_refunded';
  }

  private async refundDuplicate(tx: DbExecutor, order: OrderRow, attemptId: string, after: AfterCommit): Promise<PaymentOutcome> {
    await createRefundTx(
      this.deps,
      tx,
      { order, kind: 'duplicate', reason: 'technical_fault', paymentAttemptId: attemptId, ticketAmountKobo: order.subtotalKobo, feeAmountKobo: order.feeKobo, note: `Duplicate payment (attempt ${attemptId}); refunded in full.` },
      after,
    );
    await recordAudit(tx, { ...SYSTEM, action: 'payment.duplicate_refunded', entityType: 'order', entityId: order.id, newState: { attemptId } }, SYSTEM_CTX);
    return 'duplicate_refunded';
  }

  /* ───────────── webhook ───────────── */

  /**
   * §11.2: verify the signature on the RAW body, durably record the event BEFORE acknowledging, deduplicate,
   * then process. If processing throws, the row is marked failed and the error propagates so the HTTP layer
   * answers 500 and Paystack retries.
   */
  async handleWebhook(rawBody: Buffer, signature: string | undefined): Promise<{ duplicate: boolean }> {
    if (!this.deps.providers.payments.verifyWebhookSignature(rawBody, signature)) {
      throw new AppError('INVALID_SIGNATURE', 'Invalid webhook signature.', 401);
    }
    let parsed: z.infer<typeof webhookSchema>;
    try {
      parsed = webhookSchema.parse(JSON.parse(rawBody.toString('utf8')));
    } catch {
      throw new AppError('INVALID_PAYLOAD', 'Malformed webhook payload.', 400);
    }
    const data = parsed.data;
    const identity = [data['id'], data['reference'], data['transfer_code']].find((v) => typeof v === 'string' || typeof v === 'number');
    const providerEventId = `${parsed.event}:${identity !== undefined ? String(identity) : createHash('sha256').update(rawBody).digest('hex')}`;

    const provider = this.providerName();
    const inserted = await this.db
      .insert(webhookEvents)
      .values({ provider, providerEventId, eventType: parsed.event, payloadJson: parsed })
      .onConflictDoNothing({ target: [webhookEvents.provider, webhookEvents.providerEventId] })
      .returning({ id: webhookEvents.id });

    let rowId = inserted[0]?.id;
    if (rowId === undefined) {
      const [existing] = await this.db.select().from(webhookEvents).where(and(eq(webhookEvents.provider, provider), eq(webhookEvents.providerEventId, providerEventId))).limit(1);
      if (existing === undefined) throw new Error('webhook row vanished');
      if (existing.status === 'processed' || existing.status === 'ignored') return { duplicate: true };
      rowId = existing.id; // a previous delivery failed part-way: process it again
    }

    try {
      const status = await this.dispatch(parsed.event, data);
      await this.db.update(webhookEvents).set({ status, processedAt: new Date(this.deps.now()) }).where(eq(webhookEvents.id, rowId));
    } catch (error: unknown) {
      await this.db.update(webhookEvents).set({ status: 'failed' }).where(eq(webhookEvents.id, rowId));
      throw error;
    }
    return { duplicate: false };
  }

  private async dispatch(event: string, data: Record<string, unknown>): Promise<'processed' | 'ignored'> {
    if (event === 'charge.success') {
      const reference = data['reference'];
      if (typeof reference !== 'string') return 'ignored';
      await this.applyPayment(reference);
      return 'processed';
    }
    const handler = this.webhookHandlers.get(event);
    if (handler === undefined) return 'ignored';
    await handler(data);
    return 'processed';
  }

  /** Used by the reconcile job: settle attempts whose outcome we never heard about. */
  async reconcileStaleAttempts(olderThanMs: number, limit = 100): Promise<{ checked: number; confirmed: number }> {
    const cutoff = new Date(this.deps.now() - olderThanMs);
    const stale = await this.db
      .select({ reference: paymentAttempts.reference })
      .from(paymentAttempts)
      .where(and(inArray(paymentAttempts.status, ['pending', 'processing', 'pending_verification', 'abandoned']), sql`${paymentAttempts.createdAt} < ${cutoff}`, sql`${paymentAttempts.createdAt} > ${new Date(this.deps.now() - 86_400_000)}`))
      .limit(limit);
    let confirmed = 0;
    for (const { reference } of stale) {
      try {
        const outcome = await this.applyPayment(reference);
        if (outcome === 'confirmed' || outcome === 'unfulfillable_refunded' || outcome === 'duplicate_refunded') confirmed += 1;
      } catch (error: unknown) {
        this.deps.logger.error({ err: error, reference }, 'reconcile: could not settle attempt');
      }
    }
    return { checked: stale.length, confirmed };
  }
}
