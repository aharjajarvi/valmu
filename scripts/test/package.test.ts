// Unit tests of the package command's parts (`T-018`): archives, notices, the runtime checksum
// list, the target list and the launcher's pure logic. The packaged build itself is tested by
// `npm run test:package` (scripts/package-test.ts).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  failedStartCode,
  lastLines,
  newestLogFile,
  parseArgs,
  parseServerLine,
  parseTrayCommand,
  startupDir,
  startupFileContent,
  startupFileTarget,
  trayKind,
  UsageError,
} from '../../packaging/launcher-core.ts';
import { archiveName, loadCheckFailure, packageName, parseTargets } from '../package.ts';
import { readTarGz, readZip, writeTarGz, writeZip } from '../package/archive.ts';
import { collectPackages, noticeProblems, packageRootOf, renderNotices, SNOWBALL_STEMMERS_FILES, SNOWBALL_STEMMERS_TEXTS, snowballStemmersNotice } from '../package/notices.ts';
import { sumFor } from '../package/runtime.ts';
import { checklist, compareVersions, previousFixture, releaseNotes } from '../release.ts';

const MTIME = new Date('2026-11-13T10:20:30Z');
const big = Buffer.from('Valmu '.repeat(5000));

describe('archives', () => {
  it('a zip round-trips names, contents and Unix modes', () => {
    const zip = writeZip(
      [{ name: 'pkg/' }, { name: 'pkg/runtime/node', data: big, mode: 0o755 }, { name: 'pkg/README.txt', data: Buffer.from('hello') }],
      MTIME,
      { unix: true },
    );
    const entries = readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['pkg/', 'pkg/runtime/node', 'pkg/README.txt']);
    expect(entries[1]?.data.equals(big)).toBe(true);
    expect(entries[1]?.mode).toBe(0o755);
    expect(entries[2]?.data.toString()).toBe('hello');
    expect(entries[2]?.mode).toBe(0o644);
    // Compressible content is deflated.
    expect(zip.length).toBeLessThan(big.length / 10);
  });

  it('a Windows zip records no Unix modes, and the reader can pick single entries', () => {
    const zip = writeZip([{ name: 'a.txt', data: Buffer.from('a') }, { name: 'b.txt', data: Buffer.from('b') }], MTIME);
    const entries = readZip(zip, new Set(['b.txt']));
    expect(entries).toEqual([{ name: 'b.txt', data: Buffer.from('b'), mode: undefined }]);
  });

  it('a damaged zip entry fails its CRC check', () => {
    const zip = writeZip([{ name: 'a.txt', data: Buffer.from('abcdef') }], MTIME);
    const at = zip.indexOf(Buffer.from('abcdef'));
    zip[at] = 'x'.charCodeAt(0);
    expect(() => readZip(zip)).toThrow(/CRC or size mismatch/);
  });

  it('a tar.gz round-trips modes and a path longer than 100 bytes', () => {
    const long = `valmu-0.0.0-linux-x64/app/web/assets/${'a'.repeat(90)}/file.js`;
    const tgz = writeTarGz(
      [{ name: 'valmu-0.0.0-linux-x64/' }, { name: 'valmu-0.0.0-linux-x64/runtime/node', data: big, mode: 0o755 }, { name: long, data: Buffer.from('x') }],
      MTIME,
    );
    const entries = readTarGz(tgz);
    expect(entries.map((e) => [e.name, e.mode])).toEqual([
      ['valmu-0.0.0-linux-x64/runtime/node', 0o755],
      [long, 0o644],
    ]);
    expect(entries[0]?.data.equals(big)).toBe(true);
  });

  it('refuses unsafe paths', () => {
    expect(() => writeZip([{ name: '../evil', data: Buffer.from('') }], MTIME)).toThrow(/unsafe/);
    expect(() => writeTarGz([{ name: '/etc/passwd', data: Buffer.from('') }], MTIME)).toThrow(/unsafe/);
  });
});

