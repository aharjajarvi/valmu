// Interrupted migration (spec § 12.2): the process is killed at every statement boundary of each
// migration, in the rehearsal and in the real apply, and right after the commit. After a restart
// the database must be exactly the old version or exactly the new one, and pass verification.
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import type { MigrationPhase } from '../../src/db/index.ts';
import { buildTestBundle, cleanEnv, REPO_ROOT, type TestBundle } from '@valmu/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DatabaseDump, MIGRATION_TABLE, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, now, SETS } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const CHILD = path.join(import.meta.dirname, 'helpers', 'upgrade-child.ts');

/**
 * The child, bundled once from the current sources (T-038), so that a child does not load the
 * sources under `tsx` (about 1 s each). The bundle runs the same code; the kill is the same hard kill.
 * On the development PC the `workspace-v3` test took 152 s with `tsx` and 51 s with the bundle (T-038 L5).
 */
let childBundle: TestBundle | undefined;

beforeAll(async () => {
  childBundle = await buildTestBundle(CHILD, 'upgrade-child');
}, 360_000);

afterAll(() => {
  childBundle?.dispose();
});

interface KillPoint {
  phase?: MigrationPhase;
  version?: number;
  index?: number;
  afterCommit?: MigrationPhase;
}

function runChild(file: string, set: string, kill: KillPoint): Promise<{ code: number | null; signal: string | null; out: string }> {
  return new Promise((resolve) => {
    if (!childBundle) throw new Error('the upgrade child is not bundled');
    const child = spawn(process.execPath, [childBundle.file, JSON.stringify({ file, set, kill })], {
      cwd: REPO_ROOT,
      env: cleanEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    child.stdout.on('data', (d: Buffer) => {
      out += d.toString();
    });
    child.stderr.on('data', (d: Buffer) => {
      out += d.toString();
    });
    // 'close', not 'exit': 'exit' can come before the last output of the pipes is read. On Linux it
    // did, and the KILLED line was lost (T-018 L27); on Windows the output was always read first.
    child.on('close', (code, signal) => resolve({ code, signal, out }));
  });
}

/**
 * True when the child ended by the hard kill of `upgrade-child.ts`: signal SIGKILL on Linux; on
 * Windows `process.kill(pid, 'SIGKILL')` is TerminateProcess with exit code 1 and no signal.
 */
function diedByKill(code: number | null, signal: string | null, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' ? code === 1 && signal === null : code === null && signal === 'SIGKILL';
}

/**
 * Runs `fn` on every item with at most `size` running at once; a new one starts as soon as one ends.
 * (Fixed batches waited for the slowest child of each batch, and no child ran while the parent
 * compared the dumps of a finished batch.)
 */
async function inPool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

/** Children at once: one per processor, at least 2 and at most 8. */
const POOL = Math.min(8, Math.max(2, availableParallelism()));

/**
 * The time limit of one test: 60 s plus 2 s per kill point, so it grows with every migration. Each
 * kill point is one child process (from the bundle since T-038; under `node --import tsx` it took
 * about 1 s to load the database code on the development PC). Measured on 2026-11-13 (T-018 L30): `workspace-v3` has 133 kill points and took
 * 41 s on the development PC with 8 children at once (56 s with the fixed batches before), and more
 * than 120 s on the GitHub Windows runner (4 processors) with the batches. D-097: 3 times that rule;
 * `workspace-v3` has 385 kill points (limit 2 490 s) and took up to 221.6 s on the Windows runner
 * (`ci` run 50992222523).
 */
function timeoutFor(set: string, phases: MigrationPhase[], fromVersion: number): number {
  return 3 * (60_000 + 2_000 * killPoints(set, phases, fromVersion).length);
}

/** The dump without `verified_at`, which a kill right after the commit leaves empty. */
function comparable(dump: DatabaseDump | undefined): unknown {
  if (!dump) return undefined;
  const table = dump.tables[MIGRATION_TABLE];
  if (!table) return dump;
  const i = table.columns.indexOf('verified_at');
  return { ...dump, tables: { ...dump.tables, [MIGRATION_TABLE]: { ...table, rows: table.rows.map((r) => r.map((v, j) => (j === i ? '?' : v))) } } };
}

function killPoints(set: string, phases: MigrationPhase[], fromVersion: number): KillPoint[] {
  const chosen = SETS[set];
  if (!chosen) throw new Error(set);
  const points: KillPoint[] = [];
  for (const phase of phases) {
    for (const m of chosen.set.filter((m) => m.version > fromVersion)) {
      for (let index = 0; index <= m.statements.length; index++) points.push({ phase, version: m.version, index });
    }
  }
  points.push({ afterCommit: phases.at(-1) ?? 'apply' });
  return points;
}

const same = (a: DatabaseDump, b: DatabaseDump): boolean => JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));

