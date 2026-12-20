// The one write path (task T-006 C2, C3, C5; spec Â§ 12.5 "API / integration": optimistic locking
// conflict, soft delete and undo, audit log written for every change). It drives the server's own
// modules against real SQLite files of a seeded data directory in a temporary folder, with an
// injected clock. There is no HTTP route for containers yet; feature tasks add routes on top.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seedDataDirectory, type SeedResult } from '@valmu/testkit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  auditHistory,
  type ChangeEvent,
  checkInvariants,
  containerEntity,
  createEntity,
  type DataDirectoryState,
  type Db,
  deleteEntity,
  dumpDatabase,
  getEntity,
  MERGE_WINDOW_MS,
  openDataDirectory,
  restoreEntity,
  updateEntity,
  type WriteContext,
  WriteError,
  writeBatch,
} from '../../src/index.ts';

const START = Date.parse('2026-01-15T09:00:00.000Z');
const MINUTE = 60_000;

let dir: string;
let state: DataDirectoryState;
let seed: SeedResult;
let db: Db;
let time: number;
let events: ChangeEvent[][];
const clock = { now: () => new Date(time) };

function ctx(user = 0, extra: Partial<WriteContext> = {}): WriteContext {
  const u = seed.users[user];
  if (!u) throw new Error('no user');
  return { db, clock, userId: u.id, onCommitted: (e) => events.push([...e]), ...extra };
}

function auditCount(): number {
  return db.prepare('SELECT count(*) FROM audit_log').pluck().get() as number;
}

function refused(fn: () => unknown): WriteError {
  try {
    fn();
  } catch (err) {
    if (err instanceof WriteError) return err;
    throw err;
  }
  throw new Error('the write was not refused');
}

function invariantViolations(): string[] {
  const w = state.workspaces[0];
  return checkInvariants({ kind: 'workspace', db, instanceDb: state.instance.db, workspaceId: w?.id ?? '' }).violations.map(
    (v) => `${v.invariant}: ${v.problem}`,
  );
}

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
  seed = seedDataDirectory(dir, { seed: 1, clock: new Date(START).toISOString() });
  time = START + MINUTE;
  state = openDataDirectory(dir, { now: clock.now });
  const r = state.workspaces[0]?.result;
  if (!r || r.readOnly) throw new Error('workspace not writable');
  db = r.db;
  events = [];
});

afterEach(() => {
  expect(invariantViolations()).toEqual([]);
  state.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('optimistic locking (T-006 C2)', () => {
  it('an update based on an outdated version is rejected and changes nothing', () => {
    const created = createEntity(ctx(), containerEntity, { kind: 'project' });
    const id = created.row.id;
    // Tab A saves first, based on version 1.
    const a = updateEntity(ctx(), containerEntity, id, { kind: 'area' }, { expectedVersion: 1, merge: false });
    expect(a.row.version).toBe(2);
    events = [];
    const before = dumpDatabase(db);
    // Tab B saves later, also based on version 1.
    const err = refused(() => updateEntity(ctx(), containerEntity, id, { kind: 'project' }, { expectedVersion: 1, merge: false }));
    expect(err.code).toBe('version-conflict');
    expect(err.message).toContain('is at version 2, the write was based on version 1');
    expect(err.current).toMatchObject({ id, kind: 'area', version: 2 });
    expect(dumpDatabase(db)).toEqual(before);
    expect(events).toEqual([]);
  });

  it('a delete or restore based on an outdated version is rejected and changes nothing', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'project' });
    updateEntity(ctx(), containerEntity, row.id, { kind: 'area' }, { expectedVersion: 1, merge: false });
    const before = dumpDatabase(db);
    expect(refused(() => deleteEntity(ctx(), containerEntity, row.id, { expectedVersion: 1 })).code).toBe('version-conflict');
    deleteEntity(ctx(), containerEntity, row.id, { expectedVersion: 2 });
    const deleted = dumpDatabase(db);
    expect(refused(() => restoreEntity(ctx(), containerEntity, row.id, { expectedVersion: 2 })).code).toBe('version-conflict');
    expect(dumpDatabase(db)).toEqual(deleted);
    expect(deleted).not.toEqual(before);
  });

  it('every write increments the version, also writes that merge into one history version', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'project' });
    const versions = [row.version];
    let v = row.version;
    for (const kind of ['area', 'project', 'area'] as const) {
      time += MINUTE;
      v = updateEntity(ctx(), containerEntity, row.id, { kind }, { expectedVersion: v, merge: true }).row.version;
      versions.push(v);
    }
    expect(versions).toEqual([1, 2, 3, 4]);
    expect(auditHistory(db, 'container', row.id).map((a) => a.versionNo)).toEqual([1, 2]);
  });
});

