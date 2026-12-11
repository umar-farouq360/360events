import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/worker.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  sourcemap: true,
  clean: true,
  // @360events/shared ships TypeScript source (no build step), so it must be
  // compiled into the API bundle rather than left as a bare import at runtime.
  noExternal: ['@360events/shared'],
});
