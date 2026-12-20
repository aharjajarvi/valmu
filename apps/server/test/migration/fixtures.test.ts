// Golden fixtures (spec § 12.2): upgrade from every earlier release, in one jump and release by
// release, with the full verification and a content comparison against the fixture's dump; schema
// equivalence between the oldest fixture migrated to head and a freshly created database.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS, type DatabaseKind, type MigrationSet } from '@valmu/schema/migrations';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import {
  compareContent,
  declaredChanges,
  type DatabaseDump,
  INSTANCE_DB_FILE,
  openDataDirectory,
  openDatabase,
  schemaSql,
  upgradeDatabase,
} from '../../src/db/index.ts';
import { dumpFile, extend, instanceProbe, now, probeTable, probeWrites } from './helpers/sets.ts';
import { copyToTemp, tempDir } from './helpers/temp.ts';

const FIXTURES = path.join(import.meta.dirname, 'fixtures');

interface FixtureDump {
  version: string;
  schemaVersion: Record<DatabaseKind, number>;
  databases: Record<string, DatabaseDump>;
}

function semver(v: string): number[] {
  return v.split('.').map(Number);
}

/** Every fixture folder, oldest release first. */
const fixtures = readdirSync(FIXTURES)
  .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
  .sort((a, b) => {
    const [x, y] = [semver(a.slice(1)), semver(b.slice(1))];
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  });

function readFixture(name: string): FixtureDump {
  return JSON.parse(readFileSync(path.join(FIXTURES, name, 'dump.json'), 'utf8')) as FixtureDump;
}

const kindOf = (rel: string): DatabaseKind => (rel === INSTANCE_DB_FILE ? 'instance' : 'workspace');

/**
 * Upgrades a copy of the fixture with the given sets, one jump or release by release, and checks
 * every database: not failed, at head, and its content equal to the fixture's except for what the
 * newer migrations declare.
 */
function upgradeFixture(name: string, sets: Record<DatabaseKind, MigrationSet>, stepwise: boolean): Record<string, DatabaseDump> {
  const fixture = readFixture(name);
  const dir = copyToTemp(path.join(FIXTURES, name));
  const head = { instance: sets.instance.at(-1)?.version ?? 0, workspace: sets.workspace.at(-1)?.version ?? 0 };
  const steps = stepwise ? Math.max(head.instance - fixture.schemaVersion.instance, head.workspace - fixture.schemaVersion.workspace) : 1;
  for (let step = 1; step <= steps; step++) {
    const targets = stepwise
      ? {
          instance: Math.min(head.instance, fixture.schemaVersion.instance + step),
          workspace: Math.min(head.workspace, fixture.schemaVersion.workspace + step),
        }
      : head;
    const state = openDataDirectory(dir, { now, migrations: sets, targets });
    const results = [state.instance, ...state.workspaces.map((w) => w.result)];
    const problems = results.flatMap((r) => (r?.status === 'failed' ? [`${r.file}: ${r.problems.join('; ')}`] : []));
    state.close();
    expect(problems, `${name} step ${step}`).toEqual([]);
    expect(state.workspaces.every((w) => w.result !== undefined)).toBe(true);
  }
  const out: Record<string, DatabaseDump> = {};
  for (const rel of Object.keys(fixture.databases)) {
    const kind = kindOf(rel);
    const file = path.join(dir, ...rel.split('/'));
    // A read-only open of the committed fixture: SQLite cannot write to it.
    const original = new Database(path.join(FIXTURES, name, ...rel.split('/')), { readonly: true, fileMustExist: true });
    const migrated = openDatabase(file, { readOnly: true });
    try {
      const newer = sets[kind].filter((m) => m.version > fixture.schemaVersion[kind]);
      expect(compareContent(original, migrated, declaredChanges(newer)).problems, `${name} ${rel}`).toEqual([]);
    } finally {
      original.close();
      migrated.close();
    }
    out[rel] = dumpFile(file);
    expect(out[rel]?.schemaVersion).toBe(head[kind]);
  }
  return out;
}

describe('golden fixtures (spec § 12.2)', () => {
  it('there is at least one golden fixture, and each one is unchanged: its databases still dump to its dump.json', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(1);
    for (const name of fixtures) {
      const fixture = readFixture(name);
      expect(fixture.version).toBe(name.slice(1));
      for (const [rel, dump] of Object.entries(fixture.databases)) {
        expect(dumpFile(path.join(copyToTemp(path.join(FIXTURES, name)), ...rel.split('/'))), `${name} ${rel}`).toEqual(dump);
      }
    }
  });

  it('upgrade from every release to the current schema, in one jump and release by release, with verification and content comparison', () => {
    for (const name of fixtures) {
      const sets = { instance: MIGRATIONS.instance, workspace: MIGRATIONS.workspace };
      const oneJump = upgradeFixture(name, sets, false);
      const stepwise = upgradeFixture(name, sets, true);
      expect(stepwise).toEqual(oneJump);
    }
  });

  it('the upgrade test exercises real upgrades: every fixture with test migrations on top, one jump equals release by release', () => {
    for (const name of fixtures) {
      const sets = { instance: extend('instance', instanceProbe), workspace: extend('workspace', probeTable, probeWrites) };
      const oneJump = upgradeFixture(name, sets, false);
      const stepwise = upgradeFixture(name, sets, true);
      expect(stepwise).toEqual(oneJump);
      const workspace = Object.entries(oneJump).find(([rel]) => rel !== INSTANCE_DB_FILE)?.[1];
      expect(workspace?.tables['probe']?.rows).toHaveLength(5);
      expect(workspace?.tables['workspace_settings']?.rows[0]?.[2]).toMatch(/ \(v3\)'$/);
    }
  });

  it('schema equivalence: the oldest fixture migrated to head has the same schema as a freshly created database', () => {
    const oldest = fixtures[0];
    if (!oldest) throw new Error('no fixture');
    const migrated = upgradeFixture(oldest, { instance: MIGRATIONS.instance, workspace: MIGRATIONS.workspace }, false);
    const dir = tempDir();
    for (const kind of ['instance', 'workspace'] as const) {
      const fresh = upgradeDatabase(path.join(dir, `${kind}.db`), { kind, now });
      const freshSchema = schemaSql(fresh.db);
      fresh.db.close();
      for (const [rel, dump] of Object.entries(migrated)) {
        if (kindOf(rel) === kind) expect(dump.schema, `${oldest} ${rel}`).toEqual(freshSchema);
      }
    }
    expect(existsSync(dir)).toBe(true);
  });
});
