// `npm run check:docker` (T-052, D-082): every suite of `npm run check` inside the check image
// (packaging/docker/check.Dockerfile), on the development PC, as the `docker-suites` jobs of CI run it.
//
//   npm run check:docker [-- --suites <list>] [--allow-dirty]
//
// Steps:
// 1. Refuses when the working tree differs from HEAD (`--allow-dirty` runs anyway): the image is built
//    from `git archive HEAD`, the committed files with LF line ends, as the CI checkout has them. So the
//    run uses the committed `-linux-docker` baselines and nothing else (T-052 T3).
// 2. Takes the check lock `%TEMP%\valmu-check.lock` (mkdir; the protocol of
//    .claude/skills/coordinate/verify.sh), waiting while another check holds it, up to 60 minutes. A
//    Docker check is a full check: it never runs beside another one. The lock is removed at the end,
//    on failure and on Ctrl+C.
// 3. Builds the image `valmu-check` and runs `npm run check` in the container `valmu-check-run`.
// 4. Copies into test-results/docker/: `test-results/` of the container (the check report, the logs and
//    the failure artefacts, the screenshots a test failed on included), and in `new-baselines/` every
//    screenshot baseline the run wrote because it was missing. A written baseline fails the run (T3).
//
// Exit code: that of `npm run check` in the container; 1 when a baseline was written; 2 on a usage error
// or a dirty tree; 3 when the lock was not free within 60 minutes; 4 when Docker is not running.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'test-results', 'docker');
const LOCK = path.join(os.tmpdir(), 'valmu-check.lock');
const IMAGE = 'valmu-check';
const CONTAINER = 'valmu-check-run';
const LOCK_WAIT_S = 3600;
const LOCK_POLL_S = 15;

// --- arguments ------------------------------------------------------------------------------

const argv = process.argv.slice(2);
let suites: string | undefined;
let allowDirty = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i] ?? '';
  if (a === '--allow-dirty') allowDirty = true;
  else if (a === '--suites') suites = argv[++i];
  else if (a.startsWith('--suites=')) suites = a.slice('--suites='.length);
  else {
    console.error(`check:docker: unknown argument "${a}"; usage: npm run check:docker [-- --suites <list>] [--allow-dirty]`);
    process.exit(2);
  }
}
if (suites !== undefined && !/^[a-z0-9-]+(,[a-z0-9-]+)*$/.test(suites)) {
  console.error(`check:docker: --suites takes a comma-separated list of suite names; got "${suites}"`);
  process.exit(2);
}

const say = (line: string) => console.log(`check:docker: ${line}`);

