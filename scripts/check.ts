// `npm run check` (spec § 12.8): runs every suite headless, prints a short summary, writes
// test-results/check-report.json and exits 0 only when every suite passed.
// A suite that ran zero tests, or skipped a test, fails (T-002 trap T2).
// `npm run check -- --suites api,migration` runs only the named suites, in the usual order (T-038:
// the CI jobs split the suites between them). Without `--suites` every suite runs.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { SCREENSHOT_SKIP_REASON, screenshotsSkipped } from '../e2e/check-image.ts';
import { checkLicences } from './licences.ts';
import { ROOT, runTypecheck } from './typecheck.ts';

const RESULTS = path.join(ROOT, 'test-results');
const LOGS = path.join(RESULTS, 'check');
const REPORT = path.join(RESULTS, 'check-report.json');
const require = createRequire(import.meta.url);
const ANSI_COLOUR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

interface Failure {
  suite: string;
  test: string;
  file?: string;
  line?: number;
  message: string;
  artefacts: string[];
}

interface SuiteResult {
  name: string;
  command: string;
  ok: boolean;
  /** What `count` counts: tests, files, packages or projects. */
  unit: string;
  count: number;
  failed: number;
  skipped: number;
  /** Of `skipped`, the ones allowed: the screenshot tests on Linux outside the check image (D-082). */
  allowedSkips?: number;
  durationMs: number;
  log: string;
  note?: string;
}

const suites: SuiteResult[] = [];
const failures: Failure[] = [];

const rel = (p: string): string => path.relative(ROOT, p).split(path.sep).join('/');

/** Child environment: no VALMU_ variable from the caller's shell reaches any suite. */
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.toUpperCase().startsWith('VALMU_')) env[k] = v;
  return { ...env, ...extra };
}

