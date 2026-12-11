import type { PgBoss } from 'pg-boss';
import type { EmailMessage } from '../providers';

export const QUEUES = {
  expireReservation: 'expire-reservation',
  sendEmail: 'send-email',
  processRefund: 'process-refund',
  disbursePayout: 'disburse-payout',
  slaMonitor: 'sla-monitor',
  paystackReconcile: 'paystack-reconcile',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface JobPayloads {
  'expire-reservation': Record<string, never>;
  'send-email': EmailMessage;
  'process-refund': { refundId: string };
  'disburse-payout': { payoutId: string };
  'sla-monitor': Record<string, never>;
  'paystack-reconcile': Record<string, never>;
}

export interface EnqueueOptions {
  /** Jobs sharing a key are de-duplicated while one is still queued. */
  singletonKey?: string;
  startAfterSeconds?: number;
}

export interface JobQueue {
  enqueue<Q extends QueueName>(name: Q, payload: JobPayloads[Q], options?: EnqueueOptions): Promise<void>;
}

/** Retry policy per queue. Money-moving jobs retry slowly; their handlers are idempotent. */
export const QUEUE_OPTIONS: Record<QueueName, { retryLimit: number; retryDelay: number; retryBackoff: boolean; expireInSeconds: number }> = {
  'expire-reservation': { retryLimit: 2, retryDelay: 30, retryBackoff: false, expireInSeconds: 120 },
  'send-email': { retryLimit: 8, retryDelay: 30, retryBackoff: true, expireInSeconds: 60 },
  'process-refund': { retryLimit: 5, retryDelay: 60, retryBackoff: true, expireInSeconds: 120 },
  'disburse-payout': { retryLimit: 3, retryDelay: 120, retryBackoff: true, expireInSeconds: 120 },
  'sla-monitor': { retryLimit: 1, retryDelay: 60, retryBackoff: false, expireInSeconds: 300 },
  'paystack-reconcile': { retryLimit: 1, retryDelay: 60, retryBackoff: false, expireInSeconds: 600 },
};

export const ALL_QUEUES: QueueName[] = Object.values(QUEUES);

export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const name of ALL_QUEUES) await boss.createQueue(name, QUEUE_OPTIONS[name]);
}

/** Production queue: durable jobs in PostgreSQL via pg-boss. */
export class PgBossQueue implements JobQueue {
  constructor(private readonly boss: PgBoss) {}

  async enqueue<Q extends QueueName>(name: Q, payload: JobPayloads[Q], options: EnqueueOptions = {}): Promise<void> {
    await this.boss.send(name, payload, {
      ...(options.singletonKey === undefined ? {} : { singletonKey: options.singletonKey }),
      ...(options.startAfterSeconds === undefined ? {} : { startAfter: options.startAfterSeconds }),
    });
  }
}

export interface RecordedJob {
  name: QueueName;
  payload: unknown;
  options: EnqueueOptions | undefined;
}

/** Test/dev double: records jobs so tests can assert on them and run handlers deterministically. */
export class InMemoryQueue implements JobQueue {
  readonly jobs: RecordedJob[] = [];

  enqueue<Q extends QueueName>(name: Q, payload: JobPayloads[Q], options?: EnqueueOptions): Promise<void> {
    if (options?.singletonKey !== undefined && this.jobs.some((j) => j.name === name && j.options?.singletonKey === options.singletonKey)) {
      return Promise.resolve();
    }
    this.jobs.push({ name, payload, options });
    return Promise.resolve();
  }

  named<Q extends QueueName>(name: Q): JobPayloads[Q][] {
    return this.jobs.filter((job) => job.name === name).map((job) => job.payload as JobPayloads[Q]);
  }

  clear(): void {
    this.jobs.length = 0;
  }
}
