import { PgBoss } from 'pg-boss';

export interface BossOptions {
  /** Run pg-boss maintenance (expiry, archival). Only the worker process should. */
  supervise: boolean;
  /** Run the cron scheduler. Only the worker process should. */
  schedule: boolean;
}

/** pg-boss keeps its tables in its own `pgboss` schema inside the application database. */
export async function createBoss(connectionString: string, options: BossOptions): Promise<PgBoss> {
  const boss = new PgBoss({ connectionString, supervise: options.supervise, schedule: options.schedule });
  boss.on('error', (error: unknown) => {
    console.error('[pg-boss]', error);
  });
  await boss.start();
  return boss;
}