const EMPTY: DatabaseDump = { schemaVersion: 0, schema: [], tables: {} };

async function checkEveryBoundary(set: string, phases: MigrationPhase[], start: string | undefined, fromVersion: number) {
  const chosen = SETS[set];
  if (!chosen) throw new Error(set);
  // The expected end state: the same upgrade without interruption, with the same clock.
  const cleanDir = tempDir();
  const cleanFile = path.join(cleanDir, 'data.db');
  if (start) copyFileSync(start, cleanFile);
  const clean = upgradeDatabase(cleanFile, { kind: chosen.kind, migrations: chosen.set, now });
  clean.db.close();
  expect(['created', 'migrated']).toContain(clean.status);
  const newDump = dumpFile(cleanFile);
  const oldDump = start ? dumpFile(start) : EMPTY;

  const points = killPoints(set, phases, fromVersion);
  const outcomes = await inPool(points, POOL, async (kill) => {
    const dir = tempDir();
    const file = path.join(dir, 'data.db');
    if (start) copyFileSync(start, file);
    const child = await runChild(file, set, kill);
    const afterKill = existsSync(file) ? dumpFile(file) : EMPTY;
    // Restart: the same upgrade without fault injection.
    const restarted = upgradeDatabase(file, { kind: chosen.kind, migrations: chosen.set, now });
    const version = readStoredState(restarted.db).version;
    restarted.db.close();
    return {
      kill: JSON.stringify(kill),
      killed: child.out.includes('KILLED') && !child.out.includes('DONE') && diedByKill(child.code, child.signal),
      exitedNormally: child.code === 0,
      afterKill: same(afterKill, oldDump) ? 'old' : same(afterKill, newDump) ? 'new' : 'other',
      restartStatus: restarted.status,
      restartProblems: restarted.problems,
      invariantViolations: restarted.invariants.violations.length,
      version,
      final: JSON.stringify(dumpFile(file)) === JSON.stringify(newDump) ? 'new' : 'other',
      childOutput: `exit code ${child.code}, signal ${child.signal}\n${child.out.slice(0, 500)}`,
    };
  });

  const head = chosen.set.at(-1)?.version;
  expect(outcomes.length).toBe(points.length);
  for (const o of outcomes) {
    const label = `${set} kill at ${o.kill}`;
    expect(o.killed, `${label}: child did not die at the kill point:\n${o.childOutput}`).toBe(true);
    expect(o.exitedNormally, label).toBe(false);
    // Exactly the old version before the commit, exactly the new one after it.
    expect(o.afterKill, label).toBe(o.kill.includes('afterCommit') ? 'new' : 'old');
    expect(o.restartStatus, `${label}: ${o.restartProblems.join('; ')}`).not.toBe('failed');
    expect(o.invariantViolations, label).toBe(0);
    expect(o.version, label).toBe(head);
    expect(o.final, label).toBe('new');
  }
  return outcomes.length;
}

describe('interrupted migration (spec § 12.2)', () => {
  it('killed at every statement boundary of each workspace migration, in the rehearsal and the apply: after restart exactly the old or the new version, verified', async () => {
    const start = path.join(tempDir(), 'start.db');
    makeWorkspaceDb(start, SETS['workspace-v3']?.set ?? [], 1);
    const n = await checkEveryBoundary('workspace-v3', ['rehearsal', 'apply'], start, 1);
    // Each migration after version 1 has (statements + 1) boundaries, in 2 phases, plus after the commit.
    const boundaries = (SETS['workspace-v3']?.set ?? []).filter((m) => m.version > 1).reduce((sum, m) => sum + m.statements.length + 1, 0);
    expect(boundaries).toBeGreaterThanOrEqual(3 + 5);
    expect(n).toBe(boundaries * 2 + 1);
  }, timeoutFor('workspace-v3', ['rehearsal', 'apply'], 1));

  it('killed at every statement boundary while a new workspace database is created', async () => {
    const n = await checkEveryBoundary('workspace-real', ['create'], undefined, 0);
    expect(n).toBeGreaterThanOrEqual(3);
  }, timeoutFor('workspace-real', ['create'], 0));

  it('killed at every statement boundary while a new instance database is created', async () => {
    const n = await checkEveryBoundary('instance-real', ['create'], undefined, 0);
    expect(n).toBeGreaterThanOrEqual(6);
  }, timeoutFor('instance-real', ['create'], 0));
});
