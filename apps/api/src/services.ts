import type { ServiceDeps } from './modules/deps';
import { OrdersService } from './modules/orders/orders.service';
import { PaymentsService } from './modules/payments/payments.service';
import { ScannerService } from './modules/tickets/scanner.service';
import { TicketsService } from './modules/tickets/tickets.service';
import { AdminService } from './modules/admin/admin.service';
import { CancellationService } from './modules/finance/cancellation.service';
import { PayoutsService } from './modules/finance/payouts.service';
import { RefundsService } from './modules/finance/refunds.service';
import { SupportService } from './modules/support/support.service';
import { EventsService } from './modules/events/events.service';
import { OrganizersService } from './modules/organizers/organizers.service';

/** Composition root for domain services. Routes receive the instances they need from here. */
export function createServices(deps: ServiceDeps) {
  const organizers = new OrganizersService(deps);
  const events = new EventsService(deps);
  const orders = new OrdersService(deps);
  const payments = new PaymentsService(deps);
  const tickets = new TicketsService(deps);
  const scanner = new ScannerService(deps);
  const refunds = new RefundsService(deps);
  const payouts = new PayoutsService(deps);
  const cancellation = new CancellationService(deps, orders, refunds);
  const support = new SupportService(deps);
  const admin = new AdminService(deps, cancellation);

  // Money-movement events Paystack reports back to us are routed to the module that owns them.
  payments.registerWebhookHandler('refund.processed', (data) => refunds.onProviderEvent('processed', data));
  payments.registerWebhookHandler('refund.failed', (data) => refunds.onProviderEvent('failed', data));
  payments.registerWebhookHandler('transfer.success', (data) => payouts.onTransferEvent('success', data));
  payments.registerWebhookHandler('transfer.failed', (data) => payouts.onTransferEvent('failed', data));
  payments.registerWebhookHandler('transfer.reversed', (data) => payouts.onTransferEvent('failed', data));

  return { organizers, events, orders, payments, tickets, scanner, refunds, payouts, cancellation, support, admin };
}

export type Services = ReturnType<typeof createServices>;
