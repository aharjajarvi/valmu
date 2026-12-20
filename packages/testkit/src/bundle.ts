// Test bundles (T-038): a Node.js entry file and everything it imports built once into one plain
// JavaScript file, so that a test that starts many child processes does not load the TypeScript
// sources through `tsx` in each one (about 1.3 s per start on the development PC, 2026-11-14).
// The bundle is built from the current sources at the start of every test run; it is never kept
// between runs. `better-sqlite3` stays outside the bundle (a native module), so the bundle is
// written inside the repository, where Node.js finds it in node_modules/.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, SERVER_BUNDLE_ENV, SERVER_ENTRY } from './instance.ts';

export { SERVER_BUNDLE_ENV };

/** Where test bundles are written: inside node_modules/, which is never committed. */
export const TEST_BUNDLE_ROOT = path.join(REPO_ROOT, 'node_modules', '.cache', 'valmu-test-bundles');

export interface TestBundle {
  /** The bundle file: run it with `node <file>`. */
  file: string;
  /** Removes the bundle's folder. */
  dispose(): void;
}

/**
 * Bundles `entry` (a TypeScript file) into `<TEST_BUNDLE_ROOT>/<name>-<random>/<name>.mjs` with the
 * build settings of the package's server bundle (scripts/package.ts `bundleNode`), except that the
 * build kind stays `development`: the test-only routes and safeguards of a development build stay.
 */
export async function buildTestBundle(entry: string, name: string): Promise<TestBundle> {
  mkdirSync(TEST_BUNDLE_ROOT, { recursive: true });
  const outDir = mkdtempSync(path.join(TEST_BUNDLE_ROOT, `${name}-`));
  const fileName = `${name}.mjs`;
  // Imported here, not at the top: the end-to-end and API workers load this module and never build.
  const { build } = await import('vite');
  try {
    await build({
      configFile: false,
      root: REPO_ROOT,
      logLevel: 'warn',
      publicDir: false,
      ssr: { noExternal: true, external: ['better-sqlite3'], target: 'node' },
      build: {
        ssr: entry,
        outDir,
        emptyOutDir: false,
        target: 'node22',
        minify: false,
        sourcemap: false,
        copyPublicDir: false,
        rollupOptions: {
          external: ['better-sqlite3', /^node:/],
          onwarn(warning, warn) {
            // zod 4 has `@__PURE__` comments that Rollup cannot place; harmless.
            if (warning.code === 'INVALID_ANNOTATION') return;
            warn(warning);
          },
          output: { format: 'es', entryFileNames: fileName, inlineDynamicImports: true },
        },
      },
    });
  } catch (err) {
    rmSync(outDir, { recursive: true, force: true });
    throw err;
  }
  return {
    file: path.join(outDir, fileName),
    dispose: () => rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }),
  };
}

/** Bundles the server (`apps/server/src/main.ts`), build kind `development`. */
export function buildServerBundle(): Promise<TestBundle> {
  return buildTestBundle(SERVER_ENTRY, 'server');
}
