import type { AppConfig } from '../config';
import type { Database } from '../db/client';
import type { JobQueue } from '../jobs/queue';
import type { Providers } from '../providers';
import type { Notifier } from './notifications/notifier';

export interface Logger {
  error(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  info(obj: Record<string, unknown>, msg: string): void;
}

/** Everything a domain service needs. Services never reach for globals, so tests can swap any piece. */
export interface ServiceDeps {
  db: Database;
  config: AppConfig;
  providers: Providers;
  queue: JobQueue;
  notifier: Notifier;
  now: () => number;
  logger: Logger;
}
