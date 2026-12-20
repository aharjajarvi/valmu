// Migration tests of task T-020 (C5; spec § 12.2, § 12.3): workspace migration
// 0017-note-meeting-type-switch upgrades a database of the previous version with every existing value
// unchanged; the new column enforces the shape of a hidden half in the database itself; and each new
// rule has an invariant whose test title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { SEED_SWITCHED, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'note-meeting-type-switch');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const FOLDER = '01KF0E44M0F0000000000000A1';
const NOTE = '01KF0E44M0N0000000000000A1';
const STANDALONE = '01KF0E44M0N0000000000000A2';
const MEETING = '01KF0E44M0M0000000000000A1';
const NEW_IDS = ['note-meeting-switch', 'standalone-folders'];
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-16 database with a project, a folder, a linked note, a standalone note in the folder and a meeting with an attendee list. */
function schema16(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 16, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  db.prepare(`INSERT INTO folder (${COMMON_COLUMNS}, name, parent_folder_id, rank) VALUES (${COMMON(FOLDER)}, 'Tehdas', NULL, 'i')`).run();
  db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, folder_id, type, date, title, body_md) VALUES (${COMMON(NOTE)}, ?, NULL, 'note', NULL, 'Muistio "Ö"', ?)`).run(
    PROJECT,
    '- [ ] Tilaa osat 🦺',
  );
  db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, folder_id, type, date, title, body_md) VALUES (${COMMON(STANDALONE)}, NULL, ?, 'reference', NULL, NULL, '')`).run(FOLDER);
  db.prepare(
    `INSERT INTO meeting (${COMMON_COLUMNS}, series_id, container_id, folder_id, date, title, body_md, attendee_ids_json) VALUES (${COMMON(MEETING)}, NULL, ?, NULL, '2026-01-15', 'Palaveri', 'Muistiinpanot', '[]')`,
  ).run(PROJECT);
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A2', 'folder', FOLDER, null);
  audit.run('01KF0E44M0Q0000000000000A3', 'note', NOTE, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A4', 'note', STANDALONE, null);
  audit.run('01KF0E44M0Q0000000000000A5', 'meeting', MEETING, PROJECT);
  db.close();
  return file;
}

describe('workspace migration 0017-note-meeting-type-switch (T-020)', () => {
  it('is workspace migration 17, adds the column switched_away_at to note and meeting, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(17);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-16 database: every existing value is unchanged, no item is switched, the invariants hold', () => {
    const file = schema16();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 17 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 16, 17, []]);
      expect(readStoredState(r.db).version).toBe(17);
      for (const t of ['note', 'meeting']) expect(r.db.prepare(`SELECT count(*) FROM ${t} WHERE switched_away_at IS NOT NULL`).pluck().get(), t).toBe(0);
      expect(r.invariants.violations).toEqual([]);
      expect(checkInvariants({ kind: 'workspace', db: r.db }, INVARIANTS.filter((i) => [...NEW_IDS, 'note-container', 'search-index'].includes(i.id)))).toEqual({
        checked: NEW_IDS.length + 2,
        violations: [],
      });
      const triggers = (table: string) => r.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name").pluck().all(table);
      // The search triggers of both tables are still there.
      expect(triggers('note')).toEqual(['search_note_ad', 'search_note_ai', 'search_note_au']);
      expect(triggers('meeting')).toEqual(['search_meeting_ad', 'search_meeting_ai', 'search_meeting_au']);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      const old = before.tables[table];
      const now17 = after.tables[table];
      if (table !== 'note' && table !== 'meeting') {
        expect(now17, table).toEqual(old);
        continue;
      }
      // Every old column keeps its value; the new column is NULL.
      expect(now17?.columns.slice(0, old?.columns.length), table).toEqual(old?.columns);
      expect(now17?.columns.slice(old?.columns.length), table).toEqual(['switched_away_at']);
      expect(now17?.rows.map((row) => row.slice(0, old?.columns.length)), table).toEqual(old?.rows);
      expect(now17?.rows.map((row) => row.slice(old?.columns.length ?? 0)), table).toEqual((old?.rows ?? []).map(() => ['NULL']));
    }
  });

  it('the database refuses a hidden half with a project, a folder or text, and a hidden note of a type other than note', () => {
    const r = upgradeDatabase(schema16(), { kind: 'workspace', now, target: 17 });
    try {
      const hide = (table: string, id: string, set: string) => () => r.db.prepare(`UPDATE ${table} SET switched_away_at = '${NOW}'${set} WHERE id = ?`).run(id);
      expect(hide('note', NOTE, '')).toThrow(/CHECK constraint failed/);
      expect(hide('note', NOTE, ', container_id = NULL')).toThrow(/CHECK constraint failed/);
      expect(hide('note', STANDALONE, ", body_md = '', folder_id = NULL")).toThrow(/CHECK constraint failed/);
      expect(hide('meeting', MEETING, ', container_id = NULL')).toThrow(/CHECK constraint failed/);
      expect(hide('meeting', MEETING, ", body_md = ''")).toThrow(/CHECK constraint failed/);
      hide('note', NOTE, ", container_id = NULL, body_md = ''")();
      hide('meeting', MEETING, ", container_id = NULL, body_md = ''")();
      expect(r.db.prepare("SELECT count(*) FROM note WHERE switched_away_at IS NOT NULL AND type = 'note'").pluck().get()).toBe(1);
      expect(() => r.db.prepare("UPDATE note SET folder_id = ? WHERE id = ?").run(FOLDER, NOTE)).toThrow(/CHECK constraint failed/);
    } finally {
      r.db.close();
    }
  });
});

