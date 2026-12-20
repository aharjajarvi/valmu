// The end-to-end secret scan of the backup passphrase (task T-029, used again by T-039; D-050: never in a
// URL, browser storage, the client's memory after the dialog closes, or a log).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { IsolatedInstance } from '@valmu/testkit';
import { expect } from './fixtures.ts';

/** Every file under `dir`, recursively (none when it does not exist). */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(full));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

/**
 * No file under `dirs` holds any of `needles` (the passphrase, the key in its encodings): the data
 * directory with its logs, the stored step of a restore run, the key metadata and the backups (T-039 O5).
 * Returns the number of files read.
 */
export function expectNoSecretInFiles(dirs: readonly string[], needles: readonly (string | Buffer)[]): number {
  const bytes = needles.map((n) => (typeof n === 'string' ? Buffer.from(n) : n));
  const files = dirs.flatMap(filesUnder);
  for (const f of files) {
    const content = readFileSync(f);
    for (const needle of bytes) expect(content.includes(needle), `${f} holds a secret`).toBe(false);
  }
  return files.length;
}

/** True when a heap snapshot of the page, taken after a garbage collection, holds `text`. */
export async function heapHolds(page: Page, text: string): Promise<boolean> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  let snapshot = '';
  cdp.on('HeapProfiler.addHeapSnapshotChunk', (e) => {
    snapshot += e.chunk;
  });
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  await cdp.detach();
  if (snapshot.length < 100_000) throw new Error('the heap snapshot is empty');
  return snapshot.includes(text);
}

/**
 * The secret is nowhere once its dialog closed: not in the URL or the page, not in the browser's
 * storage, not in the JavaScript heap after a garbage collection, not in a console line of the page
 * and not in a line of the server.
 */
export async function expectSecretGone(page: Page, instances: readonly IsolatedInstance[], consoleLines: readonly string[], secret: string): Promise<void> {
  expect(page.url().includes(secret)).toBe(false);
  expect((await page.content()).includes(secret)).toBe(false);
  const stored = await page.evaluate(async () => {
    const dbs = (await indexedDB.databases?.()) ?? [];
    return JSON.stringify({ ...window.localStorage, ...window.sessionStorage, dbs: dbs.map((d) => d.name) });
  });
  expect(stored.includes(secret)).toBe(false);
  expect(await heapHolds(page, secret)).toBe(false);
  expect(consoleLines.filter((l) => l.includes(secret))).toEqual([]);
  for (const i of instances) expect(i.log.filter((l) => l.text.includes(secret))).toEqual([]);
}
