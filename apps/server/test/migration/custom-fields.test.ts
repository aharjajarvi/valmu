// Migration tests of task T-023 (C6; spec § 12.2, § 12.3): workspace migration 0015-custom-fields-and-links
// upgrades a database of the previous version with every existing value unchanged; the new tables
// enforce their rules in the database itself; the values of custom fields reach the search index
// through its triggers (D-053); and each new rule has an invariant whose test title is its text
// (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { SEED_CUSTOM_FIELDS, SEED_LINKS, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'custom-fields-and-links');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const TASK = '01KF0E44M0T0000000000000A1';
const NOTE = '01KF0E44M0N0000000000000A1';
const FIELD = '01KF0E44M0F0000000000000A1';
const NEW_IDS = ['custom-field-names', 'custom-field-types', 'custom-field-values', 'trash-custom-fields', 'resource-links'];
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-14 database with a project, a task and a log entry. */
function schema14(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 14, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  db.prepare(`INSERT INTO task (${COMMON_COLUMNS}, container_id, rank, title, status) VALUES (${COMMON(TASK)}, ?, 'i', 'Asennus "Ö"', 'todo')`).run(PROJECT);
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

describe('workspace migration 0015-custom-fields-and-links (T-023)', () => {
  it('is workspace migration 15, adds the custom_field, custom_field_value and resource_link tables, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(15);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-14 database: every existing value is unchanged; the tables are empty; the search triggers exist; the invariants hold', () => {
    const file = schema14();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 15 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 14, 15, []]);
      expect(readStoredState(r.db).version).toBe(15);
      const tables = listTables(r.db).map((t) => t.name);
      for (const t of ['custom_field', 'custom_field_value', 'resource_link']) {
        expect(tables, t).toContain(t);
        expect(r.db.prepare(`SELECT count(*) FROM ${t}`).pluck().get(), t).toBe(0);
      }
      expect(r.invariants.violations).toEqual([]);
      expect(checkInvariants({ kind: 'workspace', db: r.db }, INVARIANTS.filter((i) => [...NEW_IDS, 'search-index'].includes(i.id)))).toEqual({ checked: NEW_IDS.length + 1, violations: [] });
      const names = (type: string, table: string) =>
        r.db.prepare(`SELECT name FROM sqlite_schema WHERE type = ? AND tbl_name = ? AND sql IS NOT NULL ORDER BY name`).pluck().all(type, table);
      expect(names('index', 'custom_field_value')).toEqual(['custom_field_value_entity']);
      expect(names('index', 'resource_link')).toEqual(['resource_link_owner']);
      expect(names('trigger', 'custom_field_value')).toEqual(['search_custom_field_value_ad', 'search_custom_field_value_ai', 'search_custom_field_value_au']);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      expect(after.tables[table], table).toEqual(before.tables[table]);
    }
  });

  it('a value written with plain SQL reaches the search index, follows its changes and leaves it with its delete (D-053)', () => {
    const r = upgradeDatabase(schema14(), { kind: 'workspace', now, target: 15 });
    try {
      r.db.prepare(`INSERT INTO custom_field (${COMMON_COLUMNS}, name, applies_to_json, url_template, rank) VALUES (${COMMON(FIELD)}, 'Tavi', '["task"]', NULL, 'i')`).run();
      const value = '01KF0E44M0V0000000000000A1';
      r.db.prepare(`INSERT INTO custom_field_value (${COMMON_COLUMNS}, field_id, entity, entity_id, value) VALUES (${COMMON(value)}, ?, 'task', ?, 'NK 4711')`).run(FIELD, TASK);
      const doc = () => r.db.prepare("SELECT title, body, deleted FROM search_doc WHERE entity = 'custom_field_value' AND entity_id = ?").get(value);
      expect(doc()).toEqual({ title: null, body: 'NK 4711', deleted: 0 });
      r.db.prepare("UPDATE custom_field_value SET value = 'NK 4712', deleted_at = ? WHERE id = ?").run(NOW, value);
      expect(doc()).toEqual({ title: null, body: 'NK 4712', deleted: 1 });
      r.db.prepare('DELETE FROM custom_field_value WHERE id = ?').run(value);
      expect(doc()).toBeUndefined();
    } finally {
      r.db.close();
    }
  });

  it('the database refuses a bad field, value or link: names, item types, URL templates and URLs, kinds and targets, a second value of one field on one item, a value of no field', () => {
    const r = upgradeDatabase(schema14(), { kind: 'workspace', now, target: 15 });
    try {
      r.db.pragma('foreign_keys = ON');
      const field = (id: string, name: string, types: string, template: string | null) => () =>
        r.db.prepare(`INSERT INTO custom_field (${COMMON_COLUMNS}, name, applies_to_json, url_template, rank) VALUES (${COMMON(id)}, ?, ?, ?, 'i')`).run(name, types, template);
      field(FIELD, 'Tavi-kortti åäö', '["project","task"]', 'https://tavi.example/{value}')();
      for (const [n, name, types, template] of [
        ['A2', '', '["task"]', null],
        ['A3', ' Tavi', '["task"]', null],
        ['A4', 'x'.repeat(81), '["task"]', null],
        ['A5', 'ok', '[]', null],
        ['A6', 'ok', '{"task":1}', null],
        ['A7', 'ok', 'not json', null],
        ['A8', 'ok', '["project","area","task","note","meeting","task"]', null],
        ['A9', 'ok', '["task"]', 'https://tavi.example/'],
        ['B1', 'ok', '["task"]', 'javascript:alert({value})'],
        ['B2', 'ok', '["task"]', ''],
      ] as const) {
        expect(field(`01KF0E44M0F00000000000000${n}`.slice(-26), name, types, template), n).toThrow(/CHECK constraint failed/);
      }
      const value = (id: string, fieldId: string, entity: string, entityId: string, v: string) => () =>
        r.db.prepare(`INSERT INTO custom_field_value (${COMMON_COLUMNS}, field_id, entity, entity_id, value) VALUES (${COMMON(id)}, ?, ?, ?, ?)`).run(fieldId, entity, entityId, v);
      value('01KF0E44M0V0000000000000A1', FIELD, 'task', TASK, 'NK 4711/ä')();
      value('01KF0E44M0V0000000000000A2', FIELD, 'container', PROJECT, 'NK-1')();
      expect(value('01KF0E44M0V0000000000000A3', FIELD, 'task', TASK, 'toinen')).toThrow(/UNIQUE constraint failed/);
      expect(value('01KF0E44M0V0000000000000A4', FIELD, 'person', NOTE, 'x')).toThrow(/CHECK constraint failed/);
      expect(value('01KF0E44M0V0000000000000A5', FIELD, 'note', NOTE, '')).toThrow(/CHECK constraint failed/);
      expect(value('01KF0E44M0V0000000000000A6', FIELD, 'note', NOTE, ' x')).toThrow(/CHECK constraint failed/);
      expect(value('01KF0E44M0V0000000000000A7', '01KF0E44M0F0000000000000Z9', 'note', NOTE, 'x')).toThrow(/FOREIGN KEY constraint failed/);

      const link = (id: string, values: string) => () =>
        r.db.prepare(`INSERT INTO resource_link (${COMMON_COLUMNS}, owner_entity, owner_id, label, kind, url, file_root, path, rank) VALUES (${COMMON(id)}, ${values})`).run();
      link('01KF0E44M0L0000000000000A1', `'container', '${PROJECT}', 'Teams "Ö"', 'url', 'https://teams.example/x', NULL, NULL, 'i'`)();
      link('01KF0E44M0L0000000000000A2', `'note', '${NOTE}', 'Kansio', 'folder', NULL, 'onedrive', 'Projektit/Covec', 'k'`)();
      link('01KF0E44M0L0000000000000A3', `'container', '${PROJECT}', 'Tiedosto', 'file', NULL, 'onedrive', 'a/b.xlsx', 'm'`)();
      for (const [n, values] of [
        ['B1', `'task', '${TASK}', 'x', 'url', 'https://a.example/', NULL, NULL, 'i'`],
        ['B2', `'container', '${PROJECT}', '', 'url', 'https://a.example/', NULL, NULL, 'i'`],
        ['B3', `'container', '${PROJECT}', 'x', 'url', 'javascript:alert(1)', NULL, NULL, 'i'`],
        ['B4', `'container', '${PROJECT}', 'x', 'url', NULL, NULL, NULL, 'i'`],
        ['B5', `'container', '${PROJECT}', 'x', 'url', 'https://a.example/', 'onedrive', 'a', 'i'`],
        ['B6', `'container', '${PROJECT}', 'x', 'file', NULL, 'OneDrive', 'a', 'i'`],
        ['B7', `'container', '${PROJECT}', 'x', 'file', NULL, 'onedrive', NULL, 'i'`],
        ['B8', `'container', '${PROJECT}', 'x', 'folder', 'https://a.example/', 'onedrive', 'a', 'i'`],
        ['B9', `'container', '${PROJECT}', 'x', 'link', 'https://a.example/', NULL, NULL, 'i'`],
        ['C1', `'container', '${PROJECT}', 'x', 'url', 'https://a.example/', NULL, NULL, ''`],
      ] as const) {
        expect(link(`01KF0E44M0L00000000000000${n}`.slice(-26), values), n).toThrow(/CHECK constraint failed/);
      }
    } finally {
      r.db.close();
    }
  });
});

