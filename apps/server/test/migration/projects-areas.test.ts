// Migration test of workspace migration 0004-projects-areas-folders-pins (task T-010 C1, C6;
// spec § 12.2): a schema-3 database with its data upgrades to it, gets its Inbox (exactly one,
// D-025) with the create row in the audit log, keeps every other row, and enforces the new rules.
// Trap T1: the Inbox rule is checked on the upgraded golden fixture too, not only on a fresh file.
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDataDirectory, openDatabase, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { copyToTemp, tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'projects-areas-folders-pins');
const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'v0.0.0');
const ONE_INBOX = INVARIANTS.filter((i) => i.id === 'one-inbox');

const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
/** A ULID-shaped workspace ID: its random part becomes the random part of the Inbox ID. */
const WORKSPACE_ID = '01KF0E44M0WSRANDQMPARTXYZ7';

/** A schema-3 database with its settings row and, optionally, containers written as schema 3 had them. */
function schema3(containers: { id: string; kind: string }[] = []) {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 3, { workspaceId: WORKSPACE_ID, name: 'Työ "Ö" 🏠', createdBy: 'U1' });
  const db = openDatabase(file);
  for (const c of containers) {
    db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind) VALUES (${COMMON(c.id)}, ?)`).run(c.kind);
    db.prepare(
      `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
       VALUES (${COMMON(`${c.id.slice(0, 25)}A`)}, 'container', ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', ?, 'create')`,
    ).run(c.id, c.id, JSON.stringify({ kind: { old: null, new: c.kind } }));
  }
  db.close();
  return file;
}

function upgrade(file: string) {
  return upgradeDatabase(file, { kind: 'workspace', now, target: MIGRATION?.version ?? 0 });
}

