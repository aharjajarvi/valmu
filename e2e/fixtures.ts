// End-to-end fixtures (spec § 12.8).
// - `instance`: an isolated server per test, serving the built client.
// - `page`: opens on the instance; records the browser console; blocks every request that
//   leaves 127.0.0.1, so no test can reach the network.
// On failure each test leaves in its folder under test-results/e2e/: a screenshot and a trace
// (Playwright), browser-console.log, server.log and database-dump.json (these fixtures).
// A browser console error, an uncaught page error, a blocked network request or a server error
// log line fails the test even when its assertions pass.
// Options (T-033), set with `test.use({ ... })`: `instanceOptions` for the isolated instance (for
// example `{ workspaces: 5 }` or `{ empty: true }`); `expectedServerErrors` and
// `expectedConsoleErrors`, the pattern of server error lines and of browser console errors that
// a test causes on purpose (a damaged workspace file, a refused request).
import { writeFileSync } from 'node:fs';
import { test as base, expect, type TestInfo } from '@playwright/test';
import { dumpDataDirectory, type InstanceOptions, isErrorLine, startIsolatedInstance, WEB_DIST, type IsolatedInstance } from '@valmu/testkit';

interface Fixtures {
  instance: IsolatedInstance;
}

interface Options {
  instanceOptions: Omit<InstanceOptions, 'webDir'>;
  /** One pattern (use `|` for several); a list would be read by Playwright as a fixture tuple. */
  expectedServerErrors: RegExp | null;
  expectedConsoleErrors: RegExp | null;
}

function failed(testInfo: TestInfo): boolean {
  return testInfo.status !== testInfo.expectedStatus || testInfo.status === 'failed';
}

/** Writes an artefact into the test's output folder, where the check report finds it by listing the folder. */
function writeArtefact(testInfo: TestInfo, name: string, content: string): void {
  writeFileSync(testInfo.outputPath(name), content);
}

export const test = base.extend<Fixtures & Options>({
  instanceOptions: [{}, { option: true }],
  expectedServerErrors: [null, { option: true }],
  expectedConsoleErrors: [null, { option: true }],

  instance: async ({ instanceOptions, expectedServerErrors }, use, testInfo) => {
    // Test routes (`T-008`): a stand-in for user content until the database exists.
    const instance = await startIsolatedInstance({
      ...instanceOptions,
      webDir: WEB_DIST,
      env: { VALMU_TEST_ROUTES: '1', ...instanceOptions.env },
    });
    let serverErrors: string[] = [];
    try {
      await use(instance);
    } finally {
      serverErrors = instance.log
        .filter(isErrorLine)
        .map((l) => l.text)
        .filter((text) => !expectedServerErrors?.test(text));
      if (failed(testInfo) || serverErrors.length > 0) {
        writeArtefact(testInfo, 'server.log', `${instance.log.map((l) => `[${l.stream}] ${l.text}`).join('\n')}\n`);
        writeArtefact(
          testInfo,
          'database-dump.json',
          `${JSON.stringify(dumpDataDirectory(instance.dataDir), null, 2)}\n`,
        );
      }
      await instance.stop();
    }
    if (serverErrors.length > 0) {
      throw new Error(`server logged ${serverErrors.length} error line(s):\n${serverErrors.join('\n')}`);
    }
  },

  page: async ({ page, instance, expectedConsoleErrors }, use, testInfo) => {
    const consoleLines: string[] = [];
    const problems: string[] = [];
    page.on('console', (msg) => {
      const line = `[${msg.type()}] ${msg.text()}`;
      consoleLines.push(line);
      if (msg.type() === 'error' && !expectedConsoleErrors?.test(msg.text())) {
        problems.push(`browser console error: ${msg.text()}`);
      }
    });
    page.on('pageerror', (err) => {
      consoleLines.push(`[pageerror] ${err.stack ?? err.message}`);
      problems.push(`uncaught page error: ${err.message}`);
    });
    const own = new URL(instance.url).host;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.host === own || url.protocol === 'data:' || url.protocol === 'blob:') return route.continue();
      problems.push(`blocked network request: ${url.href}`);
      return route.abort('blockedbyclient');
    });

    await use(page);

    if (failed(testInfo) || problems.length > 0) {
      if (problems.length > 0 && !failed(testInfo)) {
        // Playwright's own screenshot is taken only for a failed test body; take one here.
        await page.screenshot({ path: testInfo.outputPath('test-failed-console.png') }).catch(() => undefined);
      }
      writeArtefact(testInfo, 'browser-console.log', `${consoleLines.join('\n')}\n`);
    }
    if (problems.length > 0) throw new Error(problems.join('\n'));
  },

  baseURL: async ({ instance }, use) => {
    await use(instance.url);
  },
});

export { expect };
