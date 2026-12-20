// `npm run release -- --version <x.y.z>` (`T-018` O5, spec § 12.6, § 12.7): the release routine on
// the development PC. It does the automated steps and writes what the owner does by hand:
//
//   1. The working tree is clean, package.json has the version, and the tag v<version> does not exist.
//   2. The golden fixture of the version exists (spec § 12.6 step 3). When it does not, the command
//      writes it with `npm run fixture` and stops: commit it, then run the command again.
//   3. `npm ci`, `npm run check`, `npm run package` and `npm run test:package` pass (step 1).
//   4. dist/release/<version>/ gets SHA256SUMS of the archives, release-notes.md (the migrations
//      with their checksums, step 3; spec § 12.7) and checklist.md (steps 2, 4–6 and the owner
//      confirmation checklist of spec § 12.8).
//
// It does not tag, push, publish or upload anything. CI builds the release artefacts from the tag
// after every suite has passed on Windows, Linux and in Docker (.github/workflows/release.yml).
// `--plan` prints the steps without running them.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MIGRATIONS } from '@valmu/schema/migrations';
import { migrationChecksum } from '../apps/server/src/db/migrate.ts';
import { APP_VERSION, archiveName, hostTarget, PACKAGE_DIR } from './package/names.ts';
import { sha256 } from './package/runtime.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const FIXTURES = path.join(ROOT, 'apps', 'server', 'test', 'migration', 'fixtures');
const SEMVER = /^\d+\.\d+\.\d+$/;

/** Compares two x.y.z versions. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** The newest golden fixture older than `version`, with its schema version. */
export function previousFixture(fixturesDir: string, version: string): { version: string; schema: { instance: number; workspace: number } } | undefined {
  const older = readdirSync(fixturesDir)
    .filter((d) => /^v\d+\.\d+\.\d+$/.test(d) && compareVersions(d.slice(1), version) < 0)
    .map((d) => d.slice(1))
    .sort(compareVersions);
  const last = older.at(-1);
  if (!last) return undefined;
  const dump = JSON.parse(readFileSync(path.join(fixturesDir, `v${last}`, 'dump.json'), 'utf8')) as { schemaVersion: { instance: number; workspace: number } };
  return { version: last, schema: dump.schemaVersion };
}

export function releaseNotes(version: string, previous: ReturnType<typeof previousFixture>): string {
  const lines = [`# Valmu ${version}`, '', '## Migrations', ''];
  lines.push(previous ? `New since ${previous.version} are marked "new".` : 'No earlier release: every migration is new.', '');
  lines.push('| Database | Version | Name | SHA-256 | |', '|---|---|---|---|---|');
  for (const kind of ['instance', 'workspace'] as const) {
    for (const m of MIGRATIONS[kind]) {
      const isNew = !previous || m.version > previous.schema[kind];
      lines.push(`| ${kind} | ${m.version} | ${m.name} | \`${migrationChecksum(m)}\` | ${isNew ? 'new' : ''} |`);
    }
  }
  lines.push('', '## Changes', '', 'Copy the lines of this version from docs/CHANGELOG.md here.', '');
  return lines.join('\n');
}

export function checklist(version: string): string {
  return `# Release ${version}: steps for the owner

Spec § 12.6. The release command did steps 1 and 3; these remain.

- [ ] Step 2: run the new build against a copy of the real workspace databases and read the verification report. Copy the data directory to a temporary folder first, start the package with \`VALMU_DATA_DIR\` set to the copy and a free \`VALMU_PORT\`, and read \`GET /api/health\` (\`invariants\`) and \`update.log\` next to each database.
- [ ] Tag: \`git tag -a v${version} -m "Valmu ${version}"\`, then push the tag; CI builds the artefacts only after every suite passes on Windows, Linux and in Docker.
- [ ] Compare the SHA-256 of the CI artefacts with SHA256SUMS of this folder for the platform you built here.
- [ ] Step 4: install. Unpack the zip into its own folder \`app/${version}\` next to the previous version. Start the new version once; the updater takes the snapshot, rehearses and verifies (spec § 12.1). If start at login is on, run \`start.cmd --autostart on\` from the new folder.
- [ ] Step 5: the owner confirmation checklist below.
- [ ] Step 6: keep the previous folder until the new version has run for a week. Rollback: start the previous folder (and \`--autostart on\` from it), then restore the pre-update snapshot.

## Owner confirmation checklist (spec § 12.8)

Only the items this release touches.

- [ ] The packaged build starts on the work laptop; note every prompt (SmartScreen, antivirus, firewall, administrator rights).
- [ ] Look and feel: the screens are pleasant and clear.
- [ ] The 5–10 second add and edit feels right in real use.
- [ ] Referenced files open from the real OneDrive folder.
- [ ] Sign-in through the real Traefik and Authelia (personal server).
- [ ] Install on the phone; notifications on the real device.
- [ ] A printed page looks right on paper.
`;
}

function run(label: string, command: string, args: string[]): void {
  console.log(`\n== ${label}: ${command} ${args.join(' ')}`);
  const r = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`release stopped: ${label} failed with exit code ${r.status}`);
    process.exit(1);
  }
}

const git = (...args: string[]): string => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const argv = process.argv.slice(2);
  const version = argv[argv.indexOf('--version') + 1];
  const plan = argv.includes('--plan');
  if (!argv.includes('--version') || !version || !SEMVER.test(version)) {
    console.error('Usage: npm run release -- --version <x.y.z> [--plan]');
    process.exit(2);
  }
  if (plan) {
    console.log(`Release ${version}: npm ci; npm run check; npm run package; npm run test:package; then dist/release/${version}/.\n`);
    console.log(checklist(version));
    process.exit(0);
  }
  const problems: string[] = [];
  if (git('status', '--porcelain') !== '') problems.push('the working tree has uncommitted changes');
  if (APP_VERSION !== version) problems.push(`package.json has version ${APP_VERSION}, not ${version}`);
  if (git('tag', '--list', `v${version}`) !== '') problems.push(`the tag v${version} exists`);
  if (problems.length) {
    console.error(`release stopped:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  if (!existsSync(path.join(FIXTURES, `v${version}`))) {
    run('golden fixture (spec § 12.6 step 3)', 'npm', ['run', 'fixture']);
    console.log(`\nThe fixture v${version} was written. Commit it, then run the release command again.`);
    process.exit(1);
  }
  run('clean install', 'npm', ['ci']);
  run('every suite', 'npm', ['run', 'check']);
  run('package', 'npm', ['run', 'package']);
  run('packaged-build test', 'npm', ['run', 'test:package']);

  const out = path.join(ROOT, 'dist', 'release', version);
  mkdirSync(out, { recursive: true });
  const archive = archiveName(hostTarget(), version);
  writeFileSync(path.join(out, 'SHA256SUMS'), `${sha256(readFileSync(path.join(PACKAGE_DIR, archive)))}  ${archive}\n`);
  writeFileSync(path.join(out, 'release-notes.md'), releaseNotes(version, previousFixture(FIXTURES, version)));
  writeFileSync(path.join(out, 'checklist.md'), checklist(version));
  console.log(`\nRelease ${version} prepared at commit ${git('rev-parse', 'HEAD')}: ${out}`);
  console.log('Next: the steps in checklist.md. Nothing was tagged, pushed or uploaded.');
}
