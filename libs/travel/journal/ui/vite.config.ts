import { nxViteTsPaths } from '@nx/vite/plugins/nx-tsconfig-paths.plugin';
import { defineConfig, mergeConfig } from 'vite';
import sharedTestConfig from '../../../../vitest.shared';

const libraryConfig = defineConfig({
  root: __dirname,
  cacheDir: '../../../../node_modules/.vite/libs/travel/journal/ui',
  plugins: [nxViteTsPaths()],
  test: {
    setupFiles: ['./test-setup.ts'],
    server: {
      deps: {
        inline: [/@ionic\//],
      },
    },
    coverage: {
      reportsDirectory: '../../../../coverage/libs/travel/journal/ui',
      provider: 'v8' as const,
    },
  },
});

export default mergeConfig(libraryConfig, sharedTestConfig);
