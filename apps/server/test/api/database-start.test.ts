// Server start with databases (spec § 12.1, § 12.8): the start migrates and checks the seeded
// data directory, reports it in GET /api/health, and stops on a changed migration.
import path from 'node:path';
import { HealthResponse, SCHEMA_VERSION } from '@valmu/schema';
import { isErrorLine, startIsolatedInstance } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

describe('server start with databases', () => {
  it('opens the seeded databases and reports the schema version and the invariants in GET /api/health', async () => {
    const instance = await startIsolatedInstance();
    try {
      const body = HealthResponse.parse(await (await fetch(new URL('/api/health', instance.url))).json());
      expect(body.schemaVersion).toEqual(SCHEMA_VERSION);
      expect(body.invariants.ok).toBe(true);
      expect(body.invariants.checked).toBeGreaterThan(0);
      expect(instance.log.filter(isErrorLine)).toEqual([]);
    } finally {
      await instance.stop();
    }
  });

  it('C1: a migration whose file changed after it was applied stops the start with a clear message and exit code 2', async () => {
    let tampered = '';
    const start = startIsolatedInstance({
      beforeStart: (dataDir) => {
        // The runner compares the stored checksum with the migration's current checksum; a stored
        // value that differs is exactly what an edited migration file produces.
        const registry = new Database(path.join(dataDir, 'instance.db'), { readonly: true });
        const dir = registry.prepare('SELECT dir FROM workspace ORDER BY id LIMIT 1').pluck().get() as string;
        registry.close();
        tampered = path.join(dataDir, dir, 'data.db');
        const db = new Database(tampered);
        db.prepare("UPDATE schema_migration SET checksum = 'checksum-of-the-original-file' WHERE version = 1").run();
        db.close();
      },
    });
    await expect(start).rejects.toThrow(/server exited with code 2 before listening/);
    await expect(start).rejects.toThrow(/"msg":"refusing to start".*Migration workspace\/0001-initial\.ts changed after it was applied/);
    await expect(start).rejects.toThrow(/Restore the original file and put the change in a new migration/);
    expect(tampered).not.toBe('');
  });
});
