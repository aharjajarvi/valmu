// Opens a data directory at server start (spec § 3.1, § 12.1): the instance database first, then
// every registered workspace database, each through the same runner (`upgradeDatabase`).
// A workspace that fails is restored and opens read-only; the other workspaces are unaffected.
// A changed migration or a database newer than the app stops the start (`MigrationError`).
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseKind, MigrationSet } from '@valmu/schema/migrations';
import type { MigrationHooks } from './migrate.ts';
import { INSTANCE_DB_FILE, ident, WORKSPACE_DB_FILE } from './sqlite.ts';
import { type UpgradeResult, upgradeDatabase } from './update.ts';

export interface DataDirectoryOptions {
  now: () => Date;
  /** Migration sets; default the app's. Tests pass their own. */
  migrations?: Partial<Record<DatabaseKind, MigrationSet>>;
  /** Stop at these versions (tests: release by release). */
  targets?: Partial<Record<DatabaseKind, number>>;
  hooks?: MigrationHooks;
  /**
   * T-036: how `attachment-files` checks the stored files of a workspace that needs no migration:
   * `hash` (the default) or `size` (the server's start, which then hashes them in the background).
   */
  attachmentCheck?: 'hash' | 'size';
  onEvent?: (event: string, fields: Record<string, unknown>) => void;
}

export interface WorkspaceState {
  id: string;
  dir: string;
  /** The upgrade result, or undefined when the registered file is missing. */
  result: UpgradeResult | undefined;
}

export interface DataDirectoryState {
  dataDir: string;
  instance: UpgradeResult;
  workspaces: WorkspaceState[];
  /** Summary for `GET /api/health`: every invariant on every open database. */
  invariants: { ok: boolean; checked: number };
  close(): void;
}

export function openDataDirectory(dataDir: string, options: DataDirectoryOptions): DataDirectoryState {
  mkdirSync(dataDir, { recursive: true });
  const common = {
    now: options.now,
    ...(options.hooks ? { hooks: options.hooks } : {}),
    ...(options.onEvent ? { onEvent: options.onEvent } : {}),
  };
  const kindOptions = (kind: DatabaseKind) => ({
    kind,
    ...common,
    ...(options.migrations?.[kind] ? { migrations: options.migrations[kind] } : {}),
    ...(options.targets?.[kind] !== undefined ? { target: options.targets[kind] } : {}),
  });

  const instance = upgradeDatabase(path.join(dataDir, INSTANCE_DB_FILE), { ...kindOptions('instance'), context: { dataDir } });
  const workspaces: WorkspaceState[] = [];
  try {
    const hasRegistry = instance.db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'workspace'").get();
    const registry = hasRegistry
      ? (instance.db.prepare(`SELECT id, dir FROM ${ident('workspace')} ORDER BY id`).all() as { id: string; dir: string }[])
      : [];
    for (const w of registry) {
      const file = path.join(dataDir, w.dir, WORKSPACE_DB_FILE);
      if (!existsSync(file)) {
        // Never create a registered workspace's file: a missing file is reported, not replaced.
        workspaces.push({ id: w.id, dir: w.dir, result: undefined });
        continue;
      }
      const result = upgradeDatabase(file, {
        ...kindOptions('workspace'),
        ...(options.attachmentCheck ? { attachmentCheck: options.attachmentCheck } : {}),
        context: { dataDir, instanceDb: instance.db, workspaceId: w.id, workspaceDir: w.dir },
      });
      workspaces.push({ id: w.id, dir: w.dir, result });
    }
  } catch (err) {
    for (const w of workspaces) w.result?.db.close();
    instance.db.close();
    throw err;
  }

  const results = [instance, ...workspaces.flatMap((w) => (w.result ? [w.result] : []))];
  const invariants = {
    ok: results.every((r) => r.invariants.violations.length === 0) && workspaces.every((w) => w.result !== undefined),
    checked: results.reduce((n, r) => n + r.invariants.checked, 0),
  };
  return {
    dataDir,
    instance,
    workspaces,
    invariants,
    close: () => {
      for (const w of workspaces) w.result?.db.close();
      instance.db.close();
    },
  };
}
