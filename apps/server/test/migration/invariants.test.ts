// Data invariants (spec § 12.3; T-004 O3). Each test title holds the text of its rule (spec § 12.8).
import { rmSync } from 'node:fs';
import path from 'node:path';
import { SEED_FOLDERS, SEED_ITEMS, SEED_ORGANIZATIONS, SEED_PEOPLE, SEED_SITES, SEED_TASKS, seedDataDirectory } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import { checkInvariants, INVARIANTS, openDataDirectory, openDatabase } from '../../src/db/index.ts';
import { NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const text = (id: string): string => INVARIANTS.find((i) => i.id === id)?.text ?? id;

function seeded() {
  const dir = tempDir();
  const seed = seedDataDirectory(dir, { seed: 1, clock: NOW });
  return { dir, seed };
}

function violationsAfterOpen(dir: string): string[] {
  const state = openDataDirectory(dir, { now });
  try {
    return [state.instance, ...state.workspaces.flatMap((w) => (w.result ? [w.result] : []))].flatMap((r) =>
      r.invariants.violations.map((v) => `${v.invariant}: ${v.problem}`),
    );
  } finally {
    state.close();
  }
}

describe('data invariants (spec § 12.3)', () => {
  it('hold on the seeded data directory, and every invariant runs at least once', () => {
    const { dir } = seeded();
    const state = openDataDirectory(dir, { now });
    try {
      // instance: every instance invariant; each of the 2 workspaces: every workspace invariant.
      const perInstance = INVARIANTS.filter((i) => i.appliesTo.includes('instance')).length;
      const perWorkspace = INVARIANTS.filter((i) => i.appliesTo.includes('workspace')).length;
      expect(state.invariants).toEqual({ ok: true, checked: perInstance + perWorkspace * 2 });
    } finally {
      state.close();
    }
  });

  it(`${text('foreign-keys')}`, () => {
    const { dir } = seeded();
    const db = openDatabase(path.join(dir, 'instance.db'));
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO membership (user_id, workspace_id, role) VALUES ('ghost', 'nowhere', 'owner')").run();
    db.close();
    expect(violationsAfterOpen(dir).sort()).toEqual([
      'foreign-keys: membership row 4 points to a missing user row',
      'foreign-keys: membership row 4 points to a missing workspace row',
    ]);
  });

  it(`${text('workspace-files')}`, () => {
    const { dir, seed } = seeded();
    const gone = seed.workspaces[0];
    if (!gone) throw new Error('no workspace');
    rmSync(path.join(dir, gone.dir), { recursive: true });
    const state = openDataDirectory(dir, { now });
    try {
      expect(state.instance.invariants.violations.map((v) => v.problem)).toEqual([`workspace ${gone.id}: no database file ${gone.dir}/data.db`]);
      expect(state.workspaces.find((w) => w.id === gone.id)?.result).toBeUndefined();
      expect(state.invariants.ok).toBe(false);
    } finally {
      state.close();
    }
  });

  it(`${text('workspace-identity')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    db.prepare("UPDATE workspace_settings SET workspace_id = 'other'").run();
    db.close();
    expect(violationsAfterOpen(dir)).toEqual([`workspace-identity: workspace ${w.id}: its settings name workspace other`]);
  });

  it(`${text('user-references')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[1];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    db.prepare("UPDATE workspace_settings SET created_by = 'stranger'").run();
    db.close();
    expect(violationsAfterOpen(dir)).toEqual(['user-references: workspace_settings.created_by = stranger is not a user of the instance']);
  });

  it(`${text('user-references')}: also audit_log.user_id`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // Only user_id: created_by and updated_by of the audit row keep a real user.
    db.prepare("UPDATE audit_log SET user_id = 'ghost' WHERE version_no = 1 AND action = 'create' AND rowid = (SELECT min(rowid) FROM audit_log)").run();
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('user-references'))).toEqual([
      'user-references: audit_log.user_id = ghost is not a user of the instance',
    ]);
  });

  it(`${text('common-columns')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const id = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    // The CHECK constraint refuses version 0; the invariant also catches a file that holds one.
    expect(() => db.prepare('UPDATE container SET version = 0 WHERE id = ?').run(id)).toThrow(/CHECK constraint failed/);
    db.pragma('ignore_check_constraints = ON');
    db.prepare("UPDATE container SET created_at = '2026-01-15 09:00', version = 0 WHERE id = ?").run(id);
    const ids = db.prepare("SELECT id FROM container WHERE kind <> 'inbox' ORDER BY id").pluck().all() as string[];
    db.prepare("UPDATE container SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(ids[0]);
    // T-017: the seeded meeting, decision and action item point to an area, which may be ids[1]; this test reads only common-columns.
    db.pragma('foreign_keys = OFF');
    db.prepare("UPDATE container SET id = 'not-a-ulid' WHERE id = ?").run(ids[1]);
    db.close();
    const problems = violationsAfterOpen(dir).filter((v) => v.startsWith('common-columns'));
    expect(problems.sort()).toEqual([
      `common-columns: container ${id}: created_at 2026-01-15 09:00 is not a UTC timestamp`,
      `common-columns: container ${id}: version 0 is not 1 or more`,
      `common-columns: container ${ids[0]}: updated_at is before created_at`,
      'common-columns: container not-a-ulid: id is not a ULID',
    ].sort());
  });

  it(`${text('audit-log')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const [a, b, c] = db.prepare("SELECT id FROM container WHERE kind <> 'inbox' AND deleted_at IS NULL ORDER BY id").pluck().all() as string[];
    const d = db.prepare('SELECT id FROM container WHERE deleted_at IS NOT NULL').pluck().get() as string;
    // a: its history is gone. b: a write without its audit row. c: in the trash by its row, not by its history.
    db.prepare('DELETE FROM audit_log WHERE entity_id = ?').run(a);
    const bVersion = db.prepare('SELECT version FROM container WHERE id = ?').pluck().get(b) as number;
    db.prepare('UPDATE container SET version = version + 1 WHERE id = ?').run(b);
    db.prepare('UPDATE container SET deleted_at = updated_at WHERE id = ?').run(c);
    // An audit row for an item that does not exist.
    db.prepare("UPDATE audit_log SET entity_id = '01KF0E44M0ZZZZZZZZZZZZZZZZ' WHERE entity_id = ? AND version_no = 1").run(d);
    db.close();
    const problems = violationsAfterOpen(dir).filter((v) => v.startsWith('audit-log'));
    expect(problems).toContain(`audit-log: container ${a}: no audit-log row`);
    expect(problems).toContain(`audit-log: container ${b}: version ${bVersion + 1}, but the audit log counts ${bVersion} write(s)`);
    expect(problems.filter((p) => p.startsWith(`audit-log: container ${c}: deleted_at is set but its newest audit-log row is `))).toHaveLength(1);
    expect(problems).toContain(`audit-log: container ${d}: its first audit-log row is delete, not create`);
    expect(problems).toContain('audit-log: audit_log container 01KF0E44M0ZZZZZZZZZZZZZZZZ: no such row');
    expect(problems).toContain(`audit-log: container ${d}: audit-log version 2 where 1 was expected`);
    // T-026: the seeded project in the trash was deleted, restored and deleted again, so its later versions shift too.
    expect(problems).toContain(`audit-log: container ${d}: audit-log version 3 where 2 was expected`);
    expect(problems).toContain(`audit-log: container ${d}: audit-log version 4 where 3 was expected`);
    expect(problems).toHaveLength(9);
  });

  it(`${text('one-inbox')}`, () => {
    const { dir, seed } = seeded();
    const [w, x] = seed.workspaces;
    if (!w || !x) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // The unique index refuses a second Inbox; the invariant also catches a file that holds one.
    const area = db.prepare("SELECT id FROM container WHERE kind = 'area' AND deleted_at IS NULL ORDER BY id").pluck().get() as string;
    db.prepare('UPDATE container SET name = NULL, folder_id = NULL WHERE id = ?').run(area);
    expect(() => db.prepare("UPDATE container SET kind = 'inbox' WHERE id = ?").run(area)).toThrow(/UNIQUE constraint failed/);
    db.exec('DROP INDEX container_one_inbox');
    db.prepare("UPDATE container SET kind = 'inbox' WHERE id = ?").run(area);
    db.close();
    // The other workspace: its Inbox is gone (T-010: exactly one, D-025).
    const other = openDatabase(path.join(dir, x.dir, 'data.db'));
    // The seeded Inbox holds tasks (T-011), whose foreign key would refuse the delete.
    other.pragma('foreign_keys = OFF');
    other.prepare("DELETE FROM container WHERE kind = 'inbox'").run();
    other.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('one-inbox')).sort()).toEqual(
      ['one-inbox: 2 Inbox containers', 'one-inbox: 0 Inbox containers for 1 workspace settings row(s); expected exactly one per workspace'].sort(),
    );
  });

  it(`${text('one-inbox')}: the Inbox in the trash`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // The CHECK constraint of the name column refuses it; the invariant also catches a file that holds it.
    expect(() => db.prepare("UPDATE container SET deleted_at = updated_at WHERE kind = 'inbox'").run()).toThrow(/CHECK constraint failed/);
    db.pragma('ignore_check_constraints = ON');
    db.prepare("UPDATE container SET deleted_at = updated_at WHERE kind = 'inbox'").run();
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('one-inbox'))).toEqual(['one-inbox: the Inbox is in the trash']);
  });

  it(`${text('one-inbox')}: a workspace file before its settings row has no Inbox, and that holds`, () => {
    const db = openDatabase(path.join(tempDir(), 'new.db'));
    try {
      db.exec('CREATE TABLE workspace_settings (id INTEGER PRIMARY KEY); CREATE TABLE container (id TEXT, kind TEXT, deleted_at TEXT); CREATE TABLE folder (id TEXT)');
      const oneInbox = INVARIANTS.filter((i) => i.id === 'one-inbox');
      expect(checkInvariants({ kind: 'workspace', db }, oneInbox)).toEqual({ checked: 1, violations: [] });
      db.exec('INSERT INTO workspace_settings (id) VALUES (1)');
      expect(checkInvariants({ kind: 'workspace', db }, oneInbox).violations.map((v) => v.problem)).toEqual([
        '0 Inbox containers for 1 workspace settings row(s); expected exactly one per workspace',
      ]);
    } finally {
      db.close();
    }
  });

  it(`${text('folder-tree')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const folder = (name: string) => db.prepare('SELECT id FROM folder WHERE name = ?').pluck().get(name) as string;
    const [factory, lines, business] = [folder(SEED_FOLDERS.factory), folder(SEED_FOLDERS.lines), folder(SEED_FOLDERS.business)];
    // A cycle: Tehdas inside Linjat, which is inside Tehdas. Toiminimi in the trash with live content.
    db.prepare('UPDATE folder SET parent_folder_id = ? WHERE id = ?').run(lines, factory);
    db.prepare('UPDATE folder SET deleted_at = updated_at WHERE id = ?').run(business);
    const heating = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.heating) as string;
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('folder-tree')).sort()).toEqual(
      [
        `folder-tree: folder ${factory} is inside itself`,
        `folder-tree: folder ${lines} is inside itself`,
        `folder-tree: container ${heating} is live inside folder ${business}, which is in the trash`,
      ].sort(),
    );
  });

  it(`${text('capture-codes')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const id = (name: string) => db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(name) as string;
    const [covec, atex, heating] = [id(SEED_ITEMS.covec), id(SEED_ITEMS.atex), id(SEED_ITEMS.heating)];
    // The unique index refuses `covec` twice, but not `COVEC`: the invariant catches the case difference and the format.
    expect(() => db.prepare("UPDATE container SET capture_code = 'covec' WHERE id = ?").run(atex)).toThrow(/UNIQUE constraint failed/);
    db.prepare("UPDATE container SET capture_code = 'COVEC' WHERE id = ?").run(atex);
    db.prepare("UPDATE container SET capture_code = 'a-b' WHERE id = ?").run(heating);
    db.close();
    const [first, second] = [covec, atex].sort();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('capture-codes')).sort()).toEqual(
      [
        `capture-codes: container ${atex}: capture code COVEC is not 1-12 lower-case letters or digits`,
        `capture-codes: containers ${first} and ${second} share the capture code ${second === atex ? 'COVEC' : 'covec'}`,
        `capture-codes: container ${heating}: capture code a-b is not 1-12 lower-case letters or digits`,
      ].sort(),
    );
  });

  it(`${text('pins')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    const pin = db.prepare('SELECT id FROM pin ORDER BY id').pluck().get() as string;
    db.prepare('UPDATE pin SET container_id = ? WHERE id = ?').run(inbox, pin);
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('pins'))).toEqual([`pins: pin ${pin} points to the Inbox`]);
  });

  it(`${text('user-references')}: also pin.user_id`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    db.prepare("UPDATE pin SET user_id = 'ghost'").run();
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('user-references'))).toEqual(['user-references: pin.user_id = ghost is not a user of the instance']);
  });

  it(`${text('workspace-owner')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[1];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, 'instance.db'));
    // The second workspace keeps its viewer, the first keeps its owner.
    db.prepare("DELETE FROM membership WHERE workspace_id = ? AND role = 'owner'").run(w.id);
    db.close();
    expect(violationsAfterOpen(dir)).toEqual([`workspace-owner: workspace ${w.id} has no owner`]);
  });

  it(`${text('workspace-settings')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // The CHECK constraints refuse a bad colour and a non-array; the invariant also catches what
    // they cannot: an unknown or repeated feature, a time zone that does not exist, a bad prefix.
    expect(() => db.prepare("UPDATE workspace_settings SET accent_colour = 'red'").run()).toThrow(/CHECK constraint failed/);
    expect(() => db.prepare("UPDATE workspace_settings SET enabled_features_json = '{}'").run()).toThrow(/CHECK constraint failed/);
    db.prepare(
      `UPDATE workspace_settings SET enabled_features_json = '["ideas","ideas","teleport"]', time_zone = 'Europe/Tampere', capture_prefix = 'TN'`,
    ).run();
    db.close();
    expect(violationsAfterOpen(dir).sort()).toEqual(
      [
        'workspace-settings: time_zone Europe/Tampere is not an IANA time zone',
        'workspace-settings: capture_prefix TN is not a capture prefix',
        'workspace-settings: enabled_features_json names an unknown feature "teleport"',
        'workspace-settings: enabled_features_json names a feature twice',
      ].sort(),
    );
  });

  it(`${text('task-container')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // The foreign key refuses it while it is on; a file written without it is what the invariant catches.
    db.pragma('foreign_keys = OFF');
    const task = db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(SEED_TASKS.backups) as string;
    db.prepare("UPDATE task SET container_id = '01KF0E44M0NOSUCHCONTAINER0' WHERE id = ?").run(task);
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('task-container'))).toEqual([
      `task-container: task ${task} points to a missing container 01KF0E44M0NOSUCHCONTAINER0`,
    ]);
  });

  it(`${text('subtasks')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const id = (title: string) => db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(title) as string;
    const [safety, sensors, docs] = SEED_TASKS.trialSubtasks.map(id);
    const inbox = db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string;
    const trial = id(SEED_TASKS.trial);
    const covec = db.prepare('SELECT container_id FROM task WHERE id = ?').pluck().get(trial) as string;
    // A subtask of a subtask; a live subtask in another container; a subtask in the trash in another
    // container (allowed); a subtask whose parent is missing.
    db.prepare('UPDATE task SET parent_task_id = ? WHERE id = ?').run(safety, sensors);
    db.prepare('UPDATE task SET container_id = ? WHERE id = ?').run(inbox, docs);
    db.prepare('UPDATE task SET container_id = ? WHERE id = ?').run(inbox, id(SEED_TASKS.trialTrashed));
    db.pragma('foreign_keys = OFF');
    const orphan = id(SEED_TASKS.trialSubtasks[3]);
    db.prepare("UPDATE task SET parent_task_id = '01KF0E44M0NOSUCHTASK000000' WHERE id = ?").run(orphan);
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('subtasks')).sort()).toEqual(
      [
        `subtasks: task ${sensors}: its parent ${safety} is itself a subtask`,
        `subtasks: task ${docs} is in container ${inbox}, its parent ${trial} in ${covec}`,
        `subtasks: task ${orphan}: its parent task does not exist`,
      ].sort(),
    );
  });

  it(`${text('user-references')}: also person.user_id (T-014)`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // SQLite cannot check a user ID across files; the invariant does.
    db.prepare("UPDATE person SET user_id = 'ghost' WHERE name = ?").run(SEED_PEOPLE.colleague);
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('user-references'))).toEqual(['user-references: person.user_id = ghost is not a user of the instance']);
  });

  it(`${text('waiting-on')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const id = (title: string) => db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(title) as string;
    // The CHECK constraints refuse who without the status, two at once, and since without the status.
    const waiting = id(SEED_TASKS.waiting);
    const org = db.prepare('SELECT id FROM organization WHERE name = ?').pluck().get(SEED_ORGANIZATIONS.contractor) as string;
    expect(() => db.prepare("UPDATE task SET status = 'todo' WHERE id = ?").run(waiting)).toThrow(/CHECK constraint failed/);
    expect(() => db.prepare('UPDATE task SET waiting_organization_id = ? WHERE id = ?').run(org, waiting)).toThrow(/CHECK constraint failed/);
    expect(() => db.prepare("UPDATE task SET waiting_since = '2026-01-15T09:00:00.000Z' WHERE title = ?").run(SEED_TASKS.call)).toThrow(/CHECK constraint failed/);
    // What they cannot: a time that is not a UTC timestamp, one before the task was created, one after its last change.
    db.prepare("UPDATE task SET waiting_since = '15.1.2026' WHERE id = ?").run(waiting);
    const order = id(SEED_TASKS.order);
    db.prepare("UPDATE task SET status = 'waiting', waiting_since = '2025-12-31T00:00:00.000Z' WHERE id = ?").run(order);
    const call = id(SEED_TASKS.call);
    db.prepare("UPDATE task SET status = 'waiting', waiting_since = '2026-02-01T00:00:00.000Z' WHERE id = ?").run(call);
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('waiting-on')).sort()).toEqual(
      [
        `waiting-on: task ${waiting}: waiting_since 15.1.2026 is not a UTC timestamp`,
        `waiting-on: task ${order}: waiting_since is outside its creation and last change`,
        `waiting-on: task ${call}: waiting_since is outside its creation and last change`,
      ].sort(),
    );
  });

  it(`${text('trash-containers')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // The area `Tehdas IT` goes to the trash by its row alone; its live task stays live (the defect of T-026 O6).
    const area = db.prepare('SELECT id FROM container WHERE name = ?').pluck().get(SEED_ITEMS.factoryIt) as string;
    const backups = db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(SEED_TASKS.backups) as string;
    db.prepare('UPDATE container SET deleted_at = updated_at WHERE id = ?').run(area);
    db.close();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('trash-containers'))).toEqual([
      `trash-containers: task ${backups} is live in container ${area}, which is in the trash`,
    ]);
  });

  it(`${text('site-codes')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    const id = (name: string) => db.prepare('SELECT id FROM site WHERE name = ?').pluck().get(name) as string;
    const [main, second, similar] = [id(SEED_SITES.main), id(SEED_SITES.second), id(SEED_SITES.similar)];
    // The unique index refuses `pj` twice, but not `PJ`: the invariant catches the case difference and the format.
    expect(() => db.prepare("UPDATE site SET capture_code = 'pj' WHERE id = ?").run(second)).toThrow(/UNIQUE constraint failed/);
    db.prepare("UPDATE site SET capture_code = 'PJ' WHERE id = ?").run(second);
    db.prepare("UPDATE site SET capture_code = 'a-b' WHERE id = ?").run(similar);
    db.close();
    const [first, other] = [main, second].sort();
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('site-codes')).sort()).toEqual(
      [
        `site-codes: site ${second}: capture code PJ is not 1-12 lower-case letters or digits`,
        `site-codes: sites ${first} and ${other} share the capture code ${other === second ? 'PJ' : 'pj'}`,
        `site-codes: site ${similar}: capture code a-b is not 1-12 lower-case letters or digits`,
      ].sort(),
    );
  });

  it(`${text('site-references')}`, () => {
    const { dir, seed } = seeded();
    const w = seed.workspaces[0];
    if (!w) throw new Error('no workspace');
    const db = openDatabase(path.join(dir, w.dir, 'data.db'));
    // Pohjala goes to the trash by its row alone: its live tasks, project and locations still point to it.
    const main = db.prepare('SELECT id FROM site WHERE name = ?').pluck().get(SEED_SITES.main) as string;
    db.prepare('UPDATE site SET deleted_at = updated_at WHERE id = ?').run(main);
    const tasks = db.prepare('SELECT id FROM task WHERE site_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(main) as string[];
    const projects = db.prepare('SELECT id FROM container WHERE site_id = ? ORDER BY id').pluck().all(main) as string[];
    const locations = db.prepare('SELECT id FROM location WHERE site_id = ? AND deleted_at IS NULL ORDER BY id').pluck().all(main) as string[];
    db.close();
    expect(tasks.length).toBe(3);
    expect(violationsAfterOpen(dir).filter((v) => v.startsWith('site-references'))).toEqual([
      ...tasks.map((t) => `site-references: task ${t} is live and points to site ${main}, which is in the trash`),
      ...projects.map((p) => `site-references: container ${p} is live and points to site ${main}, which is in the trash`),
      ...locations.map((l) => `site-references: location ${l} is live and points to site ${main}, which is in the trash`),
    ]);
  });

  it('an invariant whose tables do not exist yet is skipped, not counted', () => {
    const db = openDatabase(path.join(tempDir(), 'empty.db'));
    try {
      expect(checkInvariants({ kind: 'workspace', db, workspaceId: 'W' })).toEqual({ checked: 1, violations: [] });
    } finally {
      db.close();
    }
  });
});
