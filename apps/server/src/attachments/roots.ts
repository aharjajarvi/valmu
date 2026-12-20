// The named file roots of a workspace on this machine (task T-016; spec § 3.1 "per-machine settings:
// file roots", § 3.2). They are rows of the instance database, so a workspace file copied to another
// machine keeps its references and gets that machine's roots. A root's path is absolute, or relative
// to the data directory.
import { statSync } from 'node:fs';
import path from 'node:path';
import type { FileRoot } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { isSameOrInside } from '../config.ts';
import type { Db } from '../db/sqlite.ts';
import { rootFolder } from './store.ts';

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The roots of a workspace, by name. */
export function listRoots(instanceDb: Db, dataDir: string, workspaceId: string): FileRoot[] {
  const rows = instanceDb.prepare('SELECT name, path FROM file_root WHERE workspace_id = ? ORDER BY name').all(workspaceId) as { name: string; path: string }[];
  return rows.map((r) => ({ name: r.name, path: r.path, exists: isDirectory(rootFolder(dataDir, r.path)) }));
}

/** The path of one root as set, or undefined when this machine has no such root. */
export function rootPath(instanceDb: Db, workspaceId: string, name: string): string | undefined {
  return instanceDb.prepare('SELECT path FROM file_root WHERE workspace_id = ? AND name = ?').pluck().get(workspaceId, name) as string | undefined;
}

/**
 * Sets a root (spec § 3.2: "the root's actual location is set per machine"). Refused unless the path
 * names an existing folder that is not the data directory, does not contain it, and is not inside a
 * workspace folder: a root is a place of the user's files, never of the app's own.
 */
export function setRoot(instanceDb: Db, dataDir: string, workspaceId: string, name: string, given: string, now: string): void {
  const folder = rootFolder(dataDir, given);
  if (!isDirectory(folder)) throw new ApiError('invalid-input', 'the path of a file root must name an existing folder');
  if (isSameOrInside(dataDir, folder)) throw new ApiError('invalid-input', 'a file root cannot be the data directory or a folder that contains it');
  const dirs = instanceDb.prepare('SELECT dir FROM workspace ORDER BY dir').pluck().all() as string[];
  if (dirs.some((dir) => isSameOrInside(folder, path.join(dataDir, dir)))) {
    throw new ApiError('invalid-input', 'a file root cannot be inside a workspace folder');
  }
  instanceDb
    .prepare(
      `INSERT INTO file_root (workspace_id, name, path, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (workspace_id, name) DO UPDATE SET path = excluded.path, updated_at = excluded.updated_at`,
    )
    .run(workspaceId, name, given, now);
}

export function removeRoot(instanceDb: Db, workspaceId: string, name: string): boolean {
  return instanceDb.prepare('DELETE FROM file_root WHERE workspace_id = ? AND name = ?').run(workspaceId, name).changes > 0;
}
