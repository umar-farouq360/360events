import { sql } from 'drizzle-orm';
import { users } from '../db/schema';
import type { ServiceDeps } from '../modules/deps';
import type { Services } from '../services';
import type { JobPayloads, QueueName } from './queue';

type Handler<Q extends QueueName> = (payload: JobPayloads[Q]) => Promise<unknown>;
export type JobHandlers = { [Q in QueueName]: Handler<Q> };

const HOUR_MS = 3_600_000;

/**
 * Every handler is idempotent: pg-boss delivers at least once, so each one re-checks current state under a
 * row lock and does nothing if the work has already been done.
 */
export function createJobHandlers(services: Services, deps: ServiceDeps): JobHandlers {
  const sweep = async () => {
    const completed = await services.events.completeFinishedEvents();

    let refundsCreated = 0;
    for (const eventId of await services.cancellation.eventsWithOutstandingRefunds()) {
      refundsCreated += (await services.cancellation.refundPaidOrders(eventId)).refundsCreated;
    }
    const requeued = await services.refunds.requeueStuckApproved(10 * 60_000);
    const { created: payoutsCreated } = await services.payouts.evaluateMilestones();

    // One digest per finance admin per 6 hours, only if something needs a human.
    const alerts = await services.admin.alerts();
    let digests = 0;
    if (alerts.length > 0) {
      const admins = await deps.db
        .select({ id: users.id, email: users.email, permissions: users.adminPermissions })
        .from(users)
        .where(sql`${users.roles} @> ARRAY['admin']::user_role[]`);
      const window = Math.floor(deps.now() / (6 * HOUR_MS));
      for (const admin of admins.filter((a) => a.permissions.includes('finance:refund:process') || a.permissions.includes('finance:payout:approve'))) {
        await deps.notifier.notify(
          admin.email,
          {
            subject: `360Events: ${alerts.length} item${alerts.length === 1 ? '' : 's'} need attention`,
            paragraphs: alerts.slice(0, 20).map((a) => `[${a.severity.toUpperCase()}] ${a.code} (${a.entityType} ${a.entityId}): ${a.message}`),
            action: { label: 'Open the admin dashboard', url: `${deps.config.appUrl}/admin/alerts` },
          },
          `sla-digest:${admin.id}:${window}`,
        );
        digests += 1;
      }
    }
    return { completed, refundsCreated, requeued, payoutsCreated, alerts: alerts.length, digests };
  };

  return {
    'expire-reservation': () => services.orders.expireDueReservations(),
    'send-email': (message) => deps.providers.email.send(message),
    'process-refund': ({ refundId }) => services.refunds.processRefund(refundId),
    'disburse-payout': ({ payoutId }) => services.payouts.disburse(payoutId),
    'sla-monitor': sweep,
    'paystack-reconcile': async () => {
      const payments = await services.payments.reconcileStaleAttempts(15 * 60_000);
      const payouts = await services.payouts.reconcileProcessing(10 * 60_000);
      return { payments, payouts };
    },
  };
}