describe('data invariants of standalone and switched notes and meetings (spec § 12.3)', () => {
  function seeded() {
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

  const switchedId = (db: ReturnType<typeof openDatabase>) => db.prepare('SELECT id FROM meeting WHERE title = ?').pluck().get(SEED_SWITCHED.title) as string;

  it('hold on the seeded data, which has a meeting switched to a note: the note is current and linked, the meeting hidden with its attendee', () => {
    const { dir, file } = seeded();
    const db = openDatabase(file, { readOnly: true });
    try {
      const id = switchedId(db);
      const note = db.prepare('SELECT type, container_id, switched_away_at, body_md FROM note WHERE id = ?').get(id) as Record<string, unknown>;
      const meeting = db.prepare('SELECT container_id, switched_away_at, body_md, attendee_ids_json FROM meeting WHERE id = ?').get(id) as Record<string, unknown>;
      expect(note['type']).toBe('note');
      expect(note['switched_away_at']).toBeNull();
      expect(note['container_id']).not.toBeNull();
      expect(String(note['body_md'])).toContain(SEED_SWITCHED.action);
      expect(meeting['switched_away_at']).not.toBeNull();
      expect([meeting['container_id'], meeting['body_md']]).toEqual([null, '']);
      expect(JSON.parse(String(meeting['attendee_ids_json']))).toHaveLength(1);
    } finally {
      db.close();
    }
    expect(violations(dir, '')).toEqual([]);
  });

  it(`${text('note-meeting-switch')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const id = switchedId(db);
    // Both halves current: the meeting shown again without hiding the note.
    db.prepare('UPDATE meeting SET switched_away_at = NULL WHERE id = ?').run(id);
    // A hidden note without a meeting: a standalone note hidden by hand.
    const lone = '01KF0E44M0N0000000000000Z1';
    db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, folder_id, type, date, title, body_md, switched_away_at) VALUES (${COMMON(lone)}, NULL, NULL, 'note', NULL, 'x', '', '${NOW}')`).run();
    db.close();
    expect(violations(dir, 'note-meeting-switch')).toEqual(
      [`note-meeting-switch: note ${lone} is hidden but has no meeting of the same ID`, `note-meeting-switch: note ${id} and meeting ${id} are both current`].sort(),
    );
  });

  it(`${text('standalone-folders')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    db.pragma('foreign_keys = OFF');
    const trashedFolder = db.prepare('SELECT id FROM folder WHERE deleted_at IS NOT NULL').pluck().get() as string;
    const a = '01KF0E44M0N0000000000000Z2';
    const b = '01KF0E44M0N0000000000000Z3';
    db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, folder_id, type, date, title, body_md) VALUES (${COMMON(a)}, NULL, ?, 'note', NULL, 'a', '')`).run(trashedFolder);
    db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, folder_id, type, date, title, body_md) VALUES (${COMMON(b)}, NULL, '01KF0E44M0F0000000000000Z9', 'note', NULL, 'b', '')`).run();
    db.close();
    expect(violations(dir, 'standalone-folders')).toEqual(
      [
        `standalone-folders: note ${a} is live inside folder ${trashedFolder}, which is in the trash`,
        `standalone-folders: note ${b} is in a missing folder 01KF0E44M0F0000000000000Z9`,
      ].sort(),
    );
  });
});
