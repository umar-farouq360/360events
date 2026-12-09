import { defineConfig } from 'drizzle-kit';
import { getDatabaseUrl } from './src/db/env';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema/index.ts',
  out: './drizzle',
  dbCredentials: { url: getDatabaseUrl() },
  strict: true,
  verbose: true,
});
