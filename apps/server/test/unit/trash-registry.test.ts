// T-026 C5: every workspace table with a `deleted_at` column is in the trash registry or in its list
// of tables that are not listed, with a reason; a table that is in neither fails here (spec UC28
// "Deleting anything moves it to the trash"). A new entity table (notes of T-015) needs its entry.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TRASH_ENTITIES } from '@valmu/schema';
import { afterAll, describe, expect, it } from 'vitest';
import { type Db, deletedWithCode, listTables, parseDeletedWith, TRASH_NOT_LISTED, TRASH_REGISTRY, upgradeDatabase } from '../../src/index.ts';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-unit-'));
  dirs.push(dir);
  return path.join(dir, 'data.db');
}

/** One line per table with `deleted_at` that the registry does not cover. */
function unregistered(db: Db): string[] {
  return listTables(db)
    .filter((t) => t.columns.includes('deleted_at'))
    .filter((t) => !Object.hasOwn(TRASH_REGISTRY, t.name) && !Object.hasOwn(TRASH_NOT_LISTED, t.name))
    .map((t) => `${t.name}: has deleted_at but no trash rule (apps/server/src/trash/registry.ts)`);
}

describe('C5: the trash registry covers every table with deleted_at', () => {
  it('every workspace table of the migrations with deleted_at is listed or named with a reason, and every entry is a real table', () => {
    const r = upgradeDatabase(tempDb(), { kind: 'workspace', now: () => new Date('2026-01-15T09:00:00.000Z') });
    try {
      const withDeletedAt = listTables(r.db)
        .filter((t) => t.columns.includes('deleted_at'))
        .map((t) => t.name);
      // Not empty: the entity tables of T-006, T-010 and T-011 are there.
      expect(withDeletedAt).toEqual(expect.arrayContaining(['task', 'container', 'folder', 'pin', 'audit_log']));
      expect(unregistered(r.db)).toEqual([]);
      for (const name of [...Object.keys(TRASH_REGISTRY), ...Object.keys(TRASH_NOT_LISTED)]) expect(withDeletedAt).toContain(name);
      for (const reason of Object.values(TRASH_NOT_LISTED)) expect(reason.length).toBeGreaterThan(20);
      // The client contract names exactly the listed tables.
      expect(Object.keys(TRASH_REGISTRY).sort()).toEqual([...TRASH_ENTITIES].sort());
    } finally {
      r.db.close();
    }
  });

  it('a table with deleted_at that is not in the registry fails', () => {
    const r = upgradeDatabase(tempDb(), { kind: 'workspace', now: () => new Date('2026-01-15T09:00:00.000Z') });
    try {
      r.db.exec(
        // T-015: `note` exists now; T-017: `meeting` too; a table of a later task stands in for a new one.
        'CREATE TABLE idea (id TEXT PRIMARY KEY NOT NULL, created_at TEXT NOT NULL, created_by TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL, version INTEGER NOT NULL CHECK (version >= 1), deleted_at TEXT, title TEXT NOT NULL) STRICT',
      );
      expect(unregistered(r.db)).toEqual(['idea: has deleted_at but no trash rule (apps/server/src/trash/registry.ts)']);
    } finally {
      r.db.close();
    }
  });

  it('the cause of a delete is written into and read back from its summary code', () => {
    expect(deletedWithCode({ entity: 'container', id: '01KF0E44M0AAAAAAAAAAAAAAAA' })).toBe('delete:with:container:01KF0E44M0AAAAAAAAAAAAAAAA');
    expect(parseDeletedWith('delete:with:task:01KF0E44M0AAAAAAAAAAAAAAAA')).toEqual({ entity: 'task', id: '01KF0E44M0AAAAAAAAAAAAAAAA' });
    for (const code of ['delete', 'restore', 'update:title', 'delete:with:', 'delete:with:task', 'delete:with:task:']) expect(parseDeletedWith(code)).toBeNull();
  });
});
