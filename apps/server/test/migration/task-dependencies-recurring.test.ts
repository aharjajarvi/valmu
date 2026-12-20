// Migration tests of task T-022 (C8; spec § 12.2, § 12.3): workspace migration
// 0016-task-dependencies-and-recurring-tasks upgrades a database of the previous version with every
// existing value unchanged; the new tables and task columns enforce their rules in the database
// itself; and each new rule has an invariant whose test title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { SEED_ITEMS, SEED_RECURRING, SEED_TASKS, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'task-dependencies-and-recurring-tasks');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASKS = ['01KF0E44M0T0000000000000A1', '01KF0E44M0T0000000000000A2', '01KF0E44M0T0000000000000A3'] as const;
const TEMPLATE = '01KF0E44M0R0000000000000A1';
const NEW_IDS = ['task-dependencies', 'recurring-templates', 'trash-recurring-templates', 'recurring-occurrences'];
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-15 database with a project and three tasks. */
function schema15(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 15, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT);
  TASKS.forEach((task, i) => {
    db.prepare(`INSERT INTO task (${COMMON_COLUMNS}, container_id, rank, title, status) VALUES (${COMMON(task)}, ?, ?, ?, 'todo')`).run(PROJECT, `i${i}`, `Tehtävä "Ö" ${i}`);
    audit.run(`01KF0E44M0Q0000000000000B${i}`, 'task', task, PROJECT);
  });
  db.close();
  return file;
}

