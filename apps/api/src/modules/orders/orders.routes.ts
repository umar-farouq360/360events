import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { createOrderSchema, orderQuoteSchema, TICKET_STATUSES, type Order } from '@360events/shared';
import { idParamSchema, typed } from '../../lib/http-schemas';
import { pageResponseSchema, paginationSchema } from '../../lib/pagination';
import { currentUser } from '../../lib/request';
import type { PaymentOutcome, PaymentsService } from '../payments/payments.service';
import type { TicketsService, TicketView } from '../tickets/tickets.service';
import type { OrdersService, OrderQuote } from './orders.service';

const orderDto = typed<Order>();

export function ordersRoutes(orders: OrdersService, payments: PaymentsService, tickets: TicketsService, limits: { payMax: number; windowMs: number }) {
  return async (instance: FastifyInstance): Promise<void> => {
    const app = instance.withTypeProvider<ZodTypeProvider>();
    const verified = [instance.requireVerifiedEmail];
    const authed = [instance.requireAuth];

    app.addHook('onSend', async (_request, reply) => {
      void reply.header('Cache-Control', 'no-store');
    });

    app.post('/orders/quote', { schema: { tags: ['orders'], body: orderQuoteSchema, response: { 200: typed<OrderQuote>() } } }, async (request) => orders.quote(request.body));

    app.post(
      '/orders',
      { preHandler: verified, schema: { tags: ['orders'], body: createOrderSchema, response: { 200: z.object({ order: orderDto }), 201: z.object({ order: orderDto }) } } },
      async (request, reply) => {
        const { order, created } = await orders.create(currentUser(request), request.body);
        return reply.status(created ? 201 : 200).send({ order });
      },
    );

    app.get('/orders', { preHandler: authed, schema: { tags: ['orders'], querystring: paginationSchema, response: { 200: pageResponseSchema(orderDto) } } }, async (request) =>
      orders.listMine(currentUser(request).id, request.query.page, request.query.pageSize),
    );

    app.get('/orders/:id', { preHandler: authed, schema: { tags: ['orders'], params: idParamSchema, response: { 200: z.object({ order: orderDto }) } } }, async (request) => ({
      order: await orders.getMine(currentUser(request).id, request.params.id),
    }));

    app.post('/orders/:id/cancel', { preHandler: authed, schema: { tags: ['orders'], params: idParamSchema, response: { 200: z.object({ order: orderDto }) } } }, async (request) => ({
      order: await orders.cancelPending(currentUser(request).id, request.params.id),
    }));

    /* ─── payment ─── */
    app.post(
      '/orders/:id/pay',
      { preHandler: verified, config: { rateLimit: { max: limits.payMax, timeWindow: limits.windowMs } }, schema: { tags: ['payments'], params: idParamSchema, response: { 200: z.object({ authorizationUrl: z.string(), reference: z.string() }) } } },
      async (request) => payments.initiate(currentUser(request), request.params.id),
    );

    app.get(
      '/payments/verify',
      { preHandler: authed, schema: { tags: ['payments'], querystring: z.object({ reference: z.string().min(1).max(100) }), response: { 200: typed<{ outcome: PaymentOutcome; order: Order }>() } } },
      async (request) => payments.verifyForUser(currentUser(request), request.query.reference),
    );

    /* ─── tickets ─── */
    app.get(
      '/tickets',
      { preHandler: authed, schema: { tags: ['tickets'], querystring: z.object({ status: z.enum(TICKET_STATUSES).optional() }), response: { 200: typed<{ tickets: TicketView[] }>() } } },
      async (request) => ({ tickets: await tickets.listMine(currentUser(request).id, request.query.status) }),
    );

    app.get('/tickets/:id', { preHandler: authed, schema: { tags: ['tickets'], params: idParamSchema, response: { 200: typed<TicketView>() } } }, async (request) =>
      tickets.getMine(currentUser(request).id, request.params.id),
    );
  };
}
