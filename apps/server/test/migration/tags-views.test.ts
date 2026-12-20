// Migration tests of task T-019 (C7; spec § 12.2, § 12.3): workspace migration 0011-tags-and-saved-views
// upgrades a database of the previous version with every existing value unchanged; the new tables
// enforce their rules in the database itself; and each new rule has an invariant whose test title is
// its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { BUILTIN_VIEW_KEYS } from '@valmu/schema';
import { SEED_TAGS, SEED_VIEWS, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'tags-and-saved-views');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASK = '01KF0E44M0T0000000000000A1';
const NOTE = '01KF0E44M0N0000000000000A1';
const TAG = '01KF0E44M0G0000000000000A1';
const DEFINITION = '{"filters":{},"sort":[],"group":"none","columns":[],"mode":"grid"}';
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-10 database with a project, the Inbox, a task and a log entry. */
function schema10(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 10, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  db.prepare(`INSERT INTO task (${COMMON_COLUMNS}, container_id, rank, title, status) VALUES (${COMMON(TASK)}, ?, 'i', 'Asennus "Ö" %kiire', 'todo')`).run(PROJECT);
  db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, type, date, title, body_md) VALUES (${COMMON(NOTE)}, ?, 'log', '2026-01-15', 'Loki', 'teksti')`).run(PROJECT);
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A2', 'task', TASK, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A3', 'note', NOTE, PROJECT);
  db.close();
  return file;
}

describe('workspace migration 0011-tags-and-saved-views (T-019)', () => {
  it('is workspace migration 11, adds the tag, tag_link and saved_view tables, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(11);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-10 database: every existing value is unchanged; the tables are empty; the invariants hold', () => {
    const file = schema10();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 11 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 10, 11, []]);
      expect(readStoredState(r.db).version).toBe(11);
      const tables = listTables(r.db).map((t) => t.name);
      for (const t of ['tag', 'tag_link', 'saved_view']) {
        expect(tables, t).toContain(t);
        expect(r.db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBe(0);
      }
      expect(r.invariants.violations).toEqual([]);
      const ids = ['tag-links', 'trash-tags', 'tag-names', 'saved-views'];
      expect(checkInvariants({ kind: 'workspace', db: r.db }, INVARIANTS.filter((i) => ids.includes(i.id)))).toEqual({ checked: ids.length, violations: [] });
      const indexes = r.db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name IN ('tag_link', 'saved_view') AND sql IS NOT NULL ORDER BY name")
        .pluck()
        .all();
      expect(indexes).toEqual(['saved_view_builtin', 'saved_view_owner', 'tag_link_entity']);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      expect(after.tables[table], table).toEqual(before.tables[table]);
    }
  });

  it('the database refuses a bad tag name or colour, an unknown item kind, a second link of one tag to one item, a link to no tag, and a bad view', () => {
    const r = upgradeDatabase(schema10(), { kind: 'workspace', now, target: 11 });
    try {
      r.db.pragma('foreign_keys = ON');
      const tag = (id: string, name: string, colour: string) => () => r.db.prepare(`INSERT INTO tag (${COMMON_COLUMNS}, name, colour) VALUES (${COMMON(id)}, ?, ?)`).run(name, colour);
      tag(TAG, 'kiire åäö', '#b42318')();
      for (const [n, name, colour] of [
        ['A2', '', '#b42318'],
        ['A3', ' kiire', '#b42318'],
        ['A4', 'x'.repeat(81), '#b42318'],
        ['A5', 'ok', '#B42318'],
        ['A6', 'ok', 'b42318'],
        ['A7', 'ok', '#b4231'],
      ] as const) {
        expect(tag(`01KF0E44M0G00000000000000${n}`.slice(-26), name, colour), n).toThrow(/CHECK constraint failed/);
      }
      const link = (id: string, tagId: string, entity: string, entityId: string) => () =>
        r.db.prepare(`INSERT INTO tag_link (${COMMON_COLUMNS}, tag_id, entity, entity_id) VALUES (${COMMON(id)}, ?, ?, ?)`).run(tagId, entity, entityId);
      link('01KF0E44M0L0000000000000A1', TAG, 'task', TASK)();
      link('01KF0E44M0L0000000000000A2', TAG, 'note', NOTE)();
      link('01KF0E44M0L0000000000000A3', TAG, 'container', PROJECT)();
      expect(link('01KF0E44M0L0000000000000A4', TAG, 'task', TASK)).toThrow(/UNIQUE constraint failed/);
      expect(link('01KF0E44M0L0000000000000A5', TAG, 'person', TASK)).toThrow(/CHECK constraint failed/);
      expect(link('01KF0E44M0L0000000000000A6', '01KF0E44M0G0000000000000Z9', 'task', TASK)).toThrow(/FOREIGN KEY constraint failed/);

      const view = (id: string, values: string) => () =>
        r.db
          .prepare(`INSERT INTO saved_view (${COMMON_COLUMNS}, name, screen, owner_user_id, shared, pinned, on_overview, rank, definition_json, builtin_key) VALUES (${COMMON(id)}, ${values})`)
          .run();
      view('01KF0E44M0V0000000000000A1', `NULL, 'tasks', 'U1', 1, 0, 0, 'i', '${DEFINITION}', 'my-tasks'`)();
      view('01KF0E44M0V0000000000000A2', `'Omat "Ö"', 'tasks', 'U1', 0, 1, 0, 'k', '${DEFINITION}', NULL`)();
      for (const [n, values] of [
        ['B1', `NULL, 'tasks', 'U1', 0, 0, 0, 'm', '${DEFINITION}', NULL`],
        ['B2', `'x', 'kanban', 'U1', 0, 0, 0, 'm', '${DEFINITION}', NULL`],
        ['B3', `'x', 'tasks', 'U1', 2, 0, 0, 'm', '${DEFINITION}', NULL`],
        ['B4', `'x', 'tasks', 'U1', 0, 0, 0, 'm', '{not json', NULL`],
        ['B5', `'x', 'tasks', 'U1', 0, 0, 0, '', '${DEFINITION}', NULL`],
        ['B6', `'x', 'tasks', 'U1', 0, 0, 0, 'm', '${DEFINITION}', 'someday'`],
      ] as const) {
        expect(view(`01KF0E44M0V00000000000000${n}`.slice(-26), values), n).toThrow(/CHECK constraint failed/);
      }
      expect(view('01KF0E44M0V0000000000000C1', `NULL, 'tasks', 'U1', 1, 0, 0, 'n', '${DEFINITION}', 'my-tasks'`)).toThrow(/UNIQUE constraint failed/);
    } finally {
      r.db.close();
    }
  });
});

describe('data invariants of tags and saved views (spec § 12.3)', () => {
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
  const tagId = (db: Db, name: string) => db.prepare('SELECT id FROM tag WHERE name = ?').pluck().get(name) as string;

  it('hold on the seeded data: tags on tasks and a project, a removed link, a tag in the trash with its link, the built-in views and three others', () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    expect(db.prepare('SELECT count(*) FROM tag WHERE deleted_at IS NULL').pluck().get()).toBe(3);
    expect(db.prepare('SELECT count(*) FROM tag_link WHERE deleted_at IS NULL').pluck().get()).toBe(5);
    expect(db.prepare("SELECT builtin_key FROM saved_view WHERE builtin_key IS NOT NULL ORDER BY rank").pluck().all()).toEqual([...BUILTIN_VIEW_KEYS]);
    expect(db.prepare('SELECT name FROM saved_view WHERE name IS NOT NULL ORDER BY rank').pluck().all()).toEqual(Object.values(SEED_VIEWS));
    db.close();
    const state = openDataDirectory(dir, { now });
    try {
      for (const w of state.workspaces) expect(w.result?.invariants.violations, w.id).toEqual([]);
    } finally {
      state.close();
    }
  });

  it(`${text('tag-links')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    db.pragma('foreign_keys = OFF');
    const link = db.prepare("SELECT id, entity_id FROM tag_link WHERE entity = 'container'").get() as { id: string; entity_id: string };
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    db.prepare('UPDATE tag_link SET entity_id = ? WHERE id = ?').run(inbox, link.id);
    const task = db.prepare("SELECT id FROM tag_link WHERE entity = 'task' AND deleted_at IS NULL ORDER BY id LIMIT 1").pluck().get() as string;
    db.prepare("UPDATE tag_link SET entity = 'note' WHERE id = ?").run(task);
    const taskEntity = db.prepare('SELECT entity_id FROM tag_link WHERE id = ?').pluck().get(task) as string;
    db.close();
    expect(violations(dir, 'tag-links')).toEqual([`tag-links: tag_link ${link.id}: no project or area ${inbox}`, `tag-links: tag_link ${task}: no note ${taskEntity}`].sort());
  });

  it(`${text('trash-tags')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    // A file written without the cascade of the trash: the tag is in the trash, its links live.
    const urgent = tagId(db, SEED_TAGS.urgent);
    db.prepare('UPDATE tag SET deleted_at = ? WHERE id = ?').run(NOW, urgent);
    const links = db.prepare('SELECT id FROM tag_link WHERE tag_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(urgent) as string[];
    db.close();
    expect(links.length).toBe(3);
    // The audit-log invariant fails too (the row changed outside the write path); this one names each live link.
    expect(violations(dir, 'trash-tags')).toEqual(links.map((l) => `trash-tags: tag_link ${l} is live and belongs to tag ${urgent}, which is in the trash`));
  });

  it(`${text('tag-names')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const urgent = tagId(db, SEED_TAGS.urgent);
    const safety = tagId(db, SEED_TAGS.safety);
    // Another case of the same name, and Finnish letters in other cases.
    db.prepare('UPDATE tag SET name = ? WHERE id = ?').run('KIIRE', safety);
    db.prepare('UPDATE tag SET name = ? WHERE id = ?').run('Ääni', urgent);
    const budget = tagId(db, SEED_TAGS.budget);
    db.prepare('UPDATE tag SET name = ? WHERE id = ?').run('ääNI', budget);
    db.close();
    const first = [urgent, budget].sort();
    expect(violations(dir, 'tag-names')).toEqual([`tag-names: tags ${first[0]} and ${first[1]} share the name ${first[1] === budget ? 'ääNI' : 'Ääni'}`]);
  });

  it(`${text('saved-views')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const view = db.prepare('SELECT id FROM saved_view WHERE name = ?').pluck().get(SEED_VIEWS.covecUrgent) as string;
    db.prepare(`UPDATE saved_view SET definition_json = '{"filters":{},"sort":[],"group":"kanban","columns":[],"mode":"grid"}' WHERE id = ?`).run(view);
    const builtin = db.prepare("SELECT id FROM saved_view WHERE builtin_key = 'overdue'").pluck().get() as string;
    db.prepare('UPDATE saved_view SET shared = 0 WHERE id = ?').run(builtin);
    db.close();
    expect(violations(dir, 'saved-views')).toEqual(
      [`saved-views: saved_view ${view}: its definition is not a valid view definition`, `saved-views: saved_view ${builtin}: the built-in view overdue is not shared`].sort(),
    );
  });

  it(`${text('user-references')}: also saved_view.owner_user_id (T-019)`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const view = db.prepare('SELECT id FROM saved_view WHERE name = ?').pluck().get(SEED_VIEWS.stale) as string;
    db.prepare("UPDATE saved_view SET owner_user_id = 'U-tuntematon' WHERE id = ?").run(view);
    db.close();
    expect(violations(dir, 'user-references')).toEqual(['user-references: saved_view.owner_user_id = U-tuntematon is not a user of the instance']);
  });
});
