// T-038: a test server's data directory is a copy of a seeded template. The copy must be the same,
// file by file and row by row, as a new seed with the same options, or a test would start on
// other data than it did before.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dumpDataDirectory } from '../src/dump.ts';
import { DEFAULT_TEST_CLOCK, seedFromTemplate } from '../src/instance.ts';
import { seedDataDirectory } from '../src/seed.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'valmu-test-'));
  dirs.push(d);
  return d;
}
/**
 * Every file and database of a data directory. An update log (`update.log`) names the databases by
 * their absolute paths, so its text is compared with the directory replaced by `<dataDir>`: the
 * copy's log must name the copy's own files.
 */
const content = (dir: string) => {
  const { files, databases } = dumpDataDirectory(dir);
  const escaped = JSON.stringify(dir).slice(1, -1);
  return {
    files: files.map((f) => {
      if (!f.path.endsWith('update.log')) return f;
      const text = readFileSync(path.join(dir, f.path), 'utf8');
      expect(text, f.path).toContain(escaped);
      return { path: f.path, text: text.split(escaped).join('<dataDir>') };
    }),
    databases,
  };
};

describe('seedFromTemplate (T-038)', () => {
  it.each([
    { seed: 1, clock: DEFAULT_TEST_CLOCK },
    { seed: 2, clock: DEFAULT_TEST_CLOCK, workspaces: 5 },
    { seed: 1, clock: '2026-03-31T21:30:00.000Z', workspaces: 1 },
  ])('a copy of the template is the same as a new seed: %o', (options) => {
    const fresh = temp();
    seedDataDirectory(fresh, options);
    const expected = content(fresh);
    expect(expected.databases.length).toBeGreaterThanOrEqual(2);
    expect(expected.databases.filter((d) => d.error)).toEqual([]);
    // The first copy makes the template; the second copies the existing one.
    for (let i = 0; i < 2; i++) {
      const copy = temp();
      seedFromTemplate(copy, options);
      expect(content(copy)).toEqual(expected);
    }
  }, 180_000);

  it('keeps templates of other options apart', () => {
    const a = temp();
    const b = temp();
    seedFromTemplate(a, { seed: 1, clock: DEFAULT_TEST_CLOCK });
    seedFromTemplate(b, { seed: 3, clock: DEFAULT_TEST_CLOCK });
    expect(content(a)).not.toEqual(content(b));
  }, 180_000);
});
