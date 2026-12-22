import { defineConfig } from 'vitest/config';

// Three suites: `unit` (pure functions, in-process), `api` (real server processes on an isolated
// instance) and `migration` (the migration runner and update safeguards on real SQLite files in
// temporary directories, spec § 12.2). `npm run test:<suite>` runs one; `npm run check` runs all.
//
// Time limits (D-097, the owner on 2026-12-22: longer timeouts now, performance tuning later): each
// is at least 3 times its earlier value and at least 4 times the longest test of the suite in the
// `ci` runs 50675558164 to 51046740746 on the Windows and Ubuntu runners. Vitest 5.1.0's own
// defaults are 5 000 ms per test and 10 000 ms per hook (node_modules/vitest/dist/chunks/index.Di8au7q4.js,
// `resolved.testTimeout ??=`). A projects entry does not inherit them from the root, so each sets its own.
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
          // Was the default 5 000; the longest test without its own limit took 2.3 s on Windows.
          testTimeout: 15_000,
          // Was the default 10 000.
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'api',
          include: ['apps/*/test/api/**/*.test.ts'],
          environment: 'node',
          // T-038: the server is bundled once per run; every test server starts from the bundle.
          globalSetup: ['apps/server/test/api/global-setup.ts'],
          // Was 30 000; "reordered 1 000 times" in tasks.test.ts reached it on Windows (run 51046740746).
          testTimeout: 180_000,
          // Was 30 000.
          hookTimeout: 90_000,
        },
      },
      {
        test: {
          name: 'migration',
          include: ['apps/server/test/migration/**/*.test.ts'],
          environment: 'node',
          // Was 120 000; the size test of the search index took up to 50.7 s on Windows.
          testTimeout: 360_000,
          // Was 30 000.
          hookTimeout: 90_000,
        },
      },
    ],
  },
});
