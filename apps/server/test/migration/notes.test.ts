// Migration test of workspace migration 0007-notes-and-links (task T-015 C8; spec § 12.2, § 12.3):
// a schema-6 database with a project and tasks upgrades with every existing value unchanged; the new
// tables enforce their rules in the database itself; and each new rule has an invariant whose test
// title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { SEED_ITEMS, SEED_NOTES, SEED_TASKS, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'notes-and-links');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASK = '01KF0E44M0T0000000000000A1';
const NOTE = '01KF0E44M0N0000000000000A1';
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-6 database with a project and a task whose text has link-shaped text inside code only. */
function schema6(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 6, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  db.prepare(
    `INSERT INTO task (${COMMON_COLUMNS}, container_id, rank, title, body_md, status) VALUES (${COMMON(TASK)}, ?, 'a', 'Tehtävä', ?, 'todo')`,
  ).run(PROJECT, '`[[project:01KF0E44M0ZZZZZZZZZZZZZZZZ|koodissa]]` ja **lihava**');
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A2', 'task', TASK, PROJECT);
  db.close();
  return file;
}

function migrated(): ReturnType<typeof upgradeDatabase> {
  const r = upgradeDatabase(schema6(), { kind: 'workspace', now, target: 7 });
  expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 6, 7, []]);
  return r;
}