describe('workspace migration 0016-task-dependencies-and-recurring-tasks (T-022)', () => {
  it('is workspace migration 16, adds the task_dependency and recurring_template tables and two task columns, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(16);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-15 database: every existing value is unchanged, the new task columns are empty, the tables are empty, the invariants hold', () => {
    const file = schema15();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 16 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 15, 16, []]);
      expect(readStoredState(r.db).version).toBe(16);
      const tables = listTables(r.db).map((t) => t.name);
      for (const t of ['task_dependency', 'recurring_template']) {
        expect(tables, t).toContain(t);
        expect(r.db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBe(0);
      }
      expect(r.db.prepare('SELECT count(*) FROM task WHERE recurring_template_id IS NOT NULL OR occurrence_date IS NOT NULL').pluck().get()).toBe(0);
      expect(r.invariants.violations).toEqual([]);
      expect(checkInvariants({ kind: 'workspace', db: r.db }, INVARIANTS.filter((i) => [...NEW_IDS, 'search-index'].includes(i.id)))).toEqual({ checked: NEW_IDS.length + 1, violations: [] });
      const names = (type: string, table: string) =>
        r.db.prepare(`SELECT name FROM sqlite_schema WHERE type = ? AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).pluck().all(type, table);
      expect(names('index', 'task_dependency')).toEqual(['task_dependency_blocker']);
      expect(names('index', 'recurring_template')).toEqual(['recurring_template_container']);
      expect(names('index', 'task')).toContain('task_occurrence');
      // The search triggers of the task table are still there.
      expect(names('trigger', 'task')).toEqual(['search_task_ad', 'search_task_ai', 'search_task_au']);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration' || table === 'task') continue;
      expect(after.tables[table], table).toEqual(before.tables[table]);
    }
    // Every old column of every task keeps its value; the two new columns are NULL.
    const old = before.tables['task'];
    const now16 = after.tables['task'];
    expect(now16?.columns.slice(0, old?.columns.length)).toEqual(old?.columns);
    expect(now16?.columns.slice(old?.columns.length)).toEqual(['recurring_template_id', 'occurrence_date']);
    expect(now16?.rows.map((row) => row.slice(0, old?.columns.length))).toEqual(old?.rows);
    expect(now16?.rows.map((row) => row.slice(old?.columns.length ?? 0))).toEqual(TASKS.map(() => ['NULL', 'NULL']));
  });

  it('the database refuses a bad dependency, template or occurrence: a task blocking itself, a pair twice, a missing task, rules, dates, times, lead days, a second task for one occurrence', () => {
    const r = upgradeDatabase(schema15(), { kind: 'workspace', now, target: 16 });
    try {
      r.db.pragma('foreign_keys = ON');
      const dep = (id: string, task: string, blocker: string) => () =>
        r.db.prepare(`INSERT INTO task_dependency (${COMMON_COLUMNS}, task_id, blocker_task_id) VALUES (${COMMON(id)}, ?, ?)`).run(task, blocker);
      dep('01KF0E44M0D0000000000000A1', TASKS[0], TASKS[1])();
      expect(dep('01KF0E44M0D0000000000000A2', TASKS[0], TASKS[1])).toThrow(/UNIQUE constraint failed/);
      expect(dep('01KF0E44M0D0000000000000A3', TASKS[2], TASKS[2])).toThrow(/CHECK constraint failed/);
      expect(dep('01KF0E44M0D0000000000000A4', TASKS[2], '01KF0E44M0T0000000000000Z9')).toThrow(/FOREIGN KEY constraint failed/);

      const template = (id: string, values: string) => () =>
        r.db
          .prepare(
            `INSERT INTO recurring_template (${COMMON_COLUMNS}, container_id, title, body_md, rrule, starts_on, skip_holidays, time_of_day, lead_days, generate_from, owner_person_id, instruction_note_id) VALUES (${COMMON(id)}, ${values})`,
          )
          .run();
      template(TEMPLATE, `'${PROJECT}', 'Tarkastus åäö', NULL, 'FREQ=MONTHLY;BYDAY=2TU', '2026-01-01', 1, '10:00', 7, '2026-01-15', NULL, NULL`)();
      for (const [n, values, error] of [
        ['B1', `'${PROJECT}', '', NULL, 'FREQ=DAILY', '2026-01-01', 0, NULL, 7, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B2', `'${PROJECT}', 'x', NULL, '', '2026-01-01', 0, NULL, 7, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B3', `'${PROJECT}', 'x', NULL, 'FREQ=DAILY', '1.1.2026', 0, NULL, 7, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B4', `'${PROJECT}', 'x', NULL, 'FREQ=DAILY', '2026-01-01', 2, NULL, 7, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B5', `'${PROJECT}', 'x', NULL, 'FREQ=DAILY', '2026-01-01', 0, '10.00', 7, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B6', `'${PROJECT}', 'x', NULL, 'FREQ=DAILY', '2026-01-01', 0, NULL, 366, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B7', `'${PROJECT}', 'x', NULL, 'FREQ=DAILY', '2026-01-02', 0, NULL, 7, '2026-01-01', NULL, NULL`, /CHECK/],
        ['B8', `'01KF0E44M0C0000000000000Z9', 'x', NULL, 'FREQ=DAILY', '2026-01-01', 0, NULL, 7, '2026-01-01', NULL, NULL`, /FOREIGN KEY/],
        ['B9', `'${PROJECT}', 'x', NULL, 'FREQ=DAILY', '2026-01-01', 0, NULL, 7, '2026-01-01', '01KF0E44M0P0000000000000Z9', NULL`, /FOREIGN KEY/],
      ] as const) {
        expect(template(`01KF0E44M0R00000000000000${n}`.slice(-26), values), n).toThrow(error);
      }

      const occurrence = (task: string, date: string | null, templateId: string | null) => () =>
        r.db.prepare('UPDATE task SET recurring_template_id = ?, occurrence_date = ? WHERE id = ?').run(templateId, date, task);
      occurrence(TASKS[0], '2026-02-10', TEMPLATE)();
      expect(occurrence(TASKS[1], '2026-02-10', TEMPLATE)).toThrow(/UNIQUE constraint failed/);
      expect(occurrence(TASKS[1], '2026-02-10', null)).toThrow(/CHECK constraint failed/);
      expect(occurrence(TASKS[1], '10.2.2026', TEMPLATE)).toThrow(/CHECK constraint failed/);
      expect(occurrence(TASKS[1], '2026-03-10', '01KF0E44M0R0000000000000Z9')).toThrow(/FOREIGN KEY constraint failed/);
      occurrence(TASKS[1], '2026-03-10', TEMPLATE)();
    } finally {
      r.db.close();
    }
  });
});

describe('data invariants of task dependencies and recurring templates (spec § 12.3)', () => {
  function seeded() {
    const dir = tempDir();
    const seed = seedDataDirectory(dir, { seed: 1, clock: NOW });
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    return { dir, file: path.join(dir, w.dir, 'data.db') };
  }

  function violations(dir: string, id: string): string[] {
    const state = openDataDirectory(dir, { now });
    try {
      return state.workspaces
        .flatMap((w) => w.result?.invariants.violations ?? [])
        .map((v) => `${v.invariant}: ${v.problem}`)
        .filter((v) => v.startsWith(`${id}: `))
        .sort();
    } finally {
      state.close();
    }
  }

  type Db = ReturnType<typeof openDatabase>;
  const taskId = (db: Db, title: string) => db.prepare('SELECT id FROM task WHERE title = ? AND deleted_at IS NULL').pluck().get(title) as string;
  const templateId = (db: Db, title: string) => db.prepare('SELECT id FROM recurring_template WHERE title = ?').pluck().get(title) as string;

  it('hold on the seeded data: two templates of an area, past occurrences done and dropped, a live dependency and a removed one', () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    expect(db.prepare('SELECT title FROM recurring_template WHERE deleted_at IS NULL ORDER BY title').pluck().all()).toEqual([SEED_RECURRING.inspection, SEED_RECURRING.scan]);
    expect(db.prepare('SELECT container_id FROM recurring_template').pluck().all()).toEqual(
      Array(2).fill(db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.atex)),
    );
    expect(db.prepare('SELECT occurrence_date, status FROM task WHERE recurring_template_id IS NOT NULL ORDER BY occurrence_date').raw().all()).toEqual([
      ['2025-10-01', 'done'],
      ['2025-11-03', 'done'],
      ['2025-12-01', 'dropped'],
    ]);
    expect(db.prepare('SELECT count(*) FROM task_dependency WHERE deleted_at IS NULL').pluck().get()).toBe(1);
    expect(db.prepare('SELECT count(*) FROM task_dependency WHERE deleted_at IS NOT NULL').pluck().get()).toBe(1);
    db.close();
    const state = openDataDirectory(dir, { now });
    try {
      for (const w of state.workspaces) expect(w.result?.invariants.violations, w.id).toEqual([]);
    } finally {
      state.close();
    }
  });

  it(`${text('task-dependencies')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const [backups, report, call, order] = [SEED_TASKS.backups, SEED_TASKS.report, SEED_TASKS.call, SEED_TASKS.order].map((t) => taskId(db, t));
    const ins = db.prepare(`INSERT INTO task_dependency (${COMMON_COLUMNS}, task_id, blocker_task_id) VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?)`);
    // A cycle written past the routes: backups ← report (seeded), report ← call, call ← backups. A removed row would close none.
    ins.run('01KF0E44M0D0000000000000C1', report, call);
    ins.run('01KF0E44M0D0000000000000C2', call, backups);
    // A row naming a task that does not exist, and one blocking itself (written past the CHECKs and keys).
    db.pragma('foreign_keys = OFF');
    db.pragma('ignore_check_constraints = ON');
    ins.run('01KF0E44M0D0000000000000C3', order, '01KF0E44M0T0000000000000Z9');
    ins.run('01KF0E44M0D0000000000000C4', order, order);
    db.close();
    expect(violations(dir, 'task-dependencies')).toEqual(
      [
        'task-dependencies: task_dependency 01KF0E44M0D0000000000000C3 joins a task that does not exist',
        `task-dependencies: task_dependency 01KF0E44M0D0000000000000C4: task ${order} blocks itself`,
        `task-dependencies: the live dependencies of tasks ${[backups, call, report].sort().join(', ')} form a cycle`,
      ].sort(),
    );
  });

  it(`${text('recurring-templates')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const [inspection, scan] = [templateId(db, SEED_RECURRING.inspection), templateId(db, SEED_RECURRING.scan)];
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    db.prepare('UPDATE recurring_template SET container_id = ? WHERE id = ?').run(inbox, inspection);
    db.pragma('ignore_check_constraints = ON');
    db.prepare("UPDATE recurring_template SET rrule = 'FREQ=HOURLY', time_of_day = '25:00', generate_from = '2025-12-31' WHERE id = ?").run(scan);
    db.close();
    expect(violations(dir, 'recurring-templates')).toEqual(
      [
        `recurring-templates: recurring_template ${inspection} belongs to project or area ${inbox}, which does not exist`,
        `recurring-templates: recurring_template ${scan}: its rule "FREQ=HOURLY" is not an RRULE of the supported subset`,
        `recurring-templates: recurring_template ${scan}: its time of day "25:00" is not HH:MM`,
        `recurring-templates: recurring_template ${scan} generates from 2025-12-31, before its start 2026-01-01`,
      ].sort(),
    );
  });

  it(`${text('trash-recurring-templates')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    // A file written without the cascade of the trash: the area is in the trash, its templates live.
    const atex = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.atex) as string;
    db.prepare('UPDATE container SET deleted_at = ? WHERE id = ?').run(NOW, atex);
    db.prepare('UPDATE task SET deleted_at = ? WHERE container_id = ?').run(NOW, atex);
    const ids = db.prepare('SELECT id FROM recurring_template WHERE container_id = ? ORDER BY id').pluck().all(atex) as string[];
    db.close();
    expect(ids).toHaveLength(2);
    expect(violations(dir, 'trash-recurring-templates')).toEqual(ids.map((id) => `trash-recurring-templates: recurring_template ${id} is live in container ${atex}, which is in the trash`));
  });

  it(`${text('recurring-occurrences')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const inspection = templateId(db, SEED_RECURRING.inspection);
    const occurrences = db.prepare('SELECT id FROM task WHERE recurring_template_id = ? ORDER BY occurrence_date').pluck().all(inspection) as string[];
    const backups = taskId(db, SEED_TASKS.backups);
    db.pragma('foreign_keys = OFF');
    db.pragma('ignore_check_constraints = ON');
    // An occurrence date without a template; a template that does not exist; two tasks for one occurrence (the unique index dropped first).
    db.prepare('UPDATE task SET occurrence_date = ? WHERE id = ?').run('2026-02-02', backups);
    db.prepare("UPDATE task SET recurring_template_id = '01KF0E44M0R0000000000000Z9' WHERE id = ?").run(occurrences[0]);
    db.exec('DROP INDEX task_occurrence');
    db.prepare("UPDATE task SET occurrence_date = '2025-12-01' WHERE id = ?").run(occurrences[1]);
    db.close();
    expect(violations(dir, 'recurring-occurrences')).toEqual(
      [
        `recurring-occurrences: task ${backups} has an occurrence date without a template`,
        `recurring-occurrences: task ${occurrences[0]}: recurring template 01KF0E44M0R0000000000000Z9 does not exist`,
        `recurring-occurrences: recurring template ${inspection} has 2 tasks for its occurrence 2025-12-01`,
      ].sort(),
    );
  });
});
