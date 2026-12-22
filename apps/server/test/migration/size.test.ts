// Size (spec § 12.2; task T-011 O6, C8, left open by T-004): the update sequence of spec § 12.1 —
// snapshot, rehearsal, atomic apply, verification with the content hash of every table and the
// invariants — on a generated workspace with 10 000 tasks, with a time limit, so that a slow
// migration is noticed before it runs on real data. The migration is a test migration that rebuilds
// the task table (the SQLite table-rebuild procedure), the slowest kind of change. The 5 000 notes
// and 2 000 attachments of spec § 12.2 join when their tables exist (T-015, T-016).
import path from 'node:path';
import { searchTriggerStatements } from '@valmu/schema';
import { MIGRATIONS, type Migration } from '@valmu/schema/migrations';
import { TIME_SLACK } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { openDatabase, upgradeDatabase } from '../../src/db/index.ts';
import { HEAD, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const TASKS = 10_000;
const PROJECTS = 100;
/**
 * The whole update of the 10 000-task file must finish within this time. The development PC took
 * 0.9 s on 2026-11-13 (docs/tasks/T-011.md); with the full-text index of T-028, which the
 * verification rebuilds in the rehearsal and in the real update (spec § 12.1 step 5), it took 2.5
 * to 3.3 s (docs/tasks/T-028.md). The CI runners are three to four times slower (about 13 s), so the
 * target is 20 s: a slower machine passes, and a migration that is seven times slower fails. The CI
 * runners took up to 10.9 s (runs 50675558164 to 51046740746).
 */
const TIME_TARGET_MS = 20_000; // spec § 12.2 "Size"; enforced with slack until performance work (D-097)
const TIME_LIMIT_MS = TIME_TARGET_MS * TIME_SLACK;

/**
 * Workspace head + 1: rebuilds the task table with one more column, copying every row. The head shape
 * of the table and its indexes are read from a database of the head schema: since workspace
 * migration 16 (T-022) added columns with `ALTER TABLE … ADD COLUMN`, no single migration holds it.
 */
const withProbe = (sql: string): string =>
  sql.includes('\n  CHECK (') ? sql.replace('\n  CHECK (', '\n  probe INTEGER,\n  CHECK (') : sql.replace(/\n\) STRICT$/, ',\n  probe INTEGER\n) STRICT');

function rebuildTasks(file: string): Migration {
  const db = openDatabase(file);
  try {
    const createTask = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'task'").pluck().get() as string;
    const taskIndexes = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'task' AND sql IS NOT NULL ORDER BY name").pluck().all() as string[];
    if (!/^CREATE TABLE "?task"? \(/.test(createTask) || !/\) STRICT$/.test(createTask)) throw new Error(`unexpected task table SQL: ${createTask}`);
    return {
      version: HEAD.workspace + 1,
      name: 'test-rebuild-task-table',
      statements: [
        // The probe column goes after the last column, before the table-level CHECKs (where `ADD COLUMN` put the columns of migration 16), so `SELECT *, NULL` fills it.
        withProbe(createTask.replace(/^CREATE TABLE "?task"? \(/, 'CREATE TABLE task_new (')),
        'INSERT INTO task_new SELECT *, NULL FROM task',
        'DROP TABLE task',
        'ALTER TABLE task_new RENAME TO task',
        ...taskIndexes,
        // T-028: DROP TABLE drops the search-index triggers of the table; a rebuild writes them again
        // (without them the invariant `search-index` fails the verification).
        ...searchTriggerStatements('task'),
      ],
    };
  } finally {
    db.close();
  }
}

/** A ULID-shaped ID: the time part of NOW, then a 16-character counter. */
function id(prefix: string, n: number): string {
  return `01KF0E44M0${prefix}${String(n).padStart(16 - prefix.length, '0')}`;
}

/** A head-schema workspace file with 100 projects and 10 000 tasks (every fifth a subtask), each with its audit-log row. */
function bigWorkspace(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, HEAD.workspace, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Iso tila', createdBy: 'U1' });
  const db = openDatabase(file);
  const common = `'${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
  const audit = db.prepare(
    `INSERT INTO audit_log (id, created_at, created_by, updated_at, updated_by, version, deleted_at, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, ${common}, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', ?, 'create')`,
  );
  const project = db.prepare(`INSERT INTO container (id, created_at, created_by, updated_at, updated_by, version, deleted_at, kind, name, rank, status) VALUES (?, ${common}, 'project', ?, ?, 'active')`);
  const task = db.prepare(
    `INSERT INTO task (id, created_at, created_by, updated_at, updated_by, version, deleted_at, container_id, parent_task_id, rank, title, body_md, status, priority, due_date, start_date, done_at, source_ref)
     VALUES (?, ${common}, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL)`,
  );
  db.transaction(() => {
    for (let p = 0; p < PROJECTS; p++) {
      const pid = id('P', p);
      project.run(pid, `Projekti ${p} åäö`, `p${String(p).padStart(3, '0')}`);
      audit.run(id('PA', p), 'container', pid, pid, '{"kind":{"old":null,"new":"project"}}');
    }
    let parent: string | null = null;
    for (let t = 0; t < TASKS; t++) {
      const tid = id('T', t);
      const containerId = id('P', Math.floor(t / (TASKS / PROJECTS)));
      // Every fifth task is a subtask of the task before the group.
      const parentId = t % 5 === 0 ? null : parent;
      if (t % 5 === 0) parent = tid;
      const done = t % 7 === 0;
      task.run(
        tid,
        containerId,
        parentId,
        `r${String(t).padStart(5, '0')}x`,
        `Tehtävä ${t} "Ö" 🧪`,
        t % 3 === 0 ? `Muistiinpano ${t}\n\n- [ ] kohta` : null,
        done ? 'done' : 'todo',
        t % 4 === 0 ? null : (t % 3) + 1,
        t % 2 === 0 ? '2026-02-01' : null,
        done ? NOW : null,
      );
      audit.run(id('TA', t), 'task', tid, containerId, '{"title":{"old":null,"new":"x"}}');
    }
  })();
  db.close();
  return file;
}

describe('size (spec § 12.2): an upgrade of a workspace with 10 000 tasks', () => {
  it(`snapshot, rehearsal, apply and verification of a rebuild of the task table finish within ${TIME_TARGET_MS / 1000} s (with ${TIME_SLACK} times slack, D-097), with every row kept and the invariants holding`, () => {
    const file = bigWorkspace();
    const started = performance.now();
    const rebuild = rebuildTasks(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, migrations: [...MIGRATIONS.workspace, rebuild] });
    const elapsed = performance.now() - started;
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', HEAD.workspace, HEAD.workspace + 1, []]);
      expect(r.invariants.violations).toEqual([]);
      expect(r.db.prepare('SELECT count(*) FROM task').pluck().get()).toBe(TASKS);
      expect(r.db.prepare('SELECT count(*) FROM task WHERE parent_task_id IS NOT NULL').pluck().get()).toBe((TASKS * 4) / 5);
      expect(r.db.prepare('SELECT count(*) FROM audit_log').pluck().get()).toBe(TASKS + PROJECTS + 1);
    } finally {
      r.db.close();
    }
    console.log(`size test: ${TASKS} tasks upgraded and verified in ${Math.round(elapsed)} ms`);
    expect(elapsed).toBeLessThan(TIME_LIMIT_MS);
  });
});
