// `npm run package` (`T-018` O1, D-020, spec § 3.2, § 12.7): builds the self-contained package of
// the app for each target into dist/package/:
//
//   valmu-<version>-<target>/            the folder that is unpacked into app/<version>
//     start.cmd | start.sh, valmu.service
//     runtime/node(.exe), runtime/LICENSE   the official Node.js runtime, unchanged
//     app/server.mjs                        the server, one plain JavaScript file, build kind production
//     app/launcher.mjs, app/tray.ps1        the launcher (tray script on Windows only)
//     app/web/                              the built client
//     app/node_modules/better-sqlite3/      lib/, the one prebuilt native module, package.json, LICENSE
//     THIRD-PARTY-NOTICES.md, README.txt, build-info.json
//   valmu-<version>-win-x64.zip | valmu-<version>-<linux target>.tar.gz
//
// Usage: npm run package [-- --target win-x64|linux-x64|linux-arm64|all ...]
// Default target: the machine's own platform. The first run downloads the Node.js runtime (see
// packaging/runtime.json); later runs use dist/runtime-cache/ and check it again.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { build, type Plugin } from 'vite';
import { type ArchiveEntry, writeTarGz, writeZip } from './package/archive.ts';
import { collectPackages, type NoticePackage, noticeProblems, readNoticePackage, renderNotices, snowballStemmersNotice, withStandardText } from './package/notices.ts';
import { APP_VERSION, archiveName, hostTarget, PACKAGE_DIR, packageName, ROOT } from './package/names.ts';
import { getRuntime, sha256, type Target, TARGETS } from './package/runtime.ts';

export { APP_VERSION, archiveName, hostTarget, PACKAGE_DIR, packageName, ROOT };

const STAGE = path.join(PACKAGE_DIR, '.stage');
const CACHE = path.join(ROOT, 'dist', 'runtime-cache');
const BUILD_INFO_SOURCE = path.join(ROOT, 'apps', 'server', 'src', 'build-info.ts').replace(/\\/g, '/');

/** Native module file of better-sqlite3 for a target. */
const nativeName = (target: Target): string => `${target.replace(/^win-/, 'win32-')}.node`;

/** Replaces the build kind with `production` (D-023); fails unless exactly one replacement is made. */
function productionBuildKind(): Plugin {
  let replaced = 0;
  return {
    name: 'valmu-production-build-kind',
    // Before the TypeScript transform, which removes the type annotation the pattern includes.
    enforce: 'pre',
    transform(code, id) {
      if (id.replace(/\\/g, '/') !== BUILD_INFO_SOURCE) return null;
      const pattern = /(export const BUILD_KIND: 'development' \| 'production' = )'development';/g;
      const out = code.replace(pattern, (_m, head: string) => {
        replaced++;
        return `${head}'production';`;
      });
      return out;
    },
    buildEnd() {
      if (replaced !== 1) this.error(`expected one BUILD_KIND declaration in ${BUILD_INFO_SOURCE}, replaced ${replaced}`);
    },
  };
}

/** Records every module ID that a build loads, for the notices file. */
function moduleCollector(into: Set<string>): Plugin {
  return {
    name: 'valmu-module-collector',
    generateBundle() {
      for (const id of this.getModuleIds()) into.add(id);
    },
  };
}

async function bundleNode(entry: string, fileName: string, modules: Set<string>, plugins: Plugin[] = []): Promise<void> {
  await build({
    configFile: false,
    root: ROOT,
    logLevel: 'warn',
    publicDir: false,
    plugins: [...plugins, moduleCollector(modules)],
    ssr: { noExternal: true, external: ['better-sqlite3'], target: 'node' },
    build: {
      ssr: entry,
      outDir: STAGE,
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      sourcemap: false,
      copyPublicDir: false,
      rollupOptions: {
        external: ['better-sqlite3', /^node:/],
        onwarn(warning, warn) {
          // zod 4 has `@__PURE__` comments that Rollup cannot place; harmless, and noise in the output.
          if (warning.code === 'INVALID_ANNOTATION') return;
          warn(warning);
        },
        output: { format: 'es', entryFileNames: fileName, inlineDynamicImports: true },
      },
    },
  });
}

export interface StageResult {
  serverModules: Set<string>;
  clientModules: Set<string>;
}

