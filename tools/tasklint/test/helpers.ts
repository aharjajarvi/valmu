// Test helpers: copy the base fixture repository to a temporary directory and edit it there.

import { mkdtempSync, readdirSync, readFileSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BASE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'base');

const created: string[] = [];
process.on('exit', () => {
  for (const d of created) rmSync(d, { recursive: true, force: true });
});

/** Copies the base fixture to a temporary directory, removed when the test process exits.
 *  Text files are written with LF endings, whatever git checked out. */
export function copyBase(): string {
  const dest = mkdtempSync(join(tmpdir(), 'tasklint-'));
  created.push(dest);
  const walk = (from: string, to: string) => {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) {
      const src = join(from, name);
      const dst = join(to, name);
      if (statSync(src).isDirectory()) walk(src, dst);
      else writeFileSync(dst, readFileSync(src, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
    }
  };
  walk(BASE, dest);
  return dest;
}

export function read(root: string, rel: string): string {
  return readFileSync(join(root, rel), 'utf8');
}

export function write(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text, 'utf8');
}

/** Replaces `from` with `to` in a file; throws when `from` is not there, so a fixture never silently stays valid. */
export function edit(root: string, rel: string, from: string | RegExp, to: string): void {
  const text = read(root, rel);
  const found = typeof from === 'string' ? text.includes(from) : from.test(text);
  if (!found) throw new Error(`fixture edit: ${String(from)} not found in ${rel}`);
  write(root, rel, text.replace(from, to));
}