describe('workspace migration 0007-notes-and-links (T-015)', () => {
  it('is workspace migration 7, adds the tables note and link, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(7);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-6 database: every existing value is unchanged, the new tables are empty, the invariants hold', () => {
    const file = schema6();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 7 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 6, 7, []]);
      expect(readStoredState(r.db).version).toBe(7);
      expect(listTables(r.db).map((t) => t.name)).toEqual(expect.arrayContaining(['note', 'link']));
      expect(r.db.prepare('SELECT (SELECT count(*) FROM note) + (SELECT count(*) FROM link)').pluck().get()).toBe(0);
      expect(r.invariants.violations).toEqual([]);
      const ours = INVARIANTS.filter((i) => ['note-container', 'journal-pages', 'entity-links', 'link-rows', 'task-source'].includes(i.id));
      expect(checkInvariants({ kind: 'workspace', db: r.db }, ours)).toEqual({ checked: 5, violations: [] });
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      expect(after.tables[table], table).toEqual(before.tables[table]);
    }
  });

  it('the database refuses a log entry without a container or date, a journal page in a container or with a title, two live pages of one date, and a link twice', () => {
    const r = migrated();
    try {
      const db = r.db;
      db.pragma('foreign_keys = ON');
      const note = (id: string, values: string) => () =>
        db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, type, date, title, body_md) VALUES (${COMMON(id)}, ${values})`).run();
      expect(note('01KF0E44M0N0000000000000B1', "NULL, 'log', '2026-01-15', NULL, ''")).toThrow(/CHECK constraint failed/);
      expect(note('01KF0E44M0N0000000000000B2', `'${PROJECT}', 'log', NULL, NULL, ''`)).toThrow(/CHECK constraint failed/);
      expect(note('01KF0E44M0N0000000000000B3', `'${PROJECT}', 'journal', '2026-01-15', NULL, ''`)).toThrow(/CHECK constraint failed/);
      expect(note('01KF0E44M0N0000000000000B4', "NULL, 'journal', '2026-01-15', 'Otsikko', ''")).toThrow(/CHECK constraint failed/);
      expect(note('01KF0E44M0N0000000000000B5', `'${PROJECT}', 'diary', NULL, NULL, ''`)).toThrow(/CHECK constraint failed/);
      expect(note('01KF0E44M0N0000000000000B6', `'${PROJECT}', 'note', '15.1.2026', NULL, ''`)).toThrow(/CHECK constraint failed/);
      expect(note('01KF0E44M0N0000000000000B7', "'01KF0E44M0NOSUCHCONTAINER0', 'note', NULL, NULL, ''")).toThrow(/FOREIGN KEY constraint failed/);
      note(NOTE, "NULL, 'journal', '2026-01-15', NULL, 'Päiväkirja'")();
      expect(note('01KF0E44M0N0000000000000B8', "NULL, 'journal', '2026-01-15', NULL, ''")).toThrow(/UNIQUE constraint failed/);
      // A page of the date in the trash does not block a new one.
      db.prepare(`UPDATE note SET deleted_at = '${NOW}' WHERE id = ?`).run(NOTE);
      note('01KF0E44M0N0000000000000B9', "NULL, 'journal', '2026-01-15', NULL, ''")();
      const link = (id: string, from: string, toEntity: string, to: string) => () =>
        db.prepare(`INSERT INTO link (${COMMON_COLUMNS}, from_entity, from_id, to_entity, to_id) VALUES (${COMMON(id)}, 'note', ?, ?, ?)`).run(from, toEntity, to);
      link('01KF0E44M0L0000000000000A1', NOTE, 'container', PROJECT)();
      expect(link('01KF0E44M0L0000000000000A2', NOTE, 'container', PROJECT)).toThrow(/UNIQUE constraint failed/);
      expect(link('01KF0E44M0L0000000000000A3', NOTE, 'folder', PROJECT)).toThrow(/CHECK constraint failed/);
      expect(() => db.prepare(`UPDATE note SET body_md = ? WHERE id = ?`).run('x'.repeat(1_000_001), NOTE)).toThrow(/CHECK constraint failed/);
    } finally {
      r.db.close();
    }
  });
});

describe('data invariants of notes and links (spec § 12.3)', () => {
  function seededWorkspace() {
    const dir = tempDir();
    const seed = seedDataDirectory(dir, { seed: 1, clock: NOW });
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    return { dir, file: path.join(dir, w.dir, 'data.db') };
  }

  function violations(dir: string, prefix: string): string[] {
    const state = openDataDirectory(dir, { now });
    try {
      return state.workspaces
        .flatMap((w) => w.result?.invariants.violations ?? [])
        .map((v) => `${v.invariant}: ${v.problem}`)
        .filter((v) => v.startsWith(prefix))
        .sort();
    } finally {
      state.close();
    }
  }

  const noteId = (db: ReturnType<typeof openDatabase>, title: string) => db.prepare('SELECT id FROM note WHERE title = ?').pluck().get(title) as string;

  it('hold on the seeded data, which has notes of every type, link rows and a journal page per date', () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file, { readOnly: true });
    try {
      expect(db.prepare('SELECT DISTINCT type FROM note ORDER BY type').pluck().all()).toEqual(['journal', 'log', 'note', 'reference']);
      expect(db.prepare("SELECT date FROM note WHERE type = 'journal' ORDER BY date").pluck().all()).toEqual([...SEED_NOTES.journalDates]);
      expect(db.prepare('SELECT count(*) FROM link WHERE deleted_at IS NULL').pluck().get()).toBeGreaterThanOrEqual(5);
    } finally {
      db.close();
    }
    expect(violations(dir, '')).toEqual([]);
  });

  it(`${text('note-container')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    db.pragma('foreign_keys = OFF');
    const install = noteId(db, SEED_NOTES.install);
    const reference = noteId(db, SEED_NOTES.reference);
    const log = noteId(db, SEED_NOTES.logOlder);
    db.prepare("UPDATE note SET container_id = '01KF0E44M0NOSUCHCONTAINER0' WHERE id = ?").run(install);
    // T-020 (schema 17): a reference note without a container stands alone, which is allowed.
    db.prepare('UPDATE note SET container_id = NULL WHERE id = ?').run(reference);
    // A log entry never does; the CHECK constraint refuses it, so a file without it is what the invariant catches.
    db.pragma('ignore_check_constraints = ON');
    db.prepare('UPDATE note SET container_id = NULL WHERE id = ?').run(log);
    db.close();
    expect(violations(dir, 'note-container')).toEqual(
      [`note-container: note ${install} (note) points to a missing container 01KF0E44M0NOSUCHCONTAINER0`, `note-container: note ${log} (log) has no container`].sort(),
    );
  });

  it(`${text('journal-pages')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    // The unique index refuses it; a file without the index is what the invariant catches.
    db.prepare('DROP INDEX note_journal_date').run();
    db.prepare("UPDATE note SET date = '2026-01-15' WHERE type = 'journal' AND date = '2026-01-14'").run();
    db.close();
    expect(violations(dir, 'journal-pages')).toEqual(['journal-pages: 2 live journal pages for 2026-01-15']);
  });

  it(`${text('entity-links')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const install = noteId(db, SEED_NOTES.install);
    const area = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.factoryIt) as string;
    // The area's ID in the note's text now names a task: a link of the wrong type resolves to nothing.
    db.prepare('UPDATE note SET body_md = replace(body_md, ?, ?) WHERE id = ?').run(`[[area:${area}|`, `[[task:${area}|`, install);
    const task = db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(SEED_TASKS.install) as string;
    db.prepare('UPDATE task SET body_md = ? WHERE id = ?').run('[[note:01KF0E44M0ZZZZZZZZZZZZZZZZ|ei ole]]', task);
    db.close();
    expect(violations(dir, 'entity-links')).toEqual(
      [
        `entity-links: note ${install} links to task ${area}, which does not exist`,
        `entity-links: task ${task} links to note 01KF0E44M0ZZZZZZZZZZZZZZZZ, which does not exist`,
      ].sort(),
    );
  });

  it(`${text('link-rows')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const log = noteId(db, SEED_NOTES.logOlder);
    const covec = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.covec) as string;
    // A link in the text without its row, and a live row whose link left the text.
    db.prepare('UPDATE link SET deleted_at = ? WHERE from_id = ?').run(NOW, log);
    const reference = noteId(db, SEED_NOTES.reference);
    db.prepare(
      `INSERT INTO link (${COMMON_COLUMNS}, from_entity, from_id, to_entity, to_id) VALUES ('01KF0E44M0L0000000000000Z1', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, 'note', ?, 'container', ?)`,
    ).run(reference, covec);
    db.close();
    expect(violations(dir, 'link-rows')).toEqual(
      [
        `link-rows: note ${log} links to ${covec} in its text but has no live link row`,
        `link-rows: note ${reference} has a live link row to ${covec} that its text does not have`,
      ].sort(),
    );
  });

  it(`${text('trash-note-containers')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    // A project in the trash with a live note: a file written without the cascade of the trash.
    const covec = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.covec) as string;
    db.prepare('UPDATE container SET deleted_at = ? WHERE id = ?').run(NOW, covec);
    db.prepare('UPDATE task SET deleted_at = ? WHERE container_id = ?').run(NOW, covec);
    const live = db.prepare('SELECT id FROM note WHERE container_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(covec) as string[];
    db.close();
    expect(live.length).toBeGreaterThan(0);
    expect(violations(dir, 'trash-note-containers')).toEqual(live.map((id) => `trash-note-containers: note ${id} is live in container ${covec}, which is in the trash`).sort());
  });

  it(`${text('task-source')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const task = db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(SEED_TASKS.backups) as string;
    db.prepare("UPDATE task SET source_ref = '01KF0E44M0ZZZZZZZZZZZZZZZZ' WHERE id = ?").run(task);
    db.close();
    // T-017: from workspace schema 9 on, a source_ref may also name a meeting.
    expect(violations(dir, 'task-source')).toEqual([`task-source: task ${task}: source_ref 01KF0E44M0ZZZZZZZZZZZZZZZZ is not a note or a meeting`]);
  });
});
