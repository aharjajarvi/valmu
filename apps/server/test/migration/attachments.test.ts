// Migration tests of task T-016 (C7; spec § 12.2, § 12.3): workspace migration 0010-attachments and
// instance migration 0003-file-roots upgrade a database of the previous version with every existing
// value unchanged; the new tables enforce their rules in the database itself; and each new rule has
// an invariant whose test title is its text (spec § 12.8).
import { renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { SEED_ATTACHMENTS, SEED_PNG, seedDataDirectory } from '@valmu/testkit';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const WORKSPACE_MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'attachments');
const INSTANCE_MIGRATION = MIGRATIONS.instance.find((m) => m.name === 'file-roots');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const NOTE = '01KF0E44M0N0000000000000A1';
const SHA = createHash('sha256').update(SEED_PNG).digest('hex');
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-9 database with a project and a log entry. */
function schema9(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 9, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, type, date, title, body_md) VALUES (${COMMON(NOTE)}, ?, 'log', '2026-01-15', 'Loki "Ö"', ?)`).run(
    PROJECT,
    'Kuvakaappaus: ![kuva.png](attachment:01KF0E44M0A0000000000000A1)',
  );
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A2', 'note', NOTE, PROJECT);
  db.close();
  return file;
}

describe('workspace migration 0010-attachments (T-016)', () => {
  it('is workspace migration 10, adds the attachment table, and declares no change to existing content', () => {
    expect(WORKSPACE_MIGRATION?.version).toBe(10);
    expect(WORKSPACE_MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-9 database: every existing value is unchanged (a text that names an attachment included); the table is empty; the invariants hold', () => {
    const file = schema9();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 10 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 9, 10, []]);
      expect(readStoredState(r.db).version).toBe(10);
      expect(listTables(r.db).map((t) => t.name)).toContain('attachment');
      expect(r.db.prepare('SELECT count(*) FROM attachment').pluck().get()).toBe(0);
      expect(r.invariants.violations).toEqual([]);
      const ids = ['attachment-owners', 'trash-attachments'];
      expect(checkInvariants({ kind: 'workspace', db: r.db }, INVARIANTS.filter((i) => ids.includes(i.id)))).toEqual({ checked: ids.length, violations: [] });
      const indexes = r.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'attachment' AND sql IS NOT NULL ORDER BY name").pluck().all();
      expect(indexes).toEqual(['attachment_owner', 'attachment_sha256']);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      expect(after.tables[table], table).toEqual(before.tables[table]);
    }
  });

  it('the database refuses an unknown owner or storage, a bad hash, a copy without a hash, a reference without a root or path, a bad root name and a negative size', () => {
    const r = upgradeDatabase(schema9(), { kind: 'workspace', now, target: 10 });
    try {
      const insert = (id: string, values: string) => () =>
        r.db.prepare(`INSERT INTO attachment (${COMMON_COLUMNS}, owner_entity, owner_id, filename, mime, size, sha256, storage, file_root, path) VALUES (${COMMON(id)}, ${values})`).run();
      insert('01KF0E44M0A0000000000000A1', `'note', '${NOTE}', 'kuva.png', 'image/png', 70, '${SHA}', 'copy', NULL, NULL`)();
      insert('01KF0E44M0A0000000000000A2', `'container', '${PROJECT}', 'kaavio.pdf', 'application/pdf', 10, NULL, 'reference', 'onedrive', 'Projektit/kaavio.pdf'`)();
      for (const [n, values] of [
        ['A3', `'person', '${NOTE}', 'x', 'text/plain', 1, '${SHA}', 'copy', NULL, NULL`],
        ['A4', `'note', '${NOTE}', 'x', 'text/plain', 1, '${SHA}', 'link', NULL, NULL`],
        ['A5', `'note', '${NOTE}', 'x', 'text/plain', 1, '${SHA.toUpperCase()}', 'copy', NULL, NULL`],
        ['A6', `'note', '${NOTE}', 'x', 'text/plain', 1, 'abc', 'copy', NULL, NULL`],
        ['A7', `'note', '${NOTE}', 'x', 'text/plain', 1, NULL, 'copy', NULL, NULL`],
        ['A8', `'note', '${NOTE}', 'x', 'text/plain', 1, '${SHA}', 'copy', 'onedrive', 'a.txt'`],
        ['A9', `'note', '${NOTE}', 'x', 'text/plain', 1, NULL, 'reference', NULL, 'a.txt'`],
        ['B1', `'note', '${NOTE}', 'x', 'text/plain', 1, NULL, 'reference', 'onedrive', NULL`],
        ['B2', `'note', '${NOTE}', 'x', 'text/plain', 1, NULL, 'reference', 'One Drive', 'a.txt'`],
        ['B3', `'note', '${NOTE}', 'x', 'text/plain', -1, '${SHA}', 'copy', NULL, NULL`],
        ['B4', `'note', '${NOTE}', '', 'text/plain', 1, '${SHA}', 'copy', NULL, NULL`],
        ['B5', `'note', '${NOTE}', 'x', 'text/plain', 1, '${SHA}', 'reference', 'onedrive', 'a.txt'`],
      ] as const) {
        expect(insert(`01KF0E44M0A00000000000000${n}`.slice(-26), values), n).toThrow(/CHECK constraint failed/);
      }
    } finally {
      r.db.close();
    }
  });
});

describe('instance migration 0003-file-roots (T-016)', () => {
  it('is instance migration 3 and declares no change to existing content', () => {
    expect(INSTANCE_MIGRATION?.version).toBe(3);
    expect(INSTANCE_MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-2 instance database: users, registry, memberships and settings unchanged; file_root exists, is empty and keeps its rules', () => {
    const file = path.join(tempDir(), 'instance.db');
    const v2 = upgradeDatabase(file, { kind: 'instance', now, target: 2 });
    v2.db.exec(`INSERT INTO user (id, name, created_at) VALUES ('U1', 'Åsa Öhman', '${NOW}');
      INSERT INTO workspace (id, dir, registered_at) VALUES ('W1', 'W1', '${NOW}');
      INSERT INTO membership (user_id, workspace_id, role) VALUES ('U1', 'W1', 'owner');
      INSERT INTO instance_settings (id, local_user_id, created_at) VALUES (1, 'U1', '${NOW}');
      INSERT INTO user_setting (user_id, language, theme, key_bindings_json, updated_at) VALUES ('U1', 'fi', 'dark', '{}', '${NOW}');`);
    v2.db.close();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'instance', now, target: 3 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 2, 3, []]);
      expect(listTables(r.db).map((t) => t.name)).toContain('file_root');
      expect(r.db.prepare('SELECT count(*) FROM file_root').pluck().get()).toBe(0);
      r.db.pragma('foreign_keys = ON');
      const root = (workspace: string, name: string, p: string) => () =>
        r.db.prepare('INSERT INTO file_root (workspace_id, name, path, updated_at) VALUES (?, ?, ?, ?)').run(workspace, name, p, NOW);
      root('W1', 'onedrive', 'C:\\Users\\Åsa\\OneDrive')();
      expect(root('W1', 'onedrive', '/mnt/onedrive')).toThrow(/UNIQUE constraint failed|PRIMARY KEY/);
      expect(root('W1', 'OneDrive', '/x')).toThrow(/CHECK constraint failed/);
      expect(root('W1', 'a/b', '/x')).toThrow(/CHECK constraint failed/);
      expect(root('W1', 'x', '')).toThrow(/CHECK constraint failed/);
      expect(root('W9', 'x', '/x')).toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const t of ['user', 'workspace', 'membership', 'instance_settings', 'user_setting']) expect(after.tables[t], t).toEqual(before.tables[t]);
  });
});

describe('data invariants of attachments (spec § 12.3)', () => {
  function seededWorkspace() {
    const dir = tempDir();
    const seed = seedDataDirectory(dir, { seed: 1, clock: NOW });
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    return { dir, wdir: w.dir, file: path.join(dir, w.dir, 'data.db') };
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
  const attachmentId = (db: Db, filename: string) => db.prepare('SELECT id FROM attachment WHERE filename = ?').pluck().get(filename) as string;

  it('hold on the seeded data: copies on a log entry, a task and a project (one file for two rows), references, a copy in the trash', () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    expect(db.prepare("SELECT count(*) FROM attachment WHERE sha256 = ?").pluck().get(SHA)).toBe(3);
    expect(db.prepare("SELECT count(*) FROM attachment WHERE storage = 'reference'").pluck().get()).toBe(2);
    db.close();
    const state = openDataDirectory(dir, { now });
    try {
      for (const w of state.workspaces) expect(w.result?.invariants.violations, w.id).toEqual([]);
      // The file invariant ran: it needs the workspace folder, which the start passes.
      expect(state.workspaces[0]?.result?.invariants.checked).toBe(INVARIANTS.filter((i) => i.appliesTo.includes('workspace')).length);
    } finally {
      state.close();
    }
  });

  it(`${text('attachment-files')}`, () => {
    const { dir, wdir, file } = seededWorkspace();
    const db = openDatabase(file);
    const csv = db.prepare('SELECT id, sha256 FROM attachment WHERE filename = ?').get(SEED_ATTACHMENTS.csv) as { id: string; sha256: string };
    const pngRows = (db.prepare('SELECT id FROM attachment WHERE sha256 = ? ORDER BY id').pluck().all(SHA) as string[]).sort();
    const diagram = attachmentId(db, SEED_ATTACHMENTS.diagram);
    db.prepare('UPDATE attachment SET size = 71 WHERE id = ?').run(diagram);
    db.close();
    const files = path.join(dir, wdir, 'files');
    // The CSV file is gone; the PNG file's content changed.
    rmSync(path.join(files, csv.sha256));
    writeFileSync(path.join(files, SHA), 'muutettu');
    const changed = createHash('sha256').update('muutettu').digest('hex');
    expect(violations(dir, 'attachment-files')).toEqual(
      [`attachment-files: attachment ${csv.id}: no file ${csv.sha256} in the attachment folder`, ...pngRows.map((id) => `attachment-files: attachment ${id}: the file ${SHA} has the sha256 ${changed}`)].sort(),
    );
    // With the right content back, only the wrong size of one row is left.
    writeFileSync(path.join(files, SHA), SEED_PNG);
    writeFileSync(path.join(files, csv.sha256), 'Akseli;Arvo\nX;10,5\nY;"Ö"\n');
    expect(violations(dir, 'attachment-files')).toEqual([`attachment-files: attachment ${diagram}: size 71, but the file has ${SEED_PNG.length} bytes`]);
  });

  it(`${text('attachment-files')}: a file reached through a junction to another folder does not count`, () => {
    const { dir, wdir } = seededWorkspace();
    const files = path.join(dir, wdir, 'files');
    const moved = path.join(dir, 'muualla');
    renameSync(files, moved);
    // The same files, but the attachment folder is now a link to them.
    symlinkSync(moved, files, 'junction');
    const found = violations(dir, 'attachment-files');
    expect(found.length).toBeGreaterThan(0);
    for (const v of found) expect(v).toMatch(/no file [0-9a-f]{64} in the attachment folder/);
  });

  it(`${text('attachment-owners')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    db.pragma('foreign_keys = OFF');
    const csv = attachmentId(db, SEED_ATTACHMENTS.csv);
    db.prepare("UPDATE attachment SET owner_entity = 'task' WHERE id = ?").run(csv);
    const owner = db.prepare('SELECT owner_id FROM attachment WHERE id = ?').pluck().get(csv) as string;
    db.close();
    expect(violations(dir, 'attachment-owners')).toEqual([`attachment-owners: attachment ${csv} belongs to task ${owner}, which does not exist`]);
  });

  it(`${text('trash-attachments')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    // A file written without the cascade of the trash: the log entry and the task are in the trash, their attachments live.
    const screenshot = db.prepare('SELECT id, owner_id FROM attachment WHERE filename = ?').get(SEED_ATTACHMENTS.screenshot) as { id: string; owner_id: string };
    const diagram = db.prepare('SELECT id, owner_id FROM attachment WHERE filename = ?').get(SEED_ATTACHMENTS.diagram) as { id: string; owner_id: string };
    db.prepare('UPDATE note SET deleted_at = ? WHERE id = ?').run(NOW, screenshot.owner_id);
    db.prepare('UPDATE task SET deleted_at = ? WHERE id = ?').run(NOW, diagram.owner_id);
    db.close();
    expect(violations(dir, 'trash-attachments')).toEqual(
      [
        `trash-attachments: attachment ${screenshot.id} is live and belongs to note ${screenshot.owner_id}, which is in the trash`,
        `trash-attachments: attachment ${diagram.id} is live and belongs to task ${diagram.owner_id}, which is in the trash`,
      ].sort(),
    );
  });
});
