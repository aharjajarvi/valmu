import { defineConfig } from 'vitest/config';

// Three suites: `unit` (pure functions, in-process), `api` (real server processes on an isolated
// instance) and `migration` (the migration runner and update safeguards on real SQLite files in
// temporary directories, spec § 12.2). `npm run test:<suite>` runs one; `npm run check` runs all.
export default defineConfig({
  test: {
    // Line numbers of failed tests in the JSON report that `npm run check` reads.
    includeTaskLocation: true,
    projects: [
      {
        test: {
          name: 'unit',
          include: ['apps/*/test/unit/**/*.test.ts', 'packages/*/test/**/*.test.ts', 'scripts/test/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'api',
          include: ['apps/*/test/api/**/*.test.ts'],
          environment: 'node',
          // T-038: the server is bundled once per run; every test server starts from the bundle.
          globalSetup: ['apps/server/test/api/global-setup.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'migration',
          include: ['apps/server/test/migration/**/*.test.ts'],
          environment: 'node',
          testTimeout: 120_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