function run(bin: string, args: string[], extraEnv: Record<string, string> = {}): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [bin, ...args], {
    cwd: ROOT,
    env: childEnv(extraEnv),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? String(result.error) : ''}` };
}

function suite(name: string, command: string, body: (s: SuiteResult) => void): SuiteResult {
  const started = Date.now();
  const s: SuiteResult = { name, command, ok: false, unit: 'tests', count: 0, failed: 0, skipped: 0, durationMs: 0, log: '' };
  try {
    body(s);
  } catch (err) {
    s.ok = false;
    s.note = `check could not run this suite: ${String(err)}`;
    failures.push({ suite: name, test: '(suite)', message: s.note, artefacts: [] });
  }
  s.durationMs = Date.now() - started;
  suites.push(s);
  return s;
}

function writeLog(name: string, text: string): string {
  const file = path.join(LOGS, `${name}.log`);
  writeFileSync(file, text);
  return rel(file);
}

function requireTests(s: SuiteResult): void {
  if (s.count === 0) {
    s.ok = false;
    s.note = `no ${s.unit} found; a suite with zero ${s.unit} fails`;
    failures.push({ suite: s.name, test: '(suite)', message: s.note, artefacts: [s.log] });
  }
  const allowed = s.allowedSkips ?? 0;
  if (s.skipped > allowed) {
    s.ok = false;
    s.note = `${s.skipped - allowed} skipped; skipped tests are not allowed`;
  } else if (allowed > 0) {
    s.note = `${allowed} skipped by D-082: on Linux, screenshots are compared only inside the check image`;
  }
}

// --- suites ---------------------------------------------------------------------------------

function typecheck(): void {
  suite('typecheck', 'npm run typecheck', (s) => {
    const result = runTypecheck();
    s.unit = 'projects';
    s.count = result.projects;
    s.failed = result.errors.length;
    s.log = writeLog('typecheck', result.output);
    for (const e of result.errors) {
      failures.push({ suite: s.name, test: e.project, file: e.file, line: e.line, message: e.message, artefacts: [s.log] });
    }
    s.ok = s.failed === 0;
    requireTests(s);
  });
}

function lint(): void {
  suite('lint', 'npm run lint', (s) => {
    const biome = path.join(path.dirname(require.resolve('@biomejs/biome/package.json')), 'bin', 'biome');
    const { status, output } = run(biome, ['lint', '--error-on-warnings', '--reporter=json', '.']);
    s.unit = 'files';
    s.log = writeLog('lint', output);
    const start = output.indexOf('{"summary"');
    if (start < 0) throw new Error(`no JSON from biome (exit ${status}); see ${s.log}`);
    const json = JSON.parse(output.slice(start, output.lastIndexOf('}') + 1)) as {
      summary: { changed: number; unchanged: number };
      diagnostics: { severity: string; message: string; category?: string; location?: { path?: string; start?: { line: number } } }[];
    };
    s.count = json.summary.changed + json.summary.unchanged;
    const problems = json.diagnostics.filter((d) => d.severity === 'error' || d.severity === 'warning' || d.severity === 'fatal');
    s.failed = problems.length;
    for (const d of problems) {
      failures.push({
        suite: s.name,
        test: d.category ?? 'lint',
        ...(d.location?.path ? { file: d.location.path.split(path.sep).join('/') } : {}),
        ...(d.location?.start ? { line: d.location.start.line } : {}),
        message: d.message,
        artefacts: [s.log],
      });
    }
    s.ok = status === 0 && s.failed === 0;
    if (status !== 0 && s.failed === 0) failures.push({ suite: s.name, test: '(suite)', message: `biome exited ${status}`, artefacts: [s.log] });
    requireTests(s);
  });
}

function licences(): void {
  suite('licences', 'npm run licences', (s) => {
    const report = checkLicences(ROOT);
    s.unit = 'packages';
    s.count = report.checked.length;
    s.failed = report.violations.length;
    s.log = writeLog('licences', JSON.stringify(report, null, 2));
    for (const v of report.violations) {
      failures.push({ suite: s.name, test: `${v.name}@${v.version}`, file: rel(v.path), message: v.reason, artefacts: [s.log] });
    }
    s.ok = s.failed === 0;
    requireTests(s);
  });
}

interface VitestJson {
  numTotalTests: number;
  numPendingTests: number;
  numTodoTests: number;
  testResults: {
    name: string;
    status: string;
    message?: string;
    assertionResults: { fullName: string; status: string; failureMessages: string[]; location?: { line: number } }[];
  }[];
}

function vitest(project: 'unit' | 'api' | 'migration'): void {
  suite(project, `npm run test:${project}`, (s) => {
    const out = path.join(LOGS, `${project}.json`);
    const bin = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
    const { status, output } = run(bin, ['run', '--project', project, '--reporter=default', '--reporter=json', `--outputFile.json=${out}`]);
    s.log = writeLog(project, output);
    if (!existsSync(out)) throw new Error(`vitest wrote no JSON report (exit ${status}); see ${s.log}`);
    const json = JSON.parse(readFileSync(out, 'utf8')) as VitestJson;
    s.count = json.numTotalTests;
    s.skipped = json.numPendingTests + json.numTodoTests;
    for (const file of json.testResults) {
      const fileRel = rel(file.name);
      for (const a of file.assertionResults) {
        if (a.status === 'failed') {
          failures.push({
            suite: project,
            test: a.fullName,
            file: fileRel,
            ...(a.location ? { line: a.location.line } : {}),
            message: (a.failureMessages[0] ?? 'failed').split('\n').slice(0, 6).join('\n'),
            artefacts: [s.log],
          });
          s.failed++;
        } else if (a.status === 'skipped' || a.status === 'pending' || a.status === 'todo') {
          failures.push({ suite: project, test: a.fullName, file: fileRel, message: 'skipped', artefacts: [] });
        }
      }
      if (file.status === 'failed' && !file.assertionResults.some((a) => a.status === 'failed')) {
        failures.push({ suite: project, test: '(file)', file: fileRel, message: (file.message ?? 'file failed').slice(0, 800), artefacts: [s.log] });
        s.failed++;
      }
    }
    s.ok = status === 0 && s.failed === 0;
    if (status !== 0 && s.failed === 0) failures.push({ suite: project, test: '(suite)', message: `vitest exited ${status}`, artefacts: [s.log] });
    requireTests(s);
  });
}

function buildWeb(): boolean {
  const s = suite('build-web', 'npm run build:web', (s) => {
    const bin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
    const { status, output } = run(bin, ['build', '--config', 'apps/web/vite.config.ts']);
    s.unit = 'builds';
    s.count = 1;
    s.log = writeLog('build-web', output);
    s.ok = status === 0;
    if (!s.ok) {
      s.failed = 1;
      failures.push({ suite: s.name, test: '(build)', message: output.trim().split('\n').slice(-10).join('\n'), artefacts: [s.log] });
    }
  });
  return s.ok;
}

interface PwAnnotation {
  type: string;
  description?: string;
}
interface PwResult {
  status: string;
  error?: { message?: string };
  attachments: { name: string; path?: string }[];
  annotations?: PwAnnotation[];
}
interface PwSuite {
  title: string;
  suites?: PwSuite[];
  specs?: { title: string; file: string; line: number; tests: { status: string; annotations?: PwAnnotation[]; results: PwResult[] }[] }[];
}

function listFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [rel(full)];
  });
}

function e2e(webBuilt: boolean): void {
  suite('e2e', 'npm run test:e2e', (s) => {
    if (!webBuilt) throw new Error('skipped because build-web failed');
    const out = path.join(LOGS, 'e2e.json');
    const bin = path.join(path.dirname(require.resolve('@playwright/test/package.json')), 'cli.js');
    const { status, output } = run(bin, ['test', '--reporter=list,json'], {
      PLAYWRIGHT_JSON_OUTPUT_FILE: out,
      PLAYWRIGHT_JSON_OUTPUT_NAME: out,
    });
    s.log = writeLog('e2e', output);
    if (!existsSync(out)) throw new Error(`playwright wrote no JSON report (exit ${status}); see ${s.log}`);
    const json = JSON.parse(readFileSync(out, 'utf8')) as { suites: PwSuite[]; errors?: { message?: string }[] };
    const walk = (node: PwSuite, titles: string[]): void => {
      for (const child of node.suites ?? []) walk(child, [...titles, child.title]);
      for (const spec of node.specs ?? []) {
        for (const t of spec.tests) {
          s.count++;
          if (t.status === 'skipped') {
            s.skipped++;
            // D-082 (T-052 T2): the one allowed skip, and only where the test itself skips (Linux outside
            // the check image). Inside the check image, on Windows, or with another reason, a skip fails.
            const reasons = [...(t.annotations ?? []), ...t.results.flatMap((r) => r.annotations ?? [])];
            if (screenshotsSkipped() && reasons.some((a) => a.type === 'skip' && a.description === SCREENSHOT_SKIP_REASON)) {
              s.allowedSkips = (s.allowedSkips ?? 0) + 1;
              continue;
            }
            failures.push({ suite: 'e2e', test: spec.title, file: `e2e/${spec.file}`, line: spec.line, message: 'skipped', artefacts: [] });
          } else if (t.status === 'unexpected' || t.status === 'flaky') {
            s.failed++;
            const last = t.results[t.results.length - 1];
            const dirs = new Set(
              (last?.attachments ?? []).filter((a) => a.path).map((a) => path.dirname(a.path as string)),
            );
            const artefacts = [...dirs].flatMap(listFiles);
            failures.push({
              suite: 'e2e',
              test: [...titles.filter(Boolean), spec.title].join(' > '),
              file: `e2e/${spec.file}`,
              line: spec.line,
              message: (last?.error?.message ?? t.status).replace(ANSI_COLOUR, '').split('\n').slice(0, 8).join('\n'),
              artefacts,
            });
          }
        }
      }
    };
    for (const top of json.suites) walk(top, []);
    for (const err of json.errors ?? []) {
      s.failed++;
      failures.push({ suite: 'e2e', test: '(global)', message: (err.message ?? '').slice(0, 800), artefacts: [s.log] });
    }
    s.ok = status === 0 && s.failed === 0;
    if (status !== 0 && s.failed === 0) failures.push({ suite: 'e2e', test: '(suite)', message: `playwright exited ${status}`, artefacts: [s.log] });
    requireTests(s);
  });
}

// --- main -----------------------------------------------------------------------------------

const SUITE_NAMES = ['typecheck', 'lint', 'licences', 'unit', 'api', 'migration', 'build-web', 'e2e'] as const;

/** The suites to run: the list of `--suites a,b` (or `--suites=a,b`), else every suite. */
function chosenSuites(argv: string[]): Set<string> {
  const i = argv.findIndex((a) => a === '--suites' || a.startsWith('--suites='));
  if (i < 0) return new Set(SUITE_NAMES);
  const arg = argv[i] ?? '';
  const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : (argv[i + 1] ?? '');
  const names = value.split(',').map((n) => n.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(SUITE_NAMES as readonly string[]).includes(n));
  if (names.length === 0 || unknown.length > 0) {
    console.error(`check: --suites takes a list of ${SUITE_NAMES.join(', ')}; got "${value}"`);
    process.exit(2);
  }
  // The end-to-end suite runs on the built client.
  if (names.includes('e2e')) names.push('build-web');
  return new Set(names);
}

const chosen = chosenSuites(process.argv.slice(2));
const started = Date.now();
rmSync(RESULTS, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
mkdirSync(LOGS, { recursive: true });

if (chosen.has('typecheck')) typecheck();
if (chosen.has('lint')) lint();
if (chosen.has('licences')) licences();
if (chosen.has('unit')) vitest('unit');
if (chosen.has('api')) vitest('api');
if (chosen.has('migration')) vitest('migration');
if (chosen.has('build-web')) {
  const webBuilt = buildWeb();
  if (chosen.has('e2e')) e2e(webBuilt);
}

const ok = suites.every((s) => s.ok);
const report = {
  ok,
  startedAt: new Date(started).toISOString(),
  durationMs: Date.now() - started,
  suites,
  failures,
};
writeFileSync(REPORT, `${JSON.stringify(report, null, 2)}\n`);

console.log('\ncheck summary');
for (const s of suites) {
  const line = `  ${s.ok ? 'PASS' : 'FAIL'}  ${s.name.padEnd(10)} ${String(s.count).padStart(4)} ${s.unit.padEnd(8)} ${s.failed} failed  ${s.skipped} skipped  ${(s.durationMs / 1000).toFixed(1)}s`;
  console.log(s.note ? `${line}  (${s.note})` : line);
}
for (const f of failures) {
  console.log(`\n  ${f.suite}: ${f.test}${f.file ? `  [${f.file}${f.line ? `:${f.line}` : ''}]` : ''}`);
  console.log(`    ${f.message.split('\n').join('\n    ')}`);
  if (f.artefacts.length > 0) console.log(`    artefacts: ${f.artefacts.join(', ')}`);
}
console.log(`\ncheck: ${ok ? 'PASS' : 'FAIL'} in ${(report.durationMs / 1000).toFixed(1)}s; report ${rel(REPORT)}`);
process.exit(ok ? 0 : 1);
