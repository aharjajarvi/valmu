// Canonical dump of an instance's data directory, written as a failure artefact (spec § 12.8):
// every file with its size and SHA-256, the text of JSON files, and a canonical dump of every
// SQLite database (schema, then every table's rows as SQL literals in a fixed order).
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { type DatabaseDump, dumpDatabase, openDatabase } from '@valmu/server';

export interface DatabaseFileDump extends Partial<DatabaseDump> {
  /** Path relative to the data directory, with `/`. */
  path: string;
  error?: string;
}

export interface DataDirectoryDump {
  dataDir: string;
  /** `kind` is set only for what is not a regular file; its `sha256` is then empty. */
  files: { path: string; size: number; sha256: string; json?: unknown; kind?: 'socket' | 'other' }[];
  databases: DatabaseFileDump[];
}

function walk(dir: string, base: string, out: DataDirectoryDump['files']): void {
  for (const name of readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    const stats = statSync(full);
    if (stats.isDirectory()) {
      walk(full, base, out);
      continue;
    }
    if (!stats.isFile()) {
      // The Unix socket of the instance lock (Linux, D-026): it has no content, and opening it fails
      // with ENXIO, which lost the whole dump on Linux (T-018 L26).
      out.push({ path: rel, size: stats.size, sha256: '', kind: stats.isSocket() ? 'socket' : 'other' });
      continue;
    }
    const content = readFileSync(full);
    const entry: DataDirectoryDump['files'][number] = {
      path: rel,
      size: stats.size,
      sha256: createHash('sha256').update(content).digest('hex'),
    };
    if (name.endsWith('.json')) {
      try {
        entry.json = JSON.parse(content.toString('utf8'));
      } catch {
        // Not valid JSON; the hash is enough.
      }
    }
    out.push(entry);
  }
}

/** Canonical dump of one database file, read without writing. */
export function dumpDatabaseFile(file: string): DatabaseDump {
  const db = openDatabase(file, { readOnly: true });
  try {
    return dumpDatabase(db);
  } finally {
    db.close();
  }
}

export function dumpDataDirectory(dataDir: string): DataDirectoryDump {
  const files: DataDirectoryDump['files'] = [];
  walk(dataDir, dataDir, files);
  const databases: DatabaseFileDump[] = [];
  for (const f of files.filter((f) => f.path.endsWith('.db'))) {
    try {
      databases.push({ path: f.path, ...dumpDatabaseFile(path.join(dataDir, f.path)) });
    } catch (err) {
      databases.push({ path: f.path, error: String(err) });
    }
  }
  return { dataDir, files, databases };
}
