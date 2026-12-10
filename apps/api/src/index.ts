import { buildApp } from './app';
import { loadConfig } from './config';
import { closeDb, db } from './db';
import { createProviders } from './providers';

async function main(): Promise<void> {
  const config = loadConfig();
  const bootLog = { info: (obj: Record<string, unknown>, msg: string) => console.log(msg, obj) };
  const app = await buildApp({ config, db, providers: createProviders(config, bootLog) });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'shutting down');
    await app.close();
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
