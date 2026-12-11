import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { loadConfig, type AppConfig } from '../config';
import { createDb, type DbHandle } from '../db/client';
import { getTestDatabaseUrl } from '../db/env';
import { buildApp, type BuildAppDeps } from '../app';
import { InMemoryQueue } from '../jobs/queue';
import type { Providers } from '../providers';
import { createProviders } from '../providers';
import { FakePaymentProvider, FakeStorageProvider } from './fakes';
import { MemoryEmailProvider } from './email';
import { truncateAll } from './db';

export const TEST_ORIGIN = 'http://localhost:3000';

export interface TestClock {
  value: number;
  now: () => number;
  advance: (ms: number) => void;
}

export function createClock(start = Date.now()): TestClock {
  const clock: TestClock = {
    value: start,
    now: () => clock.value,
    advance: (ms) => {
      clock.value += ms;
    },
  };
  return clock;
}

export interface TestContext {
  app: FastifyInstance;
  email: MemoryEmailProvider;
  queue: InMemoryQueue;
  payments: FakePaymentProvider;
  providers: Providers;
  clock: TestClock;
  handle: DbHandle;
  config: AppConfig;
  close: () => Promise<void>;
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const base = loadConfig({ NODE_ENV: 'test', APP_URL: TEST_ORIGIN });
  return {
    ...base,
    // High limits so ordinary tests never trip them; rate-limit tests lower them explicitly.
    rateLimit: { globalMax: 10_000, authMax: 10_000, windowMs: 60_000 },
    ...overrides,
  };
}

/** Builds the real app against the test database with an in-memory email provider and a fake clock. */
export async function createTestContext(
  options: { config?: Partial<AppConfig>; deps?: Partial<BuildAppDeps>; beforeReady?: (app: FastifyInstance) => void | Promise<void> } = {},
): Promise<TestContext> {
  const handle = createDb(getTestDatabaseUrl());
  await truncateAll(handle.db);
  const config = testConfig(options.config);
  const email = new MemoryEmailProvider();
  const clock = createClock();
  const queue = new InMemoryQueue();
  const payments = new FakePaymentProvider();
  const baseProviders = createProviders(config, { info: () => undefined });
  const providers: Providers = { ...baseProviders, email, payments, storage: new FakeStorageProvider() };
  const app = await buildApp({
    config,
    db: handle.db,
    providers,
    queue,
    now: clock.now,
    ...options.deps,
  });
  if (options.beforeReady !== undefined) await options.beforeReady(app);
  await app.ready();
  return {
    app,
    email,
    queue,
    payments,
    providers,
    clock,
    handle,
    config,
    close: async () => {
      await app.close();
      await handle.pool.end();
    },
  };
}

export function sessionCookieOf(response: LightMyRequestResponse, cookieName = 'sid_360events'): string | undefined {
  const cookie = response.cookies.find((c) => c.name === cookieName);
  return cookie === undefined || cookie.value === '' ? undefined : cookie.value;
}

/** POST with the Origin header a browser would send. */
export function post(
  app: FastifyInstance,
  url: string,
  payload: unknown,
  session?: string,
  extraHeaders: Record<string, string> = {},
): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'POST',
    url,
    payload: payload as Record<string, unknown>,
    headers: {
      origin: TEST_ORIGIN,
      ...(session === undefined ? {} : { cookie: `sid_360events=${session}` }),
      ...extraHeaders,
    },
  });
}

export function get(app: FastifyInstance, url: string, session?: string): Promise<LightMyRequestResponse> {
  return app.inject({
    method: 'GET',
    url,
    headers: session === undefined ? {} : { cookie: `sid_360events=${session}` },
  });
}