/** Builds the client and bundles the server and the launcher into dist/package/.stage/. */
export async function buildStage(): Promise<StageResult> {
  rmSync(STAGE, { recursive: true, force: true });
  mkdirSync(STAGE, { recursive: true });
  const clientModules = new Set<string>();
  await build({
    configFile: path.join(ROOT, 'apps', 'web', 'vite.config.ts'),
    logLevel: 'warn',
    plugins: [moduleCollector(clientModules)],
    build: {
      outDir: path.join(STAGE, 'web'),
      emptyOutDir: true,
      // The client is one chunk by design; the size warning and zod's comment warning are noise here.
      chunkSizeWarningLimit: 4096,
      rollupOptions: { onwarn: (warning, warn) => (warning.code === 'INVALID_ANNOTATION' ? undefined : warn(warning)) },
    },
  });
  const serverModules = new Set<string>();
  await bundleNode(path.join(ROOT, 'apps', 'server', 'src', 'main.ts'), 'server.mjs', serverModules, [productionBuildKind()]);
  await bundleNode(path.join(ROOT, 'packaging', 'launcher.ts'), 'launcher.mjs', serverModules, [productionBuildKind()]);
  return { serverModules, clientModules };
}

function filesUnder(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    return d.isDirectory() ? filesUnder(full, base) : [path.relative(base, full).split(path.sep).join('/')];
  });
}

const crlf = (text: string): string => text.replace(/\r?\n/g, '\r\n');
const lf = (text: string): string => text.replace(/\r\n/g, '\n');

function gitInfo(): { commit: string; dirty: boolean; time: Date } {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim() !== '';
    const time = new Date(execFileSync('git', ['log', '-1', '--format=%cI'], { cwd: ROOT, encoding: 'utf8' }).trim());
    return { commit, dirty, time };
  } catch {
    return { commit: 'unknown', dirty: true, time: new Date() };
  }
}

function readme(target: Target, nodeVersion: string): string {
  const win = target.startsWith('win');
  return `Valmu ${APP_VERSION} (${target})

${win ? `Start: double-click start.cmd. Valmu starts, opens in your browser at
http://127.0.0.1:4870/ and shows an icon in the notification area. Starting
it again opens the running Valmu. The console window closes when Valmu runs; it
stays open with the error when the start fails.

The icon's menu (right-click; Windows may keep the icon behind the arrow of the
notification area): "Show console" opens a window with the log, "Start at login"
turns starting with Windows on and off, "Quit Valmu" stops Valmu. After an
update, turn "Start at login" on again from the new version.
"start.cmd --help" lists the same as commands.` : `Start: ./start.sh, or the systemd user service in valmu.service (the file
says how to install it). Valmu listens on http://127.0.0.1:4870/ .`}

Nothing is installed and no administrator rights are needed. The server listens
on 127.0.0.1 only and makes no network calls. Data: ${win ? '%LOCALAPPDATA%\\Valmu' : '~/.local/share/valmu'}
(VALMU_DATA_DIR changes it; never a synced or network folder).

Updating: unpack each version into its own folder next to the previous one and
start the new one; keep the previous folder for a rollback (spec 12.7).

Contents
  ${win ? 'start.cmd, app\\launcher.mjs, app\\tray.ps1   launcher and tray icon' : 'start.sh, valmu.service             start script and systemd user service'}
  runtime${win ? '\\node.exe' : '/node'}      Node.js ${nodeVersion}, the official build, unchanged
  app${win ? '\\' : '/'}server.mjs           the server
  app${win ? '\\' : '/'}web                  the browser client
  app${win ? '\\' : '/'}node_modules         better-sqlite3 with its prebuilt native module
  THIRD-PARTY-NOTICES.md     licences of the bundled software
  build-info.json            version, commit and the SHA-256 of every file
