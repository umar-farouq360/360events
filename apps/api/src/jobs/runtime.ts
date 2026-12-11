import type { Job, PgBoss } from 'pg-boss';
import type { Logger } from '../modules/deps';
import type { JobHandlers } from './handlers';
import { ALL_QUEUES, QUEUES, type JobPayloads, type QueueName } from './queue';

/** Cron schedules (UTC). pg-boss guarantees one run per tick even with several worker instances. */
export const SCHEDULES: Partial<Record<QueueName, string>> = {
  [QUEUES.expireReservation]: '* * * * *',
  [QUEUES.slaMonitor]: '*/15 * * * *',
  [QUEUES.paystackReconcile]: '*/10 * * * *',
};

/** Subscribes every queue to its handler and installs the cron schedules. */
export async function startWorkers(boss: PgBoss, handlers: JobHandlers, logger: Logger): Promise<void> {
  for (const name of ALL_QUEUES) {
    const handler = handlers[name] as (payload: JobPayloads[typeof name]) => Promise<unknown>;
    await boss.work<JobPayloads[typeof name]>(name, { batchSize: 1, pollingIntervalSeconds: 2 }, async (jobs: Job<JobPayloads[typeof name]>[]) => {
      for (const job of jobs) {
        try {
          await handler(job.data);
        } catch (error: unknown) {
          logger.error({ err: error, queue: name, jobId: job.id }, 'job failed');
          throw error; // pg-boss records the failure and retries per the queue policy
        }
      }
    });
  }
  for (const [name, cron] of Object.entries(SCHEDULES)) {
    await boss.schedule(name, cron);
  }
}
