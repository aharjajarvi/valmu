// `npm run fixture`: writes the golden fixture of the current app version (spec § 12.2, § 12.6
// step 3): the seeded databases (seed 1, fixed clock) as
// apps/server/test/migration/fixtures/v<version>/ plus dump.json, their canonical dump, and the
// stored attachment files the databases name (the verification of an upgrade reads them).
// A fixture is never regenerated: the script refuses when the folder exists.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SCHEMA_VERSION } from '@valmu/schema';
import { ATTACHMENT_DIR, INSTANCE_DB_FILE, openDatabase, VERSION, WORKSPACE_DB_FILE } from '@valmu/server';
import { DEFAULT_TEST_CLOCK, dumpDatabaseFile, seedDataDirectory } from '@valmu/testkit';

export const FIXTURES_DIR = path.resolve(import.meta.dirname, '..', 'apps', 'server', 'test', 'migration', 'fixtures');
export const FIXTURE_SEED = 1;

const target = path.join(FIXTURES_DIR, `v${VERSION}`);
if (existsSync(target)) {
  console.error(`fixture ${path.relative(process.cwd(), target)} exists; a golden fixture is never regenerated (spec § 12.2)`);
  process.exit(1);
}

const work = mkdtempSync(path.join(tmpdir(), 'valmu-fixture-'));
try {
  const seeded = seedDataDirectory(work, { seed: FIXTURE_SEED, clock: DEFAULT_TEST_CLOCK });
  const files = [INSTANCE_DB_FILE, ...seeded.workspaces.map((w) => `${w.dir}/${WORKSPACE_DB_FILE}`)];
  const databases: Record<string, unknown> = {};
  for (const rel of files) {
    const out = path.join(target, ...rel.split('/'));
    mkdirSync(path.dirname(out), { recursive: true });
    // VACUUM INTO gives one self-contained file without WAL files.
    const db = openDatabase(path.join(work, ...rel.split('/')));
    try {
      db.prepare('VACUUM INTO ?').run(out);
    } finally {
      db.close();
    }
    databases[rel] = dumpDatabaseFile(out);
  }
  for (const w of seeded.workspaces) {
    const stored = path.join(work, w.dir, ATTACHMENT_DIR);
    if (existsSync(stored)) cpSync(stored, path.join(target, w.dir, ATTACHMENT_DIR), { recursive: true });
  }
  const dump = { version: VERSION, schemaVersion: SCHEMA_VERSION, seed: FIXTURE_SEED, clock: DEFAULT_TEST_CLOCK, databases };
  writeFileSync(path.join(target, 'dump.json'), `${JSON.stringify(dump, null, 2)}\n`);
  console.log(`fixture written: ${path.relative(process.cwd(), target)} (${files.length} databases)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