`;
}

/**
 * The message of a failed load check. When the runtime could not be started at all (no execute
 * permission, a missing file, a binary of another platform), `spawnSync` gives no exit status and
 * the cause is only in `error`; the first CI run printed `load check failed: undefined` (T-018 L29).
 */
export function loadCheckFailure(
  node: string,
  r: { status: number | null; signal?: NodeJS.Signals | null; error?: Error; stdout?: string | null; stderr?: string | null },
): string {
  const parts = [`load check failed: ${node}`];
  if (r.error) parts.push(`could not run it: ${r.error.message}`);
  if (r.status !== null) parts.push(`exit code ${r.status}`);
  if (r.signal) parts.push(`signal ${r.signal}`);
  const output = `${r.stderr ?? ''}${r.stdout ?? ''}`.trim();
  if (output) parts.push(`output:\n${output}`);
  return parts.join('; ');
}

export interface PackageResult {
  target: Target;
  dir: string;
  archive: string;
  folderBytes: number;
  archiveBytes: number;
  packages: number;
  loadCheck: string | undefined;
}

export async function packageTarget(target: Target, stage: StageResult, log: (line: string) => void): Promise<PackageResult> {
  const name = packageName(target);
  const out = path.join(PACKAGE_DIR, name);
  const archive = path.join(PACKAGE_DIR, archiveName(target));
  rmSync(out, { recursive: true, force: true });
  rmSync(archive, { force: true });
  mkdirSync(out, { recursive: true });
  const win = target.startsWith('win');
  const git = gitInfo();
  const modes = new Map<string, number>();
  const put = (rel: string, data: Buffer | string, mode?: number): void => {
    const file = path.join(out, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
    if (mode !== undefined) {
      modes.set(rel, mode);
      // The folder is what the load check runs, what the Docker image copies and what the packaged-build
      // test starts, so its files need the mode too, not only the archive entries (T-018 L29). On
      // Windows this changes only the read-only flag, which 0o755 leaves off.
      chmodSync(file, mode);
    }
  };

  // 1. Runtime.
  const runtime = await getRuntime(ROOT, target, CACHE, log);
  put(win ? 'runtime/node.exe' : 'runtime/node', runtime.binary, 0o755);
  put('runtime/LICENSE', runtime.licence);

  // 2. App: bundles, client, the runtime files of better-sqlite3 for this target only.
  put('app/server.mjs', readFileSync(path.join(STAGE, 'server.mjs')));
  put('app/launcher.mjs', readFileSync(path.join(STAGE, 'launcher.mjs')));
  cpSync(path.join(STAGE, 'web'), path.join(out, 'app', 'web'), { recursive: true });
  const bsSrc = path.join(ROOT, 'node_modules', 'better-sqlite3');
  const bsOut = path.join(out, 'app', 'node_modules', 'better-sqlite3');
  for (const item of ['package.json', 'LICENSE', 'lib']) cpSync(path.join(bsSrc, item), path.join(bsOut, item), { recursive: true });
  const native = path.join(bsSrc, 'prebuilds', nativeName(target));
  if (!existsSync(native)) throw new Error(`missing ${native}; run npm ci`);
  put(`app/node_modules/better-sqlite3/prebuilds/${nativeName(target)}`, readFileSync(native));

  // 3. Launcher files.
  if (win) {
    put('start.cmd', crlf(readFileSync(path.join(ROOT, 'packaging', 'windows', 'start.cmd'), 'utf8')));
    put('app/tray.ps1', crlf(readFileSync(path.join(ROOT, 'packaging', 'windows', 'tray.ps1'), 'utf8')));
  } else {
    put('start.sh', lf(readFileSync(path.join(ROOT, 'packaging', 'linux', 'start.sh'), 'utf8')), 0o755);
    put('valmu.service', lf(readFileSync(path.join(ROOT, 'packaging', 'linux', 'valmu.service'), 'utf8')));
  }

  // 4. Notices: every npm package in the bundles, better-sqlite3 (copied as files), the CSS
  //    generator Tailwind (its base styles are in the client CSS) and the Node.js runtime.
  const standardTexts = { 'Apache-2.0': readFileSync(path.join(ROOT, 'packaging', 'licences', 'Apache-2.0.txt'), 'utf8') };
  // T-028: the Finnish stemmer ships no licence file; exact copies of its upstream texts are kept in
  // the repository with where they came from (checked by a SHA-256 in scripts/test/package.test.ts).
  const packageTexts = { 'snowball-stemmers@0.6.0': snowballStemmersNotice(ROOT) };
  const packages: NoticePackage[] = collectPackages(
    [
      { usedIn: 'server', moduleIds: stage.serverModules },
      { usedIn: 'client', moduleIds: stage.clientModules },
    ],
    standardTexts,
    packageTexts,
  );
  const extra = [
    withStandardText(readNoticePackage(bsSrc, 'server (native module)'), standardTexts),
    withStandardText(readNoticePackage(path.join(ROOT, 'node_modules', 'tailwindcss'), 'client (generated CSS)'), standardTexts),
  ];
  for (const p of extra) {
    const seen = packages.find((q) => q.name === p.name && q.version === p.version);
    if (seen) seen.usedIn.push(...p.usedIn.filter((u) => !seen.usedIn.includes(u)));
    else packages.push(p);
  }
  packages.sort((a, b) => a.name.localeCompare(b.name));
  const problems = noticeProblems(packages);
  if (problems.length) throw new Error(`notices:\n  ${problems.join('\n  ')}`);
  const nodeEntry: NoticePackage = {
    name: 'Node.js',
    version: runtime.version,
    licence: 'MIT (with the licences of its bundled components)',
    usedIn: ['runtime'],
    homepage: 'https://nodejs.org/',
    licenceFiles: [{ file: 'runtime/LICENSE', text: runtime.licence.toString('utf8').replace(/\r\n/g, '\n').trim() }],
  };
  const all = [nodeEntry, ...packages];
  put('THIRD-PARTY-NOTICES.md', win ? crlf(renderNotices(APP_VERSION, all)) : renderNotices(APP_VERSION, all));
  put('README.txt', win ? crlf(readme(target, runtime.version)) : readme(target, runtime.version));

  // 5. build-info.json: what this package is, and the SHA-256 of every other file.
  const files = filesUnder(out).sort();
  const hashes: Record<string, string> = {};
  for (const f of files) hashes[f] = sha256(readFileSync(path.join(out, f)));
  const info = {
    app: 'valmu',
    version: APP_VERSION,
    build: 'production',
    target,
    commit: git.commit,
    dirty: git.dirty,
    commitTime: git.time.toISOString(),
    node: { version: runtime.version, archiveSha256: runtime.archiveSha256, binarySha256: runtime.binarySha256 },
    notices: all.map((p) => `${p.name}@${p.version}`),
    files: hashes,
  };
  put('build-info.json', `${JSON.stringify(info, null, 2)}\n`);

  // 6. Load check: the bundled runtime loads the native module from the package itself.
  let loadCheck: string | undefined;
  if (target === hostTarget()) {
    const node = path.join(out, win ? 'runtime/node.exe' : 'runtime/node');
    const r = spawnSync(node, ['-e',
      `const D=require(${JSON.stringify(path.join(bsOut, 'lib', 'index.js'))});const db=new D(':memory:');` +
      `console.log(process.version+' sqlite '+db.prepare('select sqlite_version() v').get().v);db.close();`], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(loadCheckFailure(node, r));
    loadCheck = r.stdout.trim();
  }

  // 7. Archive: one top folder, named like the package.
  const entries: ArchiveEntry[] = [{ name: `${name}/` }];
  const dirs = new Set<string>();
  for (const f of filesUnder(out).sort()) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i++) {
      const d = `${name}/${parts.slice(0, i).join('/')}/`;
      if (!dirs.has(d)) {
        dirs.add(d);
        entries.push({ name: d });
      }
    }
    const mode = modes.get(f);
    entries.push({ name: `${name}/${f}`, data: readFileSync(path.join(out, f)), ...(mode === undefined ? {} : { mode }) });
  }
  writeFileSync(archive, win ? writeZip(entries, git.time) : writeTarGz(entries, git.time));

  const folderBytes = filesUnder(out).reduce((n, f) => n + statSync(path.join(out, f)).size, 0);
  return { target, dir: out, archive, folderBytes, archiveBytes: statSync(archive).size, packages: all.length, loadCheck };
}

export function parseTargets(argv: readonly string[]): Target[] {
  const targets: Target[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--target') throw new Error(`unknown argument "${argv[i]}"`);
    const value = argv[++i];
    if (value === 'all') targets.push(...TARGETS);
    else if (value && (TARGETS as readonly string[]).includes(value)) targets.push(value as Target);
    else throw new Error(`--target needs one of ${TARGETS.join(', ')} or all`);
  }
  return targets.length ? [...new Set(targets)] : [hostTarget()];
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const targets = parseTargets(process.argv.slice(2));
  const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`;
  const log = (line: string): void => console.log(line);
  log(`package: valmu ${APP_VERSION}, targets ${targets.join(', ')}`);
  const stage = await buildStage();
  for (const target of targets) {
    const r = await packageTarget(target, stage, log);
    log(`Built ${r.dir}`);
    log(`  folder ${mb(r.folderBytes)}, archive ${mb(r.archiveBytes)} (${path.basename(r.archive)}), notices ${r.packages} packages`);
    if (r.loadCheck) log(`  load check with the bundled runtime: ${r.loadCheck}`);
  }
  rmSync(STAGE, { recursive: true, force: true });
}