describe('notices', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });

  function fakePackage(name: string, licence: string, licenceText?: string): string {
    const root = path.join(dir, 'node_modules', ...name.split('/'));
    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, version: '1.2.3', license: licence }));
    if (licenceText !== undefined) writeFileSync(path.join(root, 'LICENSE'), licenceText);
    return root;
  }

  it('finds the package root of a module ID by its last node_modules segment', () => {
    expect(packageRootOf('/r/node_modules/hono/dist/index.js')).toBe('/r/node_modules/hono');
    expect(packageRootOf('C:\\r\\node_modules\\@hono\\node-server\\dist\\x.mjs')).toBe('C:/r/node_modules/@hono/node-server');
    expect(packageRootOf('/r/node_modules/a/node_modules/b/x.js?commonjs-proxy')).toBe('/r/node_modules/a/node_modules/b');
    expect(packageRootOf('/r/apps/server/src/main.ts')).toBeUndefined();
    expect(packageRootOf('\0vite/preload-helper.js')).toBeUndefined();
  });

  it('collects each package once with every place it is used, and renders its licence text', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-notices-'));
    const zod = fakePackage('zod', 'MIT', 'MIT License\n\nCopyright (c) Zod authors');
    const scoped = fakePackage('@x/y', 'Apache-2.0', 'Apache licence text');
    const packages = collectPackages([
      { usedIn: 'server', moduleIds: [path.join(zod, 'index.js'), path.join(scoped, 'a.js')] },
      { usedIn: 'client', moduleIds: [path.join(zod, 'v4', 'index.js')] },
    ]);
    expect(packages.map((p) => [p.name, p.usedIn])).toEqual([
      ['@x/y', ['server']],
      ['zod', ['server', 'client']],
    ]);
    expect(noticeProblems(packages)).toEqual([]);
    const text = renderNotices('1.0.0', packages);
    expect(text).toContain('| zod | 1.2.3 | MIT | server, client |');
    expect(text).toContain('Copyright (c) Zod authors');
  });

  it('stops on an unapproved licence and on a package without licence text', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-notices-'));
    const gpl = fakePackage('gpl-thing', 'GPL-3.0', 'GPL text');
    const bare = fakePackage('bare', 'MIT');
    const packages = collectPackages([{ usedIn: 'server', moduleIds: [path.join(gpl, 'i.js'), path.join(bare, 'i.js')] }]);
    expect(noticeProblems(packages)).toEqual(['bare@1.2.3: no licence text in the package', 'gpl-thing@1.2.3: licence "GPL-3.0" is not approved']);
  });

  it('gives the standard text to a package without a licence file, and says so', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-notices-'));
    const bare = fakePackage('drizzle-like', 'Apache-2.0');
    const packages = collectPackages([{ usedIn: 'server', moduleIds: [path.join(bare, 'i.js')] }], { 'Apache-2.0': 'Apache License\nVersion 2.0' });
    expect(noticeProblems(packages)).toEqual([]);
    expect(renderNotices('1.0.0', packages)).toContain('The package contains no licence file; the standard text of Apache-2.0 follows.');
  });

  it('gives the text kept in the repository to that version of a package without a licence file, and says so (T-028)', () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-notices-'));
    const bare = fakePackage('stemmer-like', 'ISC');
    const texts = { 'stemmer-like@1.2.3': { file: 'packaging/licences/stemmer-like-1.2.3.txt', text: 'ISC License\r\n\r\nCopyright (c) Someone' } };
    const packages = collectPackages([{ usedIn: 'server', moduleIds: [path.join(bare, 'i.js')] }], {}, texts);
    expect(noticeProblems(packages)).toEqual([]);
    const text = renderNotices('1.0.0', packages);
    expect(text).toContain('The package contains no licence file; the text kept for it in the Valmu repository follows.');
    expect(text).toContain('ISC License\n\nCopyright (c) Someone');
    // Another version gets nothing, and stops the build.
    expect(noticeProblems(collectPackages([{ usedIn: 'server', moduleIds: [path.join(bare, 'i.js')] }], {}, { 'stemmer-like@9.9.9': texts['stemmer-like@1.2.3'] }))).toEqual([
      'stemmer-like@1.2.3: no licence text in the package',
    ]);
  });

  it('the upstream licence texts kept for snowball-stemmers 0.6.0 are the exact files retrieved (T-028): their SHA-256 has not changed', () => {
    const root = path.resolve(import.meta.dirname, '..', '..');
    for (const [name, sha] of Object.entries(SNOWBALL_STEMMERS_FILES)) {
      const text = readFileSync(path.join(root, SNOWBALL_STEMMERS_TEXTS, name), 'utf8').replace(/\r\n/g, '\n');
      expect(createHash('sha256').update(text).digest('hex'), name).toBe(sha);
    }
    const notice = snowballStemmersNotice(root).text;
    expect(notice).toContain('Copyright (c) 2018, Oleg Mazko');
    expect(notice).toContain('Copyright (c) 2001, Dr Martin Porter');
  });
});

