import type { AppConfig } from '../config';
import { serviceUnavailable } from '../lib/errors';
import { ConsoleEmailProvider, ResendEmailProvider, type MinimalLogger } from './email';
import { PaystackProvider } from './paystack';
import { R2StorageProvider } from './r2';
import type { EmailProvider, PaymentProvider, Providers, StorageProvider } from './types';

export * from './types';
export { PaystackError, PaystackProvider } from './paystack';
export { ConsoleEmailProvider, EmailDeliveryError, ResendEmailProvider } from './email';
export { R2StorageProvider } from './r2';

/** Stands in for a provider whose credentials are not configured: any call answers 503. */
function unconfigured<T extends object>(name: string): T {
  return new Proxy({} as T, {
    get: (_target, property) => {
      if (property === 'then') return undefined; // keep `await provider` from treating it as a thenable
      return () => {
        throw serviceUnavailable('PROVIDER_NOT_CONFIGURED', `${name} is not configured on this server.`);
      };
    },
  });
}

export function createProviders(config: AppConfig, logger: MinimalLogger): Providers {
  const email: EmailProvider =
    config.email === null ? new ConsoleEmailProvider(logger) : new ResendEmailProvider(config.email);
  const payments: PaymentProvider =
    config.paystack === null ? unconfigured<PaymentProvider>('Paystack') : new PaystackProvider(config.paystack);
  const storage: StorageProvider =
    config.r2 === null ? unconfigured<StorageProvider>('Cloudflare R2') : new R2StorageProvider(config.r2);
  return { email, payments, storage };
}