describe('data invariants of custom fields and links (spec § 12.3)', () => {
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
  const fieldId = (db: Db, name: string) => db.prepare('SELECT id FROM custom_field WHERE name = ?').pluck().get(name) as string;

  it('hold on the seeded data: fields of every kind, values on tasks, a project, a log entry and a meeting, a cleared value, a field and a link in the trash', () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    expect(db.prepare('SELECT name FROM custom_field WHERE deleted_at IS NULL ORDER BY rank').pluck().all()).toEqual([
      SEED_CUSTOM_FIELDS.tavi,
      SEED_CUSTOM_FIELDS.tuvo,
      SEED_CUSTOM_FIELDS.order,
      SEED_CUSTOM_FIELDS.archived,
    ]);
    expect(db.prepare('SELECT count(*) FROM custom_field_value WHERE deleted_at IS NULL').pluck().get()).toBe(7);
    expect(db.prepare('SELECT count(*) FROM custom_field_value WHERE deleted_at IS NOT NULL').pluck().get()).toBe(2);
    expect(db.prepare('SELECT label FROM resource_link WHERE deleted_at IS NULL ORDER BY owner_entity, rank').pluck().all()).toEqual([SEED_LINKS.teams, SEED_LINKS.folder, SEED_LINKS.file, SEED_LINKS.logUrl]);
    expect(db.prepare("SELECT count(*) FROM search_doc WHERE entity = 'custom_field_value'").pluck().get()).toBe(9);
    db.close();
    const state = openDataDirectory(dir, { now });
    try {
      for (const w of state.workspaces) expect(w.result?.invariants.violations, w.id).toEqual([]);
    } finally {
      state.close();
    }
  });

  it(`${text('custom-field-names')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const tavi = fieldId(db, SEED_CUSTOM_FIELDS.tavi);
    const tuvo = fieldId(db, SEED_CUSTOM_FIELDS.tuvo);
    db.prepare('UPDATE custom_field SET name = ? WHERE id = ?').run('TAVI-KORTTI', tuvo);
    // A field in the trash may share a name.
    db.prepare('UPDATE custom_field SET name = ? WHERE name = ?').run('tavi-kortti', SEED_CUSTOM_FIELDS.trashed);
    db.close();
    const ids = [tavi, tuvo].sort();
    expect(violations(dir, 'custom-field-names')).toEqual([`custom-field-names: custom fields ${ids[0]} and ${ids[1]} share the name ${ids[1] === tuvo ? 'TAVI-KORTTI' : SEED_CUSTOM_FIELDS.tavi}`]);
  });

  it(`${text('custom-field-types')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const tavi = fieldId(db, SEED_CUSTOM_FIELDS.tavi);
    const tuvo = fieldId(db, SEED_CUSTOM_FIELDS.tuvo);
    const order = fieldId(db, SEED_CUSTOM_FIELDS.order);
    // Out of order, an unknown type, and a template whose {value} went missing (written past the CHECKs).
    db.prepare(`UPDATE custom_field SET applies_to_json = '["task","project"]' WHERE id = ?`).run(tavi);
    db.prepare(`UPDATE custom_field SET applies_to_json = '["task","person"]' WHERE id = ?`).run(tuvo);
    db.pragma('ignore_check_constraints = ON');
    db.prepare(`UPDATE custom_field SET url_template = 'https://po.example/' WHERE id = ?`).run(order);
    db.close();
    expect(violations(dir, 'custom-field-types')).toEqual(
      [
        `custom-field-types: custom_field ${tavi}: its item types ["task","project"] are not a set of project, area, task, note, meeting in that order`,
        `custom-field-types: custom_field ${tuvo}: its item types ["task","person"] are not a set of project, area, task, note, meeting in that order`,
        `custom-field-types: custom_field ${order}: its URL template is not an http(s) address with {value}`,
      ].sort(),
    );
  });

  it(`${text('custom-field-values')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    db.pragma('foreign_keys = OFF');
    const onProject = db.prepare("SELECT id FROM custom_field_value WHERE entity = 'container' ORDER BY id LIMIT 1").pluck().get() as string;
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    db.prepare('UPDATE custom_field_value SET entity_id = ? WHERE id = ?').run(inbox, onProject);
    const onTask = db.prepare("SELECT id, entity_id FROM custom_field_value WHERE entity = 'task' AND deleted_at IS NULL ORDER BY id LIMIT 1").get() as { id: string; entity_id: string };
    db.prepare("UPDATE custom_field_value SET entity = 'meeting' WHERE id = ?").run(onTask.id);
    const orphan = db.prepare("SELECT id FROM custom_field_value WHERE entity = 'note'").pluck().get() as string;
    db.prepare("UPDATE custom_field_value SET field_id = '01KF0E44M0F0000000000000Z9' WHERE id = ?").run(orphan);
    db.close();
    expect(violations(dir, 'custom-field-values')).toEqual(
      [
        `custom-field-values: custom_field_value ${onProject}: no project or area ${inbox}`,
        `custom-field-values: custom_field_value ${onTask.id}: no meeting ${onTask.entity_id}`,
        `custom-field-values: custom_field_value ${orphan}: no custom field 01KF0E44M0F0000000000000Z9`,
      ].sort(),
    );
  });

  it(`${text('trash-custom-fields')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    // A file written without the cascade of the trash: the field is in the trash, its values live.
    const tavi = fieldId(db, SEED_CUSTOM_FIELDS.tavi);
    db.prepare('UPDATE custom_field SET deleted_at = ? WHERE id = ?').run(NOW, tavi);
    const values = db.prepare('SELECT id FROM custom_field_value WHERE field_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(tavi) as string[];
    db.close();
    expect(values.length).toBe(2);
    expect(violations(dir, 'trash-custom-fields')).toEqual(values.map((v) => `trash-custom-fields: custom_field_value ${v} is live and belongs to custom field ${tavi}, which is in the trash`));
  });

  it(`${text('resource-links')}`, () => {
    const { dir, file } = seeded();
    const db = openDatabase(file);
    const id = (label: string) => db.prepare('SELECT id FROM resource_link WHERE label = ?').pluck().get(label) as string;
    const ids = { teams: id(SEED_LINKS.teams), log: id(SEED_LINKS.logUrl), folder: id(SEED_LINKS.folder), trashed: id(SEED_LINKS.trashed) };
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    const logOwner = db.prepare('SELECT owner_id FROM resource_link WHERE id = ?').pluck().get(ids.log) as string;
    // The Inbox has no links; a note's ID named as a meeting; a path that leaves its root; a URL without a host.
    db.prepare('UPDATE resource_link SET owner_id = ? WHERE id = ?').run(inbox, ids.teams);
    db.prepare("UPDATE resource_link SET owner_entity = 'meeting' WHERE id = ?").run(ids.log);
    db.pragma('ignore_check_constraints = ON');
    db.prepare("UPDATE resource_link SET path = '../salaiset' WHERE id = ?").run(ids.folder);
    db.prepare("UPDATE resource_link SET url = 'https://' WHERE id = ?").run(ids.trashed);
    db.close();
    expect(violations(dir, 'resource-links')).toEqual(
      [
        `resource-links: resource_link ${ids.teams} belongs to project or area ${inbox}, which does not exist`,
        `resource-links: resource_link ${ids.log} belongs to meeting ${logOwner}, which does not exist`,
        `resource-links: resource_link ${ids.folder}: its path is not a path relative to its file root, with /`,
        `resource-links: resource_link ${ids.trashed}: its URL is not an http(s) address`,
      ].sort(),
    );
  });
});