function git(args: string[]): string {
  const r = spawnSync('git', ['-C', ROOT, ...args], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

/** Runs `docker <args>` quietly; true when it exited 0. */
function dockerQuiet(args: string[]): boolean {
  return spawnSync('docker', args, { stdio: 'ignore', windowsHide: true }).status === 0;
}

/** Runs `docker <args>` with its output appended to `log`; resolves to its exit code. */
function dockerLogged(args: string[], log: string, stdin?: string): Promise<number> {
  const fd = openSync(log, 'a');
  const input = stdin === undefined ? 'ignore' : openSync(stdin, 'r');
  return new Promise((resolve) => {
    const child = spawn('docker', args, { stdio: [input, fd, fd], windowsHide: true });
    child.on('error', (err) => {
      writeFileSync(log, `\n${String(err)}\n`, { flag: 'a' });
      resolve(127);
    });
    child.on('close', (code) => {
      closeSync(fd);
      if (typeof input === 'number') closeSync(input);
      resolve(code ?? 1);
    });
  });
}

// --- 1. the tree ----------------------------------------------------------------------------

const dirty = git(['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean);
if (dirty.length > 0) {
  const list = dirty.slice(0, 10).map((l) => `  ${l}`).join('\n');
  if (!allowDirty) {
    console.error(`check:docker: the working tree differs from HEAD, and the image is built from HEAD only:\n${list}\nCommit first, or run with --allow-dirty to check HEAD anyway.`);
    process.exit(2);
  }
  say(`--allow-dirty: these changes are NOT in the image, which is built from HEAD:\n${list}`);
}
const head = git(['rev-parse', '--short', 'HEAD']).trim();

if (!dockerQuiet(['info'])) {
  console.error('check:docker: Docker does not answer (`docker info` failed). Start Docker Desktop.');
  process.exit(4);
}

// --- 2. the check lock ----------------------------------------------------------------------

let lockHeld = false;
function releaseLock(): void {
  if (lockHeld) rmSync(LOCK, { recursive: true, force: true });
  lockHeld = false;
}
process.on('exit', releaseLock);
let interrupted = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) {
  process.on(signal, () => {
    if (interrupted) return;
    interrupted = true;
    say(`${signal}: removing the container and the lock`);
    dockerQuiet(['rm', '-f', CONTAINER]);
    releaseLock();
    process.exit(130);
  });
}

async function takeLock(): Promise<void> {
  let waited = 0;
  for (;;) {
    try {
      mkdirSync(LOCK);
      lockHeld = true;
      writeFileSync(path.join(LOCK, 'owner'), `${ROOT} (docker check), since ${new Date().toISOString()}\n`);
      say(`lock taken after ${waited} s: ${LOCK}`);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    if (waited >= LOCK_WAIT_S) {
      let owner = 'unknown';
      try {
        owner = readFileSync(path.join(LOCK, 'owner'), 'utf8').trim();
      } catch {}
      console.error(`check:docker: LOCK BUSY for 60 min: ${LOCK}, held by: ${owner}`);
      process.exit(3);
    }
    if (waited === 0) say(`waiting for the check lock ${LOCK}`);
    await new Promise((r) => setTimeout(r, LOCK_POLL_S * 1000));
    waited += LOCK_POLL_S;
  }
}

// --- 3. build and run -----------------------------------------------------------------------

function listPngs(dir: string, base = dir): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listPngs(full, base);
    return name.endsWith('.png') && full.includes('-snapshots') ? [path.relative(base, full).split(path.sep).join('/')] : [];
  });
}

async function main(): Promise<number> {
  await takeLock();
  const started = Date.now();
  rmSync(OUT, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  mkdirSync(OUT, { recursive: true });
  const buildLog = path.join(OUT, 'build.log');
  const checkLog = path.join(OUT, 'check.log');

  // `git archive` gives the committed files as stored, with LF line ends (core.autocrlf off), and no .git.
  const context = path.join(OUT, 'context.tar');
  git(['-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', context, 'HEAD']);
  say(`building ${IMAGE} from HEAD ${head}; output in ${path.relative(ROOT, buildLog)}`);
  const built = await dockerLogged(['build', '-f', 'packaging/docker/check.Dockerfile', '-t', IMAGE, '-'], buildLog, context);
  rmSync(context, { force: true });
  if (built !== 0) {
    say(`docker build exited ${built}; last lines of ${path.relative(ROOT, buildLog)}:`);
    console.log(readFileSync(buildLog, 'utf8').split('\n').slice(-25).join('\n'));
    return built;
  }

  dockerQuiet(['rm', '-f', CONTAINER]);
  const command = ['npm', 'run', 'check', ...(suites ? ['--', '--suites', suites] : [])];
  say(`running \`${command.join(' ')}\` in ${CONTAINER}; output in ${path.relative(ROOT, checkLog)}`);
  const code = await dockerLogged(['run', '--name', CONTAINER, IMAGE, ...command], checkLog);

  // --- 4. results out of the stopped container ---
  dockerQuiet(['cp', `${CONTAINER}:/repo/test-results`, path.join(OUT, 'test-results')]);
  const after = path.join(OUT, 'e2e-after');
  dockerQuiet(['cp', `${CONTAINER}:/repo/e2e`, after]);
  dockerQuiet(['rm', '-f', CONTAINER]);
  const written = listPngs(after).filter((f) => !existsSync(path.join(ROOT, 'e2e', f)));
  for (const f of written) {
    const target = path.join(OUT, 'new-baselines', 'e2e', f);
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(path.join(after, f), target);
  }
  rmSync(after, { recursive: true, force: true });

  const log = readFileSync(checkLog, 'utf8');
  const summary = log.indexOf('\ncheck summary');
  console.log(summary >= 0 ? log.slice(summary + 1).trimEnd() : log.split('\n').slice(-25).join('\n'));
  for (const f of written) say(`NEW BASELINE written by the run (fails it): test-results/docker/new-baselines/e2e/${f}`);
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  const result = code !== 0 ? code : written.length > 0 ? 1 : 0;
  say(`exit ${result} (check in the container: ${code}) after ${minutes} min, HEAD ${head}; results in test-results/docker/`);
  return result;
}

main().then(
  (code) => {
    releaseLock();
    process.exit(code);
  },
  (err) => {
    console.error(`check:docker: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    dockerQuiet(['rm', '-f', CONTAINER]);
    releaseLock();
    process.exit(1);
  },
);
