// Migration test of task T-066 (C5; spec § 12.2, § 12.3): workspace migration
// 0018-meeting-guests-and-location keeps every meeting and series with its attendees, without a
// free-text attendee or a location; the columns enforce their rules; the new rule has an invariant
// whose test title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, openDatabase, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'meeting-guests-and-location');
const RULE = INVARIANTS.find((i) => i.id === 'meeting-guests');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PERSON = '01KF0E44M0P0000000000000A1';
const SERIES = '01KF0E44M0S0000000000000A1';
const MEETING = '01KF0E44M0M0000000000000A1';
const SINGLE = '01KF0E44M0M0000000000000A2';

/** A schema-17 database with a person, a series and two meetings, both with an attendee. */
function schema17(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 17, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO person (${COMMON_COLUMNS}, name) VALUES (${COMMON(PERSON)}, 'Åsa Öhman')`).run();
  db.prepare(`INSERT INTO meeting_series (${COMMON_COLUMNS}, name, default_attendee_ids_json) VALUES (${COMMON(SERIES)}, 'Tilannekatsaus', '["${PERSON}"]')`).run();
  const meeting = db.prepare(`INSERT INTO meeting (${COMMON_COLUMNS}, series_id, date, title, body_md, attendee_ids_json) VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, '2026-01-15', ?, 'Muistio "Ö"', '["${PERSON}"]')`);
  meeting.run(MEETING, SERIES, 'Tilannekatsaus');
  meeting.run(SINGLE, null, 'Aloituspalaveri 🙂');
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, NULL, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'person', PERSON);
  audit.run('01KF0E44M0Q0000000000000A2', 'meeting_series', SERIES);
  audit.run('01KF0E44M0Q0000000000000A3', 'meeting', MEETING);
  audit.run('01KF0E44M0Q0000000000000A4', 'meeting', SINGLE);
  db.close();
  return file;
}

const upgraded = () => upgradeDatabase(schema17(), { kind: 'workspace', now, target: 18 }).db;

describe('workspace migration 0018-meeting-guests-and-location (T-066)', () => {
  it('is workspace migration 18 and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(18);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('C5: upgrades a schema-17 database: every meeting and series keeps its attendees, and has no free-text attendee and no location', () => {
    const file = schema17();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 18 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 17, 18, []]);
      expect(r.db.prepare('SELECT attendee_ids_json, guest_names_json, location FROM meeting').all()).toEqual(
        [1, 2].map(() => ({ attendee_ids_json: `["${PERSON}"]`, guest_names_json: '[]', location: null })),
      );
      expect(r.db.prepare('SELECT default_attendee_ids_json, default_location FROM meeting_series').all()).toEqual([{ default_attendee_ids_json: `["${PERSON}"]`, default_location: null }]);
      expect(r.invariants.violations).toEqual([]);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const [name, table] of Object.entries(before.tables)) {
      if (name === 'schema_migration') continue;
      expect((after.tables[name]?.rows ?? []).map((row) => row.slice(0, table.columns.length)), name).toEqual(table.rows);
    }
  });

  it('the columns enforce their rules: a JSON array of names, a location of 1-200 characters or none', () => {
    const db = upgraded();
    try {
      const set = (sql: string) => () => db.prepare(`UPDATE ${sql}`).run();
      set(`meeting SET guest_names_json = '["Vieras"]', location = 'Teams'`)();
      set(`meeting_series SET default_location = '${'ä'.repeat(200)}'`)();
      for (const bad of [`meeting SET guest_names_json = 'Vieras'`, `meeting SET guest_names_json = '{}'`, `meeting SET location = ''`, `meeting SET location = '${'x'.repeat(201)}'`, `meeting_series SET default_location = ''`]) {
        expect(set(bad), bad).toThrow(/CHECK constraint failed/);
      }
      expect(set('meeting SET guest_names_json = NULL')).toThrow(/NOT NULL constraint failed/);
    } finally {
      db.close();
    }
  });

  it(RULE?.text ?? 'meeting-guests', () => {
    const db = upgraded();
    const check = (names: string) => {
      db.prepare('UPDATE meeting SET guest_names_json = ? WHERE id = ?').run(names, MEETING);
      return checkInvariants({ kind: 'workspace', db }, RULE ? [RULE] : []).violations.map((v) => v.problem);
    };
    const line = `meeting ${MEETING}: a free-text attendee is not a name on one line`;
    try {
      expect(check('[]')).toEqual([]);
      expect(check('["Vieras Å 🙂","Toinen"]')).toEqual([]);
      for (const bad of ['[1]', '[""]', '[" Vieras"]', '["a\\nb"]', `["${'x'.repeat(201)}"]`]) expect(check(bad), bad).toEqual([line]);
      expect(check('["Åke","ÅKE"]')).toEqual([`meeting ${MEETING}: a free-text attendee is named twice`]);
      db.pragma('ignore_check_constraints = ON');
      expect(check('Vieras')).toEqual([`meeting ${MEETING}: free-text attendees are not a JSON array`]);
    } finally {
      db.close();
    }
  });
});