describe('runtime and targets', () => {
  it('reads a checksum from SHASUMS256.txt', () => {
    const sums = `${'a'.repeat(64)}  node-v1-win-x64.zip\n${'b'.repeat(64)}  win-x64/node.exe\n`;
    expect(sumFor(sums, 'win-x64/node.exe')).toBe('b'.repeat(64));
    expect(sumFor(sums, 'node-v1-linux-x64.tar.gz')).toBeUndefined();
  });

  it('names packages and archives by version and target', () => {
    expect(packageName('win-x64', '1.2.3')).toBe('valmu-1.2.3-win-x64');
    expect(archiveName('win-x64', '1.2.3')).toBe('valmu-1.2.3-win-x64.zip');
    expect(archiveName('linux-arm64', '1.2.3')).toBe('valmu-1.2.3-linux-arm64.tar.gz');
    expect(parseTargets(['--target', 'all'])).toEqual(['win-x64', 'linux-x64', 'linux-arm64']);
    expect(() => parseTargets(['--target', 'mac'])).toThrow(/--target needs/);
  });

  // T-018 L29: the first CI run printed `load check failed: undefined` because the runtime could not
  // be started at all and the cause was only in `spawnSync(...).error`.
  it('a failed load check names the cause when the runtime cannot be started', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'valmu-loadcheck-test-'));
    try {
      const missing = path.join(dir, 'runtime', 'node');
      const r = spawnSync(missing, ['-e', '0'], { encoding: 'utf8' });
      expect(r.status).toBeNull();
      const message = loadCheckFailure(missing, r);
      expect(message).toContain(missing);
      expect(message).toMatch(/could not run it: .*ENOENT/);
      expect(message).not.toContain('undefined');
      if (process.platform !== 'win32') {
        // The defect itself: a runtime written without its execute bit.
        const noExec = path.join(dir, 'node-no-exec');
        writeFileSync(noExec, '#!/bin/sh\nexit 0\n', { mode: 0o644 });
        expect(loadCheckFailure(noExec, spawnSync(noExec, [], { encoding: 'utf8' }))).toMatch(/could not run it: .*EACCES/);
      }
      expect(loadCheckFailure('node', { status: 1, stdout: '', stderr: 'Error: no such module\n' })).toBe('load check failed: node; exit code 1; output:\nError: no such module');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('launcher', () => {
  it('parses its options', () => {
    expect(parseArgs([])).toEqual({ kind: 'start' });
    expect(parseArgs(['--foreground'])).toEqual({ kind: 'foreground' });
    expect(parseArgs(['--console'])).toEqual({ kind: 'console' });
    expect(parseArgs(['--login'])).toEqual({ kind: 'login' });
    expect(parseArgs(['--background'])).toEqual({ kind: 'background' });
    expect(parseArgs(['--autostart', 'status'])).toEqual({ kind: 'autostart', action: 'status' });
    expect(parseArgs(['--stop'])).toEqual({ kind: 'stop' });
    expect(() => parseArgs(['--autostart'])).toThrow(UsageError);
    expect(() => parseArgs(['--login', 'x'])).toThrow(UsageError);
    expect(() => parseArgs(['--nope'])).toThrow(UsageError);
  });

  it('writes a start-at-login file that points at its own package, and reads it back', () => {
    const content = startupFileContent('C:\\Apps\\Valmu\\app\\0.1.0', '0.1.0');
    // "cmd /c": "start" alone runs a .cmd file with "cmd /k" and leaves a window open after login.
    expect(content).toContain('start "" /min cmd /c ""C:\\Apps\\Valmu\\app\\0.1.0\\start.cmd" --login"\r\n');
    expect(startupFileTarget(content)).toBe('C:\\Apps\\Valmu\\app\\0.1.0');
    // The code page is set before the line with the path, which can have letters outside ASCII.
    expect(content.indexOf('chcp 65001')).toBeGreaterThan(0);
    expect(content.indexOf('chcp 65001')).toBeLessThan(content.indexOf('start ""'));
    // A file written before the "cmd /c" fix is still recognised, so "--autostart on" replaces it.
    expect(startupFileTarget('@echo off\r\nstart "" /min "C:\\Old\\start.cmd" --login\r\n')).toBe('C:\\Old');
    expect(startupFileTarget('@echo off\r\n')).toBeUndefined();
  });

  it('uses the stand-in Startup folder when VALMU_STARTUP_DIR is set', () => {
    expect(startupDir({ VALMU_STARTUP_DIR: 'C:\\tmp\\startup', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })).toBe(path.resolve('C:\\tmp\\startup'));
    expect(startupDir({ APPDATA: 'C:\\Users\\u\\AppData\\Roaming' })).toBe(
      'C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup',
    );
  });

  it('chooses the tray: the real one on Windows, the stand-in when asked, none elsewhere', () => {
    expect(trayKind({}, 'win32')).toBe('system');
    expect(trayKind({}, 'linux')).toBe('none');
    expect(trayKind({ VALMU_TRAY: 'log' }, 'win32')).toBe('log');
    expect(trayKind({ VALMU_TRAY: 'system' }, 'linux')).toBe('none');
    expect(() => trayKind({ VALMU_TRAY: 'balloon' }, 'win32')).toThrow(UsageError);
  });

  it('reads the server lines it acts on, and the tray commands', () => {
    expect(parseServerLine('{"level":"info","msg":"listening","url":"http://127.0.0.1:4870/","port":4870}')).toEqual({
      kind: 'listening',
      url: 'http://127.0.0.1:4870/',
    });
    expect(parseServerLine('{"msg":"already running","url":"http://127.0.0.1:4870/"}')).toEqual({ kind: 'already-running', url: 'http://127.0.0.1:4870/' });
    expect(parseServerLine('not json')).toEqual({ kind: 'other' });
    expect(parseTrayCommand(' Quit \r')).toBe('quit');
    expect(parseTrayCommand('open')).toBe('open');
    expect(parseTrayCommand('console')).toBe('console');
    expect(parseTrayCommand('autostart on\r')).toBe('autostart on');
    expect(parseTrayCommand('autostart')).toBeUndefined();
    expect(parseTrayCommand('rm -rf')).toBeUndefined();
  });

  it('gives a failed start a code that keeps the window of start.cmd open', () => {
    expect(failedStartCode(2)).toBe(2);
    expect(failedStartCode(1)).toBe(4);
    expect(failedStartCode(null)).toBe(4);
  });

  it('finds the newest log file and the last lines of it for the console', () => {
    expect(newestLogFile(['valmu-2026-12-28.log', 'valmu-2026-12-29.log', 'zzz.log', 'valmu-2026-12-30.log.tmp'])).toBe('valmu-2026-12-29.log');
    expect(newestLogFile([])).toBeUndefined();
    expect(lastLines('a\nb\nc\n', 2)).toBe('b\nc\n');
    expect(lastLines('a\nb\nc', 2)).toBe('b\nc');
    expect(lastLines('', 2)).toBe('');
  });
});

describe('release routine', () => {
  const fixtures = path.resolve(import.meta.dirname, '..', '..', 'apps', 'server', 'test', 'migration', 'fixtures');

  it('orders versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(['0.10.0', '0.2.0', '0.9.1'].sort(compareVersions)).toEqual(['0.2.0', '0.9.1', '0.10.0']);
  });

  it('finds the previous golden fixture and marks only later migrations as new', () => {
    expect(previousFixture(fixtures, '0.0.0')).toBeUndefined();
    const previous = previousFixture(fixtures, '0.0.1');
    expect(previous?.version).toBe('0.0.0');
    const notes = releaseNotes('0.0.1', previous);
    expect(notes).toContain('New since 0.0.0 are marked "new".');
    // Instance migration 1 is in the v0.0.0 fixture; the newest workspace migration is not.
    expect(notes).toMatch(/\| instance \| 1 \| [^|]+ \| `[0-9a-f]{64}` \| {2}\|/);
    expect(notes).toMatch(/\| workspace \| 4 \| [^|]+ \| `[0-9a-f]{64}` \| new \|/);
    expect(releaseNotes('0.0.0', undefined)).toContain('No earlier release: every migration is new.');
  });

  it('lists the owner steps of spec § 12.6 and the confirmation checklist of § 12.8', () => {
    const text = checklist('0.1.0');
    expect(text).toContain('git tag -a v0.1.0');
    expect(text).toContain('Step 6');
    expect(text).toContain('The packaged build starts on the work laptop');
  });
});