describe('audit log (T-006 C3)', () => {
  it('create, update, delete and restore each write exactly one audit-log row with the old and new values', () => {
    const user = seed.users[0]?.id;
    let n = auditCount();
    const created = createEntity(ctx(), containerEntity, { kind: 'project' });
    const id = created.row.id;
    expect(created.row).toMatchObject({ version: 1, deletedAt: null, createdBy: user, updatedBy: user, createdAt: '2026-01-15T09:01:00.000Z' });
    expect(auditCount()).toBe(++n);

    time += MINUTE;
    updateEntity(ctx(), containerEntity, id, { kind: 'area' }, { expectedVersion: 1, merge: false });
    expect(auditCount()).toBe(++n);

    time += MINUTE;
    const deleted = deleteEntity(ctx(), containerEntity, id, { expectedVersion: 2 });
    expect(auditCount()).toBe(++n);
    expect(deleted.row.deletedAt).toBe('2026-01-15T09:03:00.000Z');

    time += MINUTE;
    const restored = restoreEntity(ctx(), containerEntity, id, { expectedVersion: 3 });
    expect(auditCount()).toBe(++n);
    expect(restored.row).toMatchObject({ deletedAt: null, version: 4, kind: 'area', updatedAt: '2026-01-15T09:04:00.000Z' });

    const history = auditHistory(db, 'container', id);
    expect(history.map((a) => [a.versionNo, a.action, a.changes, a.at, a.userId, a.containerId, a.summaryCode])).toEqual([
      // T-010 added columns to `container`: a create records every one of them; `kind` is the one set here.
      [1, 'create', expect.objectContaining({ kind: { old: null, new: 'project' } }), '2026-01-15T09:01:00.000Z', user, id, 'create'],
      [2, 'update', { kind: { old: 'project', new: 'area' } }, '2026-01-15T09:02:00.000Z', user, id, 'update:kind'],
      [3, 'delete', { deleted_at: { old: null, new: '2026-01-15T09:03:00.000Z' } }, '2026-01-15T09:03:00.000Z', user, id, 'delete'],
      [4, 'restore', { deleted_at: { old: '2026-01-15T09:03:00.000Z', new: null } }, '2026-01-15T09:04:00.000Z', user, id, 'restore'],
    ]);
    // One change event per committed write, after the commit.
    expect(events.map((e) => e.map((x) => [x.action, x.version, x.versionNo]))).toEqual([
      [['create', 1, 1]],
      [['update', 2, 2]],
      [['delete', 3, 3]],
      [['restore', 4, 4]],
    ]);
  });

  it('edits by one user within 10 minutes merge into one version; moving the clock past 10 minutes starts a second one (trap T2)', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'project' });
    let v = row.version;
    const edit = (kind: 'project' | 'area', user = 0, merge = true) => {
      const r = updateEntity(ctx(user), containerEntity, row.id, { kind }, { expectedVersion: v, merge });
      v = r.row.version;
      return r;
    };
    time += MINUTE;
    const first = edit('area');
    time += 5 * MINUTE;
    const second = edit('project');
    time += MERGE_WINDOW_MS - 1; // 9:59.999 after the last edit: still the same version
    const third = edit('area');
    expect([first.versionNo, second.versionNo, third.versionNo]).toEqual([2, 2, 2]);
    expect([first.merged, second.merged, third.merged]).toEqual([false, true, true]);
    let history = auditHistory(db, 'container', row.id);
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      versionNo: 2,
      changes: { kind: { old: 'project', new: 'area' } },
      startedAt: '2026-01-15T09:02:00.000Z',
      at: new Date(START + 7 * MINUTE + MERGE_WINDOW_MS - 1).toISOString(),
      writes: 3,
    });

    // T2: the clock moves 10 minutes past the last edit, so the next edit is a new version.
    time += MERGE_WINDOW_MS;
    const fourth = edit('project');
    expect([fourth.versionNo, fourth.merged]).toEqual([3, false]);
    history = auditHistory(db, 'container', row.id);
    expect(history.map((a) => [a.versionNo, a.changes])).toEqual([
      [1, expect.objectContaining({ kind: { old: null, new: 'project' } })],
      [2, { kind: { old: 'project', new: 'area' } }],
      [3, { kind: { old: 'area', new: 'project' } }],
    ]);
  });

  it('another user, a grid or bulk action, or a delete in between start a new version', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'project' });
    let v = row.version;
    const edit = (kind: 'project' | 'area', user: number, merge: boolean) => {
      time += MINUTE;
      const r = updateEntity(ctx(user), containerEntity, row.id, { kind }, { expectedVersion: v, merge });
      v = r.row.version;
      return r.versionNo;
    };
    const seen = [edit('area', 0, true), edit('project', 1, true), edit('area', 0, true), edit('project', 0, false)];
    time += MINUTE;
    v = deleteEntity(ctx(), containerEntity, row.id, { expectedVersion: v }).row.version;
    v = restoreEntity(ctx(), containerEntity, row.id, { expectedVersion: v }).row.version;
    seen.push(edit('area', 0, true));
    // The edit after create never merges into the create.
    expect(seen).toEqual([2, 3, 4, 5, 8]);
    expect(auditHistory(db, 'container', row.id).map((a) => a.action)).toEqual([
      'create',
      'update',
      'update',
      'update',
      'update',
      'delete',
      'restore',
      'update',
    ]);
  });

  it('an update that changes no value writes nothing: no version, no audit row, no event', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'project' });
    events = [];
    const before = dumpDatabase(db);
    const r = updateEntity(ctx(), containerEntity, row.id, { kind: 'project' }, { expectedVersion: 1, merge: false });
    expect([r.changed, r.row.version, r.versionNo]).toEqual([false, 1, 1]);
    expect(dumpDatabase(db)).toEqual(before);
    expect(events).toEqual([]);
  });

  it('the row and its audit-log row commit together: a failing audit insert rolls the row write back', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'project' });
    events = [];
    const before = dumpDatabase(db);
    // A temporary trigger (not stored in the file) makes the audit-log insert fail after the row write ran.
    db.exec("CREATE TEMP TRIGGER fail_audit BEFORE INSERT ON main.audit_log BEGIN SELECT RAISE(ABORT, 'injected audit failure'); END");
    try {
      expect(() => createEntity(ctx(), containerEntity, { kind: 'area' })).toThrow('injected audit failure');
      expect(() => updateEntity(ctx(), containerEntity, row.id, { kind: 'area' }, { expectedVersion: 1, merge: false })).toThrow(
        'injected audit failure',
      );
      expect(() => deleteEntity(ctx(), containerEntity, row.id, { expectedVersion: 1 })).toThrow('injected audit failure');
    } finally {
      db.exec('DROP TRIGGER temp.fail_audit');
    }
    expect(dumpDatabase(db)).toEqual(before);
    expect(events).toEqual([]);
  });

  it('a failed write leaves neither the row nor the audit row, and publishes no event', () => {
    const before = dumpDatabase(db);
    // The CHECK constraint on kind fails inside the transaction.
    expect(() => createEntity(ctx(), containerEntity, { kind: 'folder' as 'project' })).toThrow(/CHECK constraint failed/);
    // A batch that fails after two writes rolls both back.
    expect(() =>
      writeBatch(ctx(), () => {
        createEntity(ctx(), containerEntity, { kind: 'project' });
        createEntity(ctx(), containerEntity, { kind: 'area' });
        throw new Error('fault after two writes');
      }),
    ).toThrow('fault after two writes');
    expect(dumpDatabase(db)).toEqual(before);
    expect(events).toEqual([]);
  });

  it('change events are published once per commit, after it: a batch publishes all its writes together', () => {
    const seenInTransaction: boolean[] = [];
    const c = ctx(0, {
      onCommitted: (e) => {
        seenInTransaction.push(db.inTransaction);
        events.push([...e]);
      },
    });
    writeBatch(c, () => {
      const p = createEntity(c, containerEntity, { kind: 'project' });
      deleteEntity(c, containerEntity, p.row.id, { expectedVersion: 1 });
      expect(events).toEqual([]);
    });
    expect(seenInTransaction).toEqual([false]);
    expect(events.map((e) => e.map((x) => x.action))).toEqual([['create', 'delete']]);
    // A write inside a transaction the write path does not own is refused: its event could precede the commit.
    expect(() => db.transaction(() => createEntity(c, containerEntity, { kind: 'area' }))()).toThrow(/writeBatch/);
  });

  it('refuses common columns, unknown columns, a missing user and a malformed client ID', () => {
    const before = dumpDatabase(db);
    const bad = [
      () => createEntity(ctx(), containerEntity, { kind: 'project', version: 7 } as never),
      () => createEntity(ctx(), containerEntity, { kind: 'project', colour: 'red' } as never),
      () => createEntity({ ...ctx(), userId: '' }, containerEntity, { kind: 'project' }),
      () => createEntity(ctx(), containerEntity, { kind: 'project' }, { id: 'abc' }),
    ];
    for (const f of bad) expect(refused(f).code).toBe('invalid-input');
    expect(dumpDatabase(db)).toEqual(before);
    // A client-generated ULID is accepted as the ID (spec Â§ 3.3 offline queue).
    const id = '01KF0E44M0C1ENTGENERATED00';
    expect(createEntity(ctx(), containerEntity, { kind: 'project' }, { id }).row.id).toBe(id);
  });
});

