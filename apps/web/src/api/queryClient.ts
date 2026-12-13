import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './client';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // A 4xx will not fix itself; only retry network and server failures.
      retry: (count, error) => count < 2 && !(error instanceof ApiError && error.status < 500),
    },
    // Never auto-retry writes: a repeated order or payment is worse than an error message.
    mutations: { retry: false },
  },
});
