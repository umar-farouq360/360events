import { Notifier } from '../modules/notifications/notifier';
import type { ServiceDeps } from '../modules/deps';
import { createServices } from '../services';
import type { TestContext } from './app';

export function depsForTest(ctx: TestContext): ServiceDeps {
  return {
    db: ctx.handle.db,
    config: ctx.config,
    providers: ctx.providers,
    queue: ctx.queue,
    notifier: new Notifier(ctx.queue),
    now: ctx.clock.now,
    logger: { error: () => undefined, warn: () => undefined, info: () => undefined },
  };
}

/** Builds a second set of services on the same database and queue, to call job entry points directly. */
export function createServicesForTest(ctx: TestContext) {
  return createServices(depsForTest(ctx));
}