describe('soft delete and undo (spec Â§ 12.5, UC28)', () => {
  it('delete keeps the row and its history; an edit in the trash is refused; restore brings it back unchanged', () => {
    const { row } = createEntity(ctx(), containerEntity, { kind: 'area' });
    time += MINUTE;
    const deleted = deleteEntity(ctx(), containerEntity, row.id, { expectedVersion: 1 });
    expect(getEntity(db, containerEntity, row.id)).toMatchObject({ kind: 'area', deletedAt: deleted.row.deletedAt });
    expect(refused(() => updateEntity(ctx(), containerEntity, row.id, { kind: 'project' }, { expectedVersion: 2, merge: false })).code).toBe(
      'deleted',
    );
    expect(refused(() => deleteEntity(ctx(), containerEntity, row.id, { expectedVersion: 2 })).code).toBe('deleted');
    time += MINUTE;
    const restored = restoreEntity(ctx(), containerEntity, row.id, { expectedVersion: 2 });
    expect(restored.row).toMatchObject({ kind: 'area', deletedAt: null, version: 3 });
    expect(refused(() => restoreEntity(ctx(), containerEntity, row.id, { expectedVersion: 3 })).code).toBe('not-deleted');
    expect(auditHistory(db, 'container', row.id).map((a) => a.action)).toEqual(['create', 'delete', 'restore']);
    expect(refused(() => deleteEntity(ctx(), containerEntity, '01KF0E44M0NOSUCHROW0000000', { expectedVersion: 1 })).code).toBe('not-found');
  });
});
