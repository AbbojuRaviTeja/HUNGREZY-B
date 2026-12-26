import 'dotenv/config';
import { defineConfig } from 'vitest/config';

// Same server as DATABASE_URL, different database: hungrezy_test.
const devUrl = new URL(
  process.env.DATABASE_URL ?? 'postgresql://hungrezy:hungrezy@localhost:5433/hungrezy?schema=public',
);
const testUrl = new URL(devUrl);
testUrl.pathname = '/hungrezy_test';
process.env.TEST_DATABASE_URL = testUrl.toString();

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    globalSetup: ['./test/global-setup.ts'],
    // One database, so files must not run in parallel.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testUrl.toString(),
      TEST_DATABASE_URL: testUrl.toString(),
      JWT_ACCESS_SECRET: 'e2e-secret-e2e-secret-e2e-secret-e2e',
      // Nothing listens here, so recommendations exercise the fallback path.
      ML_SERVICE_URL: 'http://127.0.0.1:9',
      ML_TIMEOUT_MS: '300',
    },
  },
});
