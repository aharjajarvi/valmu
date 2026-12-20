// Seed generator (spec § 12.2): deterministic, with the awkward cases the current schema can hold.
import { dumpDataDirectory, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { NOW } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

describe('seed generator (spec § 12.2)', () => {
  it('the same seed and clock give the same databases; another seed gives other IDs', () => {
    const dumps = [1, 1, 2].map((seed) => {
      const dir = tempDir();
      seedDataDirectory(dir, { seed, clock: NOW });
      return dumpDataDirectory(dir).databases;
    });
    expect(dumps[1]).toEqual(dumps[0]);
    expect(JSON.stringify(dumps[2])).not.toEqual(JSON.stringify(dumps[0]));
  });

  it('fills every table of the current schema, with åäö, emoji, quotes and every membership role it uses', () => {
    const dir = tempDir();
    const seed = seedDataDirectory(dir, { seed: 1, clock: NOW, workspaces: 5 });
    expect(seed.workspaces).toHaveLength(5);
    const dump = dumpDataDirectory(dir);
    const instance = dump.databases.find((d) => d.path === 'instance.db');
    for (const [table, content] of Object.entries(instance?.tables ?? {})) expect(content.rows.length, table).toBeGreaterThan(0);
    const workspaces = dump.databases.filter((d) => d.path.endsWith('/data.db'));
    expect(workspaces).toHaveLength(5);
    for (const w of workspaces) {
      for (const [table, content] of Object.entries(w.tables ?? {})) expect(content.rows.length, table).toBeGreaterThan(0);
    }
    const text = JSON.stringify(dump.databases);
    for (const awkward of ['Åsa Öhman', '🙂', '🏠', "Ö''ljy"]) expect(text).toContain(awkward);
    expect(new Set(instance?.tables?.['membership']?.rows.map((r) => r[2]))).toEqual(new Set(["'owner'", "'viewer'"]));
  });
});
