// Migration test of workspace migration 0002-entity-base (task T-006 C6, spec § 12.2): a
// database of schema 1 with its data upgrades to it, keeps every row, and gets the empty
// `container` and `audit_log` tables with their constraints.
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { describe, expect, it } from 'vitest';
import { listTables, readStoredState, upgradeDatabase } from '../../src/db/index.ts';
import { dumpFile, makeWorkspaceDb, now } from './helpers/sets.ts';
import { tempDir } from './helpers/temp.ts';

const ENTITY_BASE = MIGRATIONS.workspace.find((m) => m.name === 'entity-base');

const COMMON = "'01KF0E44M0AAAAAAAAAAAAAAAA', '2026-01-15T09:00:00.000Z', 'U1', '2026-01-15T09:00:00.000Z', 'U1', 1, NULL";
const COMMON_COLUMNS = 'id, created_at, created_by, updated_at, updated_by, version, deleted_at';

function upgradedFromV1() {
  const file = path.join(tempDir(), 'data.db');
  makeWorkspaceDb(file, MIGRATIONS.workspace, 1);
  const before = dumpFile(file);
  const r = upgradeDatabase(file, { kind: 'workspace', now, target: ENTITY_BASE?.version ?? 0 });
  return { r, before };
}

describe('workspace migration 0002-entity-base (T-006)', () => {
  it('is workspace migration 2 and declares no change to existing content', () => {
    expect(ENTITY_BASE?.version).toBe(2);
    expect(ENTITY_BASE?.changes).toBeUndefined();
  });

  it('upgrades a schema-1 database with its settings row: the row is unchanged, container and audit_log exist and are empty', () => {
    const { r, before } = upgradedFromV1();
    try {
      expect([r.status, r.from, r.to, r.problems]).toEqual(['migrated', 1, 2, []]);
      expect(readStoredState(r.db).version).toBe(2);
      expect(listTables(r.db).map((t) => t.name)).toEqual(['audit_log', 'container', 'schema_migration', 'workspace_settings']);
      expect(r.db.prepare('SELECT count(*) FROM container').pluck().get()).toBe(0);
      expect(r.db.prepare('SELECT count(*) FROM audit_log').pluck().get()).toBe(0);
    } finally {
      r.db.close();
    }
    const after = dumpFile(r.file);
    expect(after.tables['workspace_settings']).toEqual(before.tables['workspace_settings']);
  });

  it('the new tables enforce their rules: container kind, one Inbox, audit action, JSON object changes, version 1 or more, one row per version', () => {
    const { r } = upgradedFromV1();
    const db = r.db;
    try {
      const container = (id: string, kind: string, version = 1) =>
        db
          .prepare(`INSERT INTO container (${COMMON_COLUMNS}, kind) VALUES (?, '2026-01-15T09:00:00.000Z', 'U1', '2026-01-15T09:00:00.000Z', 'U1', ?, NULL, ?)`)
          .run(id, version, kind);
      container('01KF0E44M0AAAAAAAAAAAAAAA1', 'inbox');
      container('01KF0E44M0AAAAAAAAAAAAAAA2', 'project');
      container('01KF0E44M0AAAAAAAAAAAAAAA3', 'area');
      expect(() => container('01KF0E44M0AAAAAAAAAAAAAAA4', 'folder')).toThrow(/CHECK constraint failed/);
      expect(() => container('01KF0E44M0AAAAAAAAAAAAAAA5', 'inbox')).toThrow(/UNIQUE constraint failed: container.kind/);
      expect(() => container('01KF0E44M0AAAAAAAAAAAAAAA6', 'project', 0)).toThrow(/CHECK constraint failed/);

      const audit = (id: string, versionNo: number, action: string, changes: string) =>
        db
          .prepare(
            `INSERT INTO audit_log (${COMMON_COLUMNS}, entity, entity_id, container_id, version_no, user_id, token_id, started_at, at, action, changes_json, summary_code)
             VALUES (${COMMON.replace("'01KF0E44M0AAAAAAAAAAAAAAAA'", '?')}, 'container', '01KF0E44M0AAAAAAAAAAAAAAA2', NULL, ?, 'U1', NULL, '2026-01-15T09:00:00.000Z', '2026-01-15T09:00:00.000Z', ?, ?, ?)`,
          )
          .run(id, versionNo, action, changes, action);
      audit('01KF0E44M0BBBBBBBBBBBBBBB1', 1, 'create', '{"kind":{"old":null,"new":"project"}}');
      expect(() => audit('01KF0E44M0BBBBBBBBBBBBBBB2', 1, 'update', '{}')).toThrow(/UNIQUE constraint failed: audit_log.entity, audit_log.entity_id, audit_log.version_no/);
      expect(() => audit('01KF0E44M0BBBBBBBBBBBBBBB3', 2, 'edit', '{}')).toThrow(/CHECK constraint failed/);
      expect(() => audit('01KF0E44M0BBBBBBBBBBBBBBB4', 2, 'update', 'not json')).toThrow(/CHECK constraint failed/);
      expect(() => audit('01KF0E44M0BBBBBBBBBBBBBBB5', 2, 'update', '[1, 2]')).toThrow(/CHECK constraint failed/);
      expect(() => audit('01KF0E44M0BBBBBBBBBBBBBBB6', 0, 'update', '{}')).toThrow(/CHECK constraint failed/);
      audit('01KF0E44M0BBBBBBBBBBBBBBB7', 2, 'update', '{}');
      expect(db.prepare('SELECT count(*) FROM audit_log').pluck().get()).toBe(2);
    } finally {
      db.close();
    }
  });
});