describe('workspace migration 0004-projects-areas-folders-pins (T-010)', () => {
  it('is workspace migration 4 and declares the rows it adds to container and audit_log', () => {
    expect(MIGRATION?.version).toBe(4);
    expect(MIGRATION?.changes).toEqual({ container: { rows: true }, audit_log: { rows: true } });
  });

  it('C1: upgrades a schema-3 database without an Inbox: it gets exactly one, with its create row; other rows are unchanged', () => {
    const file = schema3([{ id: '01KF0E44M0PRJAAAAAAAAAAAAA', kind: 'project' }]);
    const before = dumpFile(file);
    const r = upgrade(file);
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 3, 4, []]);
      expect(readStoredState(r.db).version).toBe(4);
      expect(listTables(r.db).map((t) => t.name)).toEqual(['audit_log', 'container', 'folder', 'pin', 'schema_migration', 'workspace_settings']);
      expect(r.invariants.violations).toEqual([]);
      const inbox = r.db.prepare("SELECT * FROM container WHERE kind = 'inbox'").all();
      // The ULID time part of the workspace's created_at, then the random part of the workspace ID.
      expect(inbox).toEqual([
        {
          id: `01KF0E44M0${WORKSPACE_ID.slice(10)}`,
          created_at: NOW,
          created_by: 'U1',
          updated_at: NOW,
          updated_by: 'U1',
          version: 1,
          deleted_at: null,
          kind: 'inbox',
          name: null,
          folder_id: null,
          rank: null,
          capture_code: null,
          status: null,
          status_line: null,
          review_date: null,
        },
      ]);
      const audit = r.db.prepare("SELECT * FROM audit_log WHERE entity_id = ? AND entity = 'container'").all(`01KF0E44M0${WORKSPACE_ID.slice(10)}`) as Record<string, unknown>[];
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ action: 'create', version_no: 1, user_id: 'U1', started_at: NOW, at: NOW, version: 1, summary_code: 'create' });
      expect(JSON.parse(String(audit[0]?.['changes_json']))).toMatchObject({ kind: { old: null, new: 'inbox' }, name: { old: null, new: null } });
      // The project of schema 3 keeps its row; its new columns are empty.
      expect(r.db.prepare("SELECT id, kind, name, folder_id, status FROM container WHERE kind = 'project'").all()).toEqual([
        { id: '01KF0E44M0PRJAAAAAAAAAAAAA', kind: 'project', name: null, folder_id: null, status: null },
      ]);
      expect(checkInvariants({ kind: 'workspace', db: r.db }, ONE_INBOX)).toEqual({ checked: 1, violations: [] });
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    expect(after.tables['workspace_settings']).toEqual(before.tables['workspace_settings']);
  });

  it('C1: a schema-3 database that has its Inbox keeps it and gets no second one', () => {
    const file = schema3([{ id: '01KF0E44M0NBXAAAAAAAAAAAAA', kind: 'inbox' }]);
    const r = upgrade(file);
    try {
      expect(r.status).toBe('migrated');
      expect(r.db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().all()).toEqual(['01KF0E44M0NBXAAAAAAAAAAAAA']);
      expect(r.db.prepare('SELECT count(*) FROM audit_log').pluck().get()).toBe(1);
      expect(r.invariants.violations).toEqual([]);
    } finally {
      r.db.close();
    }
  });

  it('C1: a workspace ID that is not a ULID gives the Inbox the random part 0000000000000000', () => {
    const file = path.join(tempDir(), 'data.db');
    makeWorkspaceDb(file, MIGRATIONS.workspace, 3, { workspaceId: 'W1', name: 'Työ', createdBy: 'U1' });
    const r = upgrade(file);
    try {
      expect(r.db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().all()).toEqual(['01KF0E44M00000000000000000']);
      expect(r.invariants.violations).toEqual([]);
    } finally {
      r.db.close();
    }
  });

  it('C1, trap T1: the golden fixture v0.0.0 upgraded to head has exactly one Inbox in every workspace, and the invariant was checked there', () => {
    const dir = copyToTemp(FIXTURE);
    const state = openDataDirectory(dir, { now });
    try {
      expect(state.workspaces.length).toBeGreaterThanOrEqual(2);
      for (const w of state.workspaces) {
        const r = w.result;
        if (!r) throw new Error(`workspace ${w.id}: no database`);
        expect([w.id, r.status, r.problems]).toEqual([w.id, 'migrated', []]);
        expect(r.invariants.violations).toEqual([]);
        const settings = r.db.prepare('SELECT workspace_id, created_at, created_by FROM workspace_settings').get() as Record<string, string>;
        const inbox = r.db.prepare("SELECT id, created_at, created_by, deleted_at FROM container WHERE kind = 'inbox'").all() as Record<string, string>[];
        expect(inbox).toHaveLength(1);
        expect(inbox[0]).toMatchObject({ created_at: settings['created_at'], created_by: settings['created_by'], deleted_at: null });
        expect(inbox[0]?.['id']?.slice(10)).toBe(settings['workspace_id']?.slice(10));
        expect(checkInvariants({ kind: 'workspace', db: r.db, workspaceId: w.id }, ONE_INBOX)).toEqual({ checked: 1, violations: [] });
      }
      expect(state.invariants.ok).toBe(true);
    } finally {
      state.close();
    }
  });

  it('the new tables and columns enforce their rules', () => {
    const r = upgrade(schema3());
    const db = r.db;
    try {
      const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
      const folder = (id: string, name: string, parent: string | null = null, rank = 'i') =>
        db.prepare(`INSERT INTO folder (${COMMON_COLUMNS}, name, parent_folder_id, rank) VALUES (${COMMON(id)}, ?, ?, ?)`).run(name, parent, rank);
      folder('01KF0E44M0F0000000000000A1', 'Tehdas');
      folder('01KF0E44M0F0000000000000A2', 'Linjat åäö', '01KF0E44M0F0000000000000A1');
      expect(() => folder('01KF0E44M0F0000000000000A3', '')).toThrow(/CHECK constraint failed/);
      expect(() => folder('01KF0E44M0F0000000000000A4', 'x', '01KF0E44M0F0000000000000A4')).toThrow(/CHECK constraint failed/);
      expect(() => folder('01KF0E44M0F0000000000000A5', 'x', '01KF0E44M0NOSUCHFOLDER0000')).toThrow(/FOREIGN KEY constraint failed/);
      expect(() => folder('01KF0E44M0F0000000000000A6', 'x', null, '')).toThrow(/CHECK constraint failed/);

      const item = (id: string, kind: string, extra: Record<string, unknown> = {}) => {
        const columns = ['kind', 'name', ...Object.keys(extra)];
        return db
          .prepare(`INSERT INTO container (${COMMON_COLUMNS}, ${columns.join(', ')}) VALUES (${COMMON(id)}, ${columns.map(() => '?').join(', ')})`)
          .run(kind, kind === 'inbox' ? null : 'Nimi', ...Object.values(extra));
      };
      item('01KF0E44M0C0000000000000A1', 'project', { folder_id: '01KF0E44M0F0000000000000A2', capture_code: 'covec', status: 'active', review_date: '2026-01-20' });
      item('01KF0E44M0C0000000000000A2', 'area', { status: 'next', status_line: 'Rivi 1\nRivi 2' });
      expect(() => item('01KF0E44M0C0000000000000A3', 'project', { capture_code: 'covec' })).toThrow(/UNIQUE constraint failed: container.capture_code/);
      expect(() => item('01KF0E44M0C0000000000000A4', 'project', { capture_code: 'liian-pitkä-koodi' })).toThrow(/CHECK constraint failed/);
      expect(() => item('01KF0E44M0C0000000000000A5', 'project', { status: 'paused' })).toThrow(/CHECK constraint failed/);
      expect(() => item('01KF0E44M0C0000000000000A6', 'project', { review_date: '20.1.2026' })).toThrow(/CHECK constraint failed/);
      expect(() => item('01KF0E44M0C0000000000000A7', 'project', { folder_id: '01KF0E44M0NOSUCHFOLDER0000' })).toThrow(/FOREIGN KEY constraint failed/);
      // The Inbox: no name, no folder, no capture code, never in the trash.
      expect(() => db.prepare("UPDATE container SET name = 'Saapuneet' WHERE id = ?").run(inbox)).toThrow(/CHECK constraint failed/);
      expect(() => db.prepare("UPDATE container SET folder_id = '01KF0E44M0F0000000000000A1' WHERE id = ?").run(inbox)).toThrow(/CHECK constraint failed/);
      expect(() => db.prepare("UPDATE container SET capture_code = 'in' WHERE id = ?").run(inbox)).toThrow(/CHECK constraint failed/);
      expect(() => db.prepare(`UPDATE container SET deleted_at = '${NOW}' WHERE id = ?`).run(inbox)).toThrow(/CHECK constraint failed/);
      // A project or an area can be in the trash.
      db.prepare(`UPDATE container SET deleted_at = '${NOW}' WHERE id = '01KF0E44M0C0000000000000A2'`).run();

      const pin = (id: string, user: string, container: string) =>
        db.prepare(`INSERT INTO pin (${COMMON_COLUMNS}, user_id, container_id, rank) VALUES (${COMMON(id)}, ?, ?, 'i')`).run(user, container);
      pin('01KF0E44M0P0000000000000A1', 'U1', '01KF0E44M0C0000000000000A1');
      pin('01KF0E44M0P0000000000000A2', 'U2', '01KF0E44M0C0000000000000A1');
      expect(() => pin('01KF0E44M0P0000000000000A3', 'U1', '01KF0E44M0C0000000000000A1')).toThrow(/UNIQUE constraint failed: pin.user_id, pin.container_id/);
      expect(() => pin('01KF0E44M0P0000000000000A4', 'U1', '01KF0E44M0NOSUCHITEM000000')).toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      db.close();
    }
  });
});
