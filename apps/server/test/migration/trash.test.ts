// The trash across workspace migration 6 (task T-026; spec § 12.1, § 12.2, § 12.3). A schema-5 file
// with a project in the trash and its tasks deleted with it upgrades with the verification passing,
// and the marker of "deleted with it" (the audit row's summary code) survives the task table rebuild.
// A schema-5 file written before T-026, with a live task in a project in the trash, fails the
// verification on the invariant `trash-containers` and is restored (T-026 O9).
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { openDatabase, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, NOW, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';
const LATER = '2026-01-15T10:00:00.000Z';
const PROJECT = '01KF0E44M0C0000000000000B1';
const EARLIER = '01KF0E44M0T0000000000000B1';
const WITH = '01KF0E44M0T0000000000000B2';

type Db = ReturnType<typeof openDatabase>;

let auditRows = 0;

function audit(db: Db, entity: string, entityId: string, versionNo: number, action: string, at: string, summary: string, changes = '{}'): void {
  auditRows += 1;
  const id = `01KF0E44M0Q${String(auditRows).padStart(15, '0')}`;
  db.prepare(
    `INSERT INTO audit_log (${COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
     VALUES (?, ?, 'U1', ?, 'U1', 1, NULL, ?, ?, ?, ?, 'U1', NULL, ?, ?, ?, ?, ?)`,
  ).run(id, at, at, entity, entityId, PROJECT, versionNo, at, at, action, changes, summary);
}

/** A schema-5 file: a project in the trash with one task deleted on its own before it, and one task live or deleted with it. */
function schema5(withTask: 'deleted with the project' | 'left live'): string {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 5, { workspaceId: '01KF0E44M0WSRANDQMPARTXYZ7', name: 'Työ', createdBy: 'U1' });
  const db = openDatabase(file);
  db.transaction(() => {
    db.prepare(`INSERT INTO container (${COLUMNS}, kind, name, rank, status) VALUES (?, ?, 'U1', ?, 'U1', 2, ?, 'project', 'Vanha', 'i', 'active')`).run(PROJECT, NOW, LATER, LATER);
    audit(db, 'container', PROJECT, 1, 'create', NOW, 'create');
    audit(db, 'container', PROJECT, 2, 'delete', LATER, 'delete', JSON.stringify({ deleted_at: { old: null, new: LATER } }));
    const task = db.prepare(
      `INSERT INTO task (${COLUMNS}, container_id, parent_task_id, rank, title, status) VALUES (?, ?, 'U1', ?, 'U1', ?, ?, ?, NULL, ?, ?, 'todo')`,
    );
    task.run(EARLIER, NOW, LATER, 2, LATER, PROJECT, 'a', 'Ennen');
    audit(db, 'task', EARLIER, 1, 'create', NOW, 'create');
    audit(db, 'task', EARLIER, 2, 'delete', LATER, 'delete');
    if (withTask === 'deleted with the project') {
      task.run(WITH, NOW, LATER, 2, LATER, PROJECT, 'b', 'Mukana');
      audit(db, 'task', WITH, 1, 'create', NOW, 'create');
      audit(db, 'task', WITH, 2, 'delete', LATER, `delete:with:container:${PROJECT}`);
    } else {
      task.run(WITH, NOW, NOW, 1, null, PROJECT, 'b', 'Jäi eloon');
      audit(db, 'task', WITH, 1, 'create', NOW, 'create');
    }
  })();
  db.close();
  return file;
}

describe('the trash across workspace migration 6 (T-026)', () => {
  it('a project in the trash with its tasks: migration 6 is verified, every invariant holds, the "deleted with" marker stays', () => {
    const file = schema5('deleted with the project');
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 6 });
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 5, 6, []]);
      expect(r.invariants.violations).toEqual([]);
      expect(r.db.prepare("SELECT summary_code FROM audit_log WHERE entity_id = ? AND action = 'delete'").pluck().get(WITH)).toBe(`delete:with:container:${PROJECT}`);
    } finally {
      r.db.close();
    }
  });

  it('a file from before T-026 with a live task in a project in the trash: the verification fails on trash-containers and the file is restored (O9)', () => {
    const file = schema5('left live');
    const before = dumpFile(file);
    const r = upgradeDatabase(file, { kind: 'workspace', now, target: 6 });
    try {
      expect([r.status, r.readOnly]).toEqual(['failed', true]);
      expect(r.problems.join('\n')).toContain(`task ${WITH} is live in container ${PROJECT}, which is in the trash`);
    } finally {
      r.db.close();
    }
    expect(dumpFile(file)).toEqual(before);
  });
});
