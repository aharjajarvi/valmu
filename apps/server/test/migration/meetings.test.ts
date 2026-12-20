// Migration test of workspace migration 0009-meetings-and-agenda (task T-017 C6; spec § 12.2, § 12.3):
// a schema-8 database with a project, a note and its link rows upgrades with every existing value
// unchanged (the rebuilt `link` table included); the new tables enforce their rules in the database
// itself; and each new rule has an invariant whose test title is its text (spec § 12.8).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { SEED_ITEMS, SEED_MEETINGS, SEED_PEOPLE, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, listTables, openDatabase, openDataDirectory, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const MIGRATION = MIGRATIONS.workspace.find((m) => m.name === 'meetings-and-agenda');
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const COMMON = (id: string) => `'${id}', '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL`;
const PROJECT = '01KF0E44M0C0000000000000A1';
const NOTE = '01KF0E44M0N0000000000000A1';
const LINK = '01KF0E44M0K0000000000000A1';
const SERIES = '01KF0E44M0S0000000000000A1';
const MEETING = '01KF0E44M0M0000000000000A1';
const TOPIC = '01KF0E44M0T0000000000000A1';
const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

/** A schema-8 database with a project, a note that links to it, and the link row. */
function schema8(): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 8, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind, name, rank, status) VALUES (${COMMON(PROJECT)}, 'project', 'Covec åäö', 'i', 'active')`).run();
  db.prepare(`INSERT INTO note (${COMMON_COLUMNS}, container_id, type, title, body_md) VALUES (${COMMON(NOTE)}, ?, 'note', 'Muistio "Ö"', ?)`).run(
    PROJECT,
    `Katso [[project:${PROJECT}|Covec åäö]].`,
  );
  db.prepare(`INSERT INTO link (${COMMON_COLUMNS}, from_entity, from_id, to_entity, to_id) VALUES (${COMMON(LINK)}, 'note', ?, 'container', ?)`).run(NOTE, PROJECT);
  const audit = db.prepare(
    `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, '${NOW}', 'U1', '${NOW}', 'U1', 1, NULL, ?, ?, ?, 1, 'U1', NULL, '${NOW}', '${NOW}', 'create', '{}', 'create')`,
  );
  audit.run('01KF0E44M0Q0000000000000A1', 'container', PROJECT, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A2', 'note', NOTE, PROJECT);
  audit.run('01KF0E44M0Q0000000000000A3', 'link', LINK, null);
  db.close();
  return file;
}

function migrated(): ReturnType<typeof upgradeDatabase> {
  const r = upgradeDatabase(schema8(), { kind: 'workspace', now, target: 9 });
  expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 8, 9, []]);
  return r;
}

describe('workspace migration 0009-meetings-and-agenda (T-017)', () => {
  it('is workspace migration 9, adds the meeting tables, rebuilds link, and declares no change to existing content', () => {
    expect(MIGRATION?.version).toBe(9);
    expect(MIGRATION?.changes).toBeUndefined();
  });

  it('upgrades a schema-8 database: every existing value is unchanged, the link rows included; the new tables are empty; the invariants hold', () => {
    const file = schema8();
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 9 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 8, 9, []]);
      expect(readStoredState(r.db).version).toBe(9);
      expect(listTables(r.db).map((t) => t.name)).toEqual(expect.arrayContaining(['meeting_series', 'meeting', 'agenda_topic', 'agenda_topic_outcome', 'decision', 'link']));
      for (const table of ['meeting_series', 'meeting', 'agenda_topic', 'agenda_topic_outcome', 'decision']) {
        expect(r.db.prepare(`SELECT count(*) FROM ${table}`).pluck().get(), table).toBe(0);
      }
      expect(r.invariants.violations).toEqual([]);
      const ids = ['meeting-outcomes', 'agenda-topics', 'meeting-attendees', 'meeting-containers', 'trash-meetings', 'entity-links', 'link-rows', 'task-source'];
      expect(checkInvariants({ kind: 'workspace', db: r.db }, INVARIANTS.filter((i) => ids.includes(i.id)))).toEqual({ checked: ids.length, violations: [] });
      const indexes = r.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'link' AND sql IS NOT NULL ORDER BY name").pluck().all();
      expect(indexes).toEqual(['link_to']);
    } finally {
      r.db.close();
    }
    const after = dumpFile(file);
    for (const table of Object.keys(before.tables)) {
      if (table === 'schema_migration') continue;
      expect(after.tables[table], table).toEqual(before.tables[table]);
    }
  });

  it('the database refuses an outcome twice, an unknown outcome or state, a missing topic or meeting, a meeting in a container and a folder, attendees that are no array, and a link from another table', () => {
    const r = migrated();
    try {
      const db = r.db;
      db.pragma('foreign_keys = ON');
      const run = (sql: string, ...params: unknown[]) => () => db.prepare(sql).run(...params);
      run(`INSERT INTO meeting_series (${COMMON_COLUMNS}, name) VALUES (${COMMON(SERIES)}, 'Tilannekatsaus')`)();
      expect(run(`INSERT INTO meeting_series (${COMMON_COLUMNS}, name, default_attendee_ids_json) VALUES (${COMMON('01KF0E44M0S0000000000000A2')}, 'X', '{}')`)).toThrow(
        /CHECK constraint failed/,
      );
      const meeting = (id: string, values: string) => run(`INSERT INTO meeting (${COMMON_COLUMNS}, series_id, container_id, folder_id, date, title, body_md, attendee_ids_json) VALUES (${COMMON(id)}, ${values})`);
      meeting(MEETING, `'${SERIES}', '${PROJECT}', NULL, '2026-01-15', 'Palaveri', '', '[]'`)();
      expect(meeting('01KF0E44M0M0000000000000A2', `'${SERIES}', NULL, NULL, '15.1.2026', 'Palaveri', '', '[]'`)).toThrow(/CHECK constraint failed/);
      expect(meeting('01KF0E44M0M0000000000000A3', `'${SERIES}', NULL, NULL, '2026-01-15', '', '', '[]'`)).toThrow(/CHECK constraint failed/);
      expect(meeting('01KF0E44M0M0000000000000A4', `'${SERIES}', NULL, NULL, '2026-01-15', 'X', '', 'nope'`)).toThrow(/CHECK constraint failed/);
      expect(meeting('01KF0E44M0M0000000000000A5', `'01KF0E44M0ZZZZZZZZZZZZZZZZ', NULL, NULL, '2026-01-15', 'X', '', '[]'`)).toThrow(/FOREIGN KEY constraint failed/);
      const folder = '01KF0E44M0F0000000000000A1';
      run(`INSERT INTO folder (${COMMON_COLUMNS}, name, rank) VALUES (${COMMON(folder)}, 'Kansio', 'a')`)();
      expect(meeting('01KF0E44M0M0000000000000A6', `'${SERIES}', '${PROJECT}', '${folder}', '2026-01-15', 'X', '', '[]'`)).toThrow(/CHECK constraint failed/);
      const topic = (id: string, state: string) => run(`INSERT INTO agenda_topic (${COMMON_COLUMNS}, series_id, text, state, rank) VALUES (${COMMON(id)}, '${SERIES}', 'Aihe', '${state}', 'a')`);
      topic(TOPIC, 'queued')();
      expect(topic('01KF0E44M0T0000000000000A2', 'open')).toThrow(/CHECK constraint failed/);
      const outcome = (id: string, topicId: string, meetingId: string, value: string) =>
        run(`INSERT INTO agenda_topic_outcome (${COMMON_COLUMNS}, topic_id, meeting_id, outcome) VALUES (${COMMON(id)}, ?, ?, ?)`, topicId, meetingId, value);
      outcome('01KF0E44M0R0000000000000A1', TOPIC, MEETING, 'carried')();
      expect(outcome('01KF0E44M0R0000000000000A2', TOPIC, MEETING, 'discussed')).toThrow(/UNIQUE constraint failed/);
      expect(outcome('01KF0E44M0R0000000000000A3', TOPIC, MEETING, 'skipped')).toThrow(/CHECK constraint failed/);
      expect(outcome('01KF0E44M0R0000000000000A4', '01KF0E44M0ZZZZZZZZZZZZZZZZ', MEETING, 'carried')).toThrow(/FOREIGN KEY constraint failed/);
      expect(run(`INSERT INTO decision (${COMMON_COLUMNS}, meeting_id, text) VALUES (${COMMON('01KF0E44M0D0000000000000A1')}, '01KF0E44M0ZZZZZZZZZZZZZZZZ', 'Päätös')`)).toThrow(
        /FOREIGN KEY constraint failed/,
      );
      const link = (id: string, from: string) =>
        run(`INSERT INTO link (${COMMON_COLUMNS}, from_entity, from_id, to_entity, to_id) VALUES (${COMMON(id)}, ?, ?, 'container', ?)`, from, MEETING, PROJECT);
      link('01KF0E44M0K0000000000000B1', 'meeting')();
      expect(link('01KF0E44M0K0000000000000B2', 'decision')).toThrow(/CHECK constraint failed/);
    } finally {
      r.db.close();
    }
  });
});

describe('data invariants of meetings (spec § 12.3)', () => {
  function seededWorkspace() {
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
  const topicId = (db: Db, text: string) => db.prepare('SELECT id FROM agenda_topic WHERE text = ?').pluck().get(text) as string;
  const meetingOn = (db: Db, date: string) => db.prepare('SELECT id FROM meeting WHERE date = ?').pluck().get(date) as string;

  it('hold on the seeded data, which has a topic carried over in two meetings and discussed in the third, a topic in the trash, notes with links and a decision', () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const carried = topicId(db, SEED_MEETINGS.carriedTwice);
    const outcomes = db
      .prepare('SELECT m.date, o.outcome FROM agenda_topic_outcome o JOIN meeting m ON m.id = o.meeting_id WHERE o.topic_id = ? AND o.deleted_at IS NULL ORDER BY m.date')
      .all(carried);
    expect(outcomes).toEqual([
      { date: '2026-01-01', outcome: 'carried' },
      { date: '2026-01-08', outcome: 'carried' },
      { date: '2026-01-15', outcome: 'discussed' },
    ]);
    expect(db.prepare('SELECT count(*) FROM link WHERE from_entity = ? AND deleted_at IS NULL').pluck().get('meeting')).toBe(2);
    db.close();
    const state = openDataDirectory(dir, { now });
    try {
      for (const w of state.workspaces) expect(w.result?.invariants.violations, w.id).toEqual([]);
    } finally {
      state.close();
    }
  });

  it(`${text('meeting-outcomes')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    db.pragma('foreign_keys = OFF');
    const outcome = db.prepare('SELECT id FROM agenda_topic_outcome WHERE topic_id = ? ORDER BY id LIMIT 1').pluck().get(topicId(db, SEED_MEETINGS.discussedFirst)) as string;
    // A topic of the other series.
    const other = topicId(db, SEED_MEETINGS.otherTopic);
    db.prepare('UPDATE agenda_topic_outcome SET topic_id = ? WHERE id = ?').run(other, outcome);
    const series = db.prepare('SELECT series_id FROM agenda_topic WHERE id = ?').pluck().get(other) as string;
    const meeting = db.prepare('SELECT meeting_id FROM agenda_topic_outcome WHERE id = ?').pluck().get(outcome) as string;
    const meetingSeries = db.prepare('SELECT series_id FROM meeting WHERE id = ?').pluck().get(meeting) as string;
    db.close();
    expect(violations(dir, 'meeting-outcomes')).toEqual([`meeting-outcomes: agenda_topic_outcome ${outcome}: topic ${other} is in series ${series}, meeting ${meeting} in ${meetingSeries}`]);
  });

  it(`${text('agenda-topics')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const closed = topicId(db, SEED_MEETINGS.carriedTwice);
    const queued = topicId(db, SEED_MEETINGS.queued);
    // A discussed topic still queued, and a closed topic without a discussed outcome.
    db.prepare("UPDATE agenda_topic SET state = 'queued' WHERE id = ?").run(closed);
    db.prepare("UPDATE agenda_topic SET state = 'closed' WHERE id = ?").run(queued);
    db.close();
    expect(violations(dir, 'agenda-topics')).toEqual(
      [`agenda-topics: agenda_topic ${closed} is queued but has a live discussed outcome`, `agenda-topics: agenda_topic ${queued} is closed but has no live discussed outcome`].sort(),
    );
  });

  it(`${text('meeting-attendees')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const meeting = meetingOn(db, '2026-01-01');
    const second = meetingOn(db, '2026-01-08');
    const series = db.prepare('SELECT id FROM meeting_series WHERE name = ?').pluck().get(SEED_MEETINGS.series) as string;
    const me = db.prepare('SELECT id FROM person WHERE name = ?').pluck().get(SEED_PEOPLE.me) as string;
    db.prepare('UPDATE meeting SET attendee_ids_json = ? WHERE id = ?').run(JSON.stringify([me, me]), meeting);
    db.prepare('UPDATE meeting SET attendee_ids_json = ? WHERE id = ?').run(JSON.stringify(['01KF0E44M0ZZZZZZZZZZZZZZZZ']), second);
    db.prepare('UPDATE meeting_series SET default_attendee_ids_json = ? WHERE id = ?').run('[1]', series);
    db.close();
    expect(violations(dir, 'meeting-attendees')).toEqual(
      [
        `meeting-attendees: meeting ${meeting}: an attendee is named twice`,
        `meeting-attendees: meeting ${second}: attendee 01KF0E44M0ZZZZZZZZZZZZZZZZ is not a person of the workspace`,
        `meeting-attendees: meeting_series ${series}: attendees are not a JSON array of IDs`,
      ].sort(),
    );
  });

  it(`${text('meeting-containers')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    const meeting = meetingOn(db, '2026-01-15');
    const decision = db.prepare('SELECT id FROM decision WHERE text = ?').pluck().get(SEED_MEETINGS.decision) as string;
    db.prepare('UPDATE meeting SET container_id = ? WHERE id = ?').run(inbox, meeting);
    db.prepare('UPDATE decision SET container_id = ? WHERE id = ?').run(inbox, decision);
    db.close();
    expect(violations(dir, 'meeting-containers')).toEqual(
      [`meeting-containers: meeting ${meeting} is linked to the Inbox ${inbox}`, `meeting-containers: decision ${decision} is linked to the Inbox ${inbox}`].sort(),
    );
  });

  it(`${text('trash-meetings')}`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    // Files written without the cascade of the trash: a series, a meeting and a project in the trash with their rows live.
    const series = db.prepare('SELECT id FROM meeting_series WHERE name = ?').pluck().get(SEED_MEETINGS.otherSeries) as string;
    const topic = topicId(db, SEED_MEETINGS.otherTopic);
    db.prepare('UPDATE meeting_series SET deleted_at = ? WHERE id = ?').run(NOW, series);
    const meeting = meetingOn(db, '2026-01-15');
    db.prepare('UPDATE meeting SET deleted_at = ? WHERE id = ?').run(NOW, meeting);
    const outcomes = db.prepare('SELECT id FROM agenda_topic_outcome WHERE meeting_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(meeting) as string[];
    const decision = db.prepare('SELECT id FROM decision WHERE meeting_id = ?').pluck().get(meeting) as string;
    const heating = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.heating) as string;
    const older = meetingOn(db, '2026-01-08');
    db.prepare('UPDATE meeting SET container_id = ? WHERE id = ?').run(heating, older);
    db.prepare('UPDATE container SET deleted_at = ? WHERE id = ?').run(NOW, heating);
    db.prepare('UPDATE task SET deleted_at = ? WHERE container_id = ?').run(NOW, heating);
    db.close();
    expect(outcomes.length).toBe(2);
    expect(violations(dir, 'trash-meetings')).toEqual(
      [
        `trash-meetings: agenda_topic ${topic} is live and points to ${series}, which is in the trash`,
        ...outcomes.map((o) => `trash-meetings: agenda_topic_outcome ${o} is live and points to ${meeting}, which is in the trash`),
        `trash-meetings: decision ${decision} is live and points to ${meeting}, which is in the trash`,
        `trash-meetings: meeting ${older} is live and points to ${heating}, which is in the trash`,
      ].sort(),
    );
  });

  it(`${text('link-rows')}: also the notes of a meeting`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const meeting = meetingOn(db, '2026-01-15');
    const rows = db.prepare('SELECT to_id FROM link WHERE from_id = ? AND deleted_at IS NULL ORDER BY to_id').pluck().all(meeting) as string[];
    db.prepare('UPDATE link SET deleted_at = ? WHERE from_id = ?').run(NOW, meeting);
    db.close();
    expect(rows.length).toBe(2);
    expect(violations(dir, 'link-rows')).toEqual(rows.map((to) => `link-rows: meeting ${meeting} links to ${to} in its text but has no live link row`).sort());
  });

  it(`${text('entity-links')}: also the notes of a meeting`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const meeting = meetingOn(db, '2026-01-01');
    db.prepare('UPDATE meeting SET body_md = ? WHERE id = ?').run('[[task:01KF0E44M0ZZZZZZZZZZZZZZZZ|Ei ole]]', meeting);
    db.close();
    expect(violations(dir, 'entity-links')).toEqual([`entity-links: meeting ${meeting} links to task 01KF0E44M0ZZZZZZZZZZZZZZZZ, which does not exist`]);
  });

  it(`${text('task-source')}: a meeting is a source`, () => {
    const { dir, file } = seededWorkspace();
    const db = openDatabase(file);
    const source = db.prepare('SELECT source_ref FROM task WHERE title = ?').pluck().get(SEED_MEETINGS.actionTask) as string;
    expect(db.prepare('SELECT 1 FROM meeting WHERE id = ?').get(source)).toBeDefined();
    db.close();
    expect(violations(dir, 'task-source')).toEqual([]);
  });
});
