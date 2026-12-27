import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CreateOrderInput, Order, OrderQuote, OrderQuoteInput, PaymentOutcome } from '@360events/shared';
import { api, ApiError } from './client';
import type { Page } from './events';

export function useOrderQuote(input: OrderQuoteInput | null) {
  return useQuery({
    queryKey: ['orders', 'quote', input],
    queryFn: ({ signal }) => api<OrderQuote>('/orders/quote', { method: 'POST', body: input, signal }),
    enabled: input !== null && input.items.length > 0,
    // Keep the last total on screen while the next one loads; the pay button waits for the fresh one.
    placeholderData: keepPreviousData,
  });
}

export function useMyOrders(page = 1) {
  return useQuery({
    queryKey: ['orders', 'mine', page],
    queryFn: ({ signal }) => api<Page<Order>>(`/orders?page=${page}`, { signal }),
  });
}

/**
 * The key identifies ONE purchase attempt. Reuse it on a double-click or retry so the server returns the
 * same order, and mint a new one only when the cart changes (see `newIdempotencyKey`).
 */
export const newIdempotencyKey = (): string => crypto.randomUUID().replaceAll('-', '');

export const isPriceChanged = (error: unknown): boolean => error instanceof ApiError && error.code === 'PRICE_CHANGED';

export type CheckoutInput = Omit<CreateOrderInput, 'idempotencyKey'> & { idempotencyKey: string };

export function useCreateOrder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: CheckoutInput): Promise<Order> =>
      (await api<{ order: Order }>('/orders', { method: 'POST', body: input })).order,
    // Creating an order reserves seats, so availability is stale too.
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['orders'] }),
        client.invalidateQueries({ queryKey: ['events'] }),
        client.invalidateQueries({ queryKey: ['tickets'] }),
      ]),
  });
}

/** Asks for a Paystack link, then sends the browser to Paystack's hosted page. */
export function usePayOrder() {
  return useMutation({
    mutationFn: async (orderId: string): Promise<void> => {
      const { authorizationUrl } = await api<{ authorizationUrl: string }>(
        `/orders/${encodeURIComponent(orderId)}/pay`,
        { method: 'POST' },
      );
      window.location.assign(authorizationUrl);
    },
  });
}

export function useCancelOrder() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (orderId: string) =>
      api<{ order: Order }>(`/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' }),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ['orders'] }),
        client.invalidateQueries({ queryKey: ['events'] }),
      ]),
  });
}

/** Called on the page Paystack sends the buyer back to. The webhook stays the source of truth; this is for the UI. */
export function usePaymentVerification(reference: string | null) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ['payments', 'verify', reference],
    queryFn: async ({ signal }) => {
      const result = await api<{ outcome: PaymentOutcome; order: Order }>(
        `/payments/verify?reference=${encodeURIComponent(reference ?? '')}`,
        { signal },
      );
      await client.invalidateQueries({ queryKey: ['tickets'] });
      return result;
    },
    enabled: reference !== null,
    retry: false,
    staleTime: Infinity,
  });
}
