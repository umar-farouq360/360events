import { buildApp } from './app';
import { loadConfig } from './config';
import { closeDb, db } from './db';
import { getDatabaseUrl } from './db/env';
import { createBoss } from './jobs/boss';
import { ensureQueues, PgBossQueue } from './jobs/queue';
import { createProviders } from './providers';

async function main(): Promise<void> {
  const config = loadConfig();
  const bootLog = { info: (obj: Record<string, unknown>, msg: string) => console.log(msg, obj) };
  // Send-only pg-boss: this process enqueues jobs; the worker process (src/worker.ts) runs them.
  const boss = await createBoss(getDatabaseUrl(), { supervise: false, schedule: false });
  await ensureQueues(boss);
  const app = await buildApp({ config, db, providers: createProviders(config, bootLog), queue: new PgBossQueue(boss) });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
    await boss.stop({ graceful: true });
    await closeDb();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ port: config.port, host: '0.0.0.0' });
}

main().catch((error: unknown) => {
  console.error('[360events/api] failed to start:', error);
  process.exit(1);
});
