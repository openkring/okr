import { nxViteTsPaths } from '@nx/vite/plugins/nx-tsconfig-paths.plugin';
import { defineConfig, mergeConfig } from 'vite';
import sharedTestConfig from '../../vitest.shared';

const appConfig = defineConfig({
  root: __dirname,
  cacheDir: '../../node_modules/.vite/apps/file-sync',
  plugins: [nxViteTsPaths()],
  test: {
    environment: 'node',
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    setupFiles: ['./test-setup.ts'],
    coverage: {
      reportsDirectory: '../../coverage/apps/file-sync',
      provider: 'v8' as const,
    },
  },
});

// Shared first, app second: later configs win on scalars, so `environment: 'node'` overrides the
// shared jsdom default.
export default mergeConfig(sharedTestConfig, appConfig);
