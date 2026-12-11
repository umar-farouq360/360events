import { loadConfig } from './config';
import { closeDb, db } from './db';
import { getDatabaseUrl } from './db/env';
import { createBoss } from './jobs/boss';
import { createJobHandlers } from './jobs/handlers';
import { ensureQueues, PgBossQueue } from './jobs/queue';
import { startWorkers } from './jobs/runtime';
import { Notifier } from './modules/notifications/notifier';
import { createProviders } from './providers';
import { createServices } from './services';

/** Background worker process: runs pg-boss jobs and cron schedules. Deploy as its own service next to the API. */
async function main(): Promise<void> {
  const config = loadConfig();
  const logger = {
    info: (obj: Record<string, unknown>, msg: string) => console.log(JSON.stringify({ level: 'info', msg, ...obj })),
    warn: (obj: Record<string, unknown>, msg: string) => console.warn(JSON.stringify({ level: 'warn', msg, ...obj })),
    error: (obj: Record<string, unknown>, msg: string) => console.error(JSON.stringify({ level: 'error', msg, ...obj, err: String((obj['err'] as Error | undefined)?.stack ?? obj['err'] ?? '') })),
  };
  const boss = await createBoss(getDatabaseUrl(), { supervise: true, schedule: true });
  await ensureQueues(boss);
  const queue = new PgBossQueue(boss);
  const deps = { db, config, providers: createProviders(config, logger), queue, notifier: new Notifier(queue), now: Date.now, logger };
  await startWorkers(boss, createJobHandlers(createServices(deps), deps), logger);
  logger.info({}, 'worker started');

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'worker shutting down');
    await boss.stop({ graceful: true });
    await closeDb();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  console.error('[360events/worker] failed to start:', error);
  process.exit(1);
});
