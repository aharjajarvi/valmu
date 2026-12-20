import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ConfigError, isSameOrInside, realDataDirectory, resolveConfig } from '../../src/config.ts';

describe('realDataDirectory (spec § 3.2)', () => {
  it('is %LOCALAPPDATA%\\Valmu on Windows', () => {
    expect(realDataDirectory({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32', 'C:\\Users\\u')).toBe(
      'C:\\Users\\u\\AppData\\Local\\Valmu',
    );
  });

  it('falls back to the profile when LOCALAPPDATA is unset on Windows', () => {
    expect(realDataDirectory({}, 'win32', 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Local\\Valmu');
  });

  it('is $XDG_DATA_HOME/valmu or ~/.local/share/valmu on Linux', () => {
    expect(realDataDirectory({ XDG_DATA_HOME: '/x/data' }, 'linux', '/home/u')).toBe('/x/data/valmu');
    expect(realDataDirectory({}, 'linux', '/home/u')).toBe('/home/u/.local/share/valmu');
  });
});

describe('isSameOrInside', () => {
  const base = path.resolve('some-base-dir');
  it('matches the directory, a trailing separator and a subdirectory', () => {
    expect(isSameOrInside(base, base)).toBe(true);
    expect(isSameOrInside(`${base}${path.sep}`, base)).toBe(true);
    expect(isSameOrInside(path.join(base, 'ws1'), base)).toBe(true);
  });
  it('does not match a sibling that shares a prefix', () => {
    expect(isSameOrInside(`${base}-other`, base)).toBe(false);
  });
  it('ignores case on Windows only', () => {
    expect(isSameOrInside(base.toUpperCase(), base.toLowerCase())).toBe(process.platform === 'win32');
  });

  // T-018 L28: on the GitHub Windows runner the temp folder is spelled with the 8.3 short name
  // `C:\Users\RUNNER~1\…`. A folder that does not exist yet must still be found inside the real
  // directory when one of its ancestors is spelled through such an alias, or a link.
  describe('through an alias of an ancestor (8.3 short name, junction, symbolic link)', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'valmu-alias-test-'));
    const real = path.join(root, 'long-folder-name-for-a-short-name');
    mkdirSync(path.join(real, 'Valmu'), { recursive: true });
    const link = path.join(root, 'link');
    // A junction on Windows (no administrator rights needed), a symbolic link elsewhere.
    symlinkSync(real, link, 'junction');
    const aliases = [link];
    if (process.platform === 'win32') {
      const short = spawnSync('cmd', ['/d', '/s', '/c', `"for %I in ("${real}") do @echo %~sI"`], {
        encoding: 'utf8',
        windowsVerbatimArguments: true,
      }).stdout.trim();
      // The 8.3 name exists only where the volume generates them, as on this PC and the runner.
      if (short && short.toLowerCase() !== real.toLowerCase()) aliases.push(short);
    }
    afterAll(() => rmSync(root, { recursive: true, force: true }));

    it('matches a missing folder inside, whichever side is spelled through the alias', () => {
      expect(aliases.length).toBeGreaterThanOrEqual(1);
      for (const alias of aliases) {
        const label = `alias ${alias} of ${real}`;
        expect(isSameOrInside(path.join(alias, 'Valmu', 'ws1'), path.join(real, 'Valmu')), label).toBe(true);
        expect(isSameOrInside(path.join(real, 'Valmu', 'ws1'), path.join(alias, 'Valmu')), label).toBe(true);
        expect(isSameOrInside(path.join(alias, 'Valmu', 'a', 'b'), path.join(real, 'Valmu')), label).toBe(true);
        expect(isSameOrInside(path.join(alias, 'Valmu'), path.join(real, 'Valmu')), label).toBe(true);
        expect(isSameOrInside(path.join(alias, 'Valmu-other', 'ws1'), path.join(real, 'Valmu')), label).toBe(false);
      }
    });

    it('refuses a development build on a missing folder inside the real directory spelled through the alias', () => {
      for (const alias of aliases) {
        const env = { LOCALAPPDATA: alias, XDG_DATA_HOME: alias };
        const realDir = realDataDirectory(env);
        mkdirSync(realDir, { recursive: true });
        expect(() => resolveConfig({ ...env, VALMU_DATA_DIR: path.join(real, path.basename(realDir), 'ws1') }, 'development'), alias).toThrow(
          /real data directory/,
        );
        expect(() => resolveConfig({ LOCALAPPDATA: real, XDG_DATA_HOME: real, VALMU_DATA_DIR: path.join(realDir, 'ws1') }, 'development'), alias).toThrow(
          /real data directory/,
        );
      }
    });
  });
});

describe('resolveConfig', () => {
  const realBase = path.resolve('fake-local-app-data');
  const env = { LOCALAPPDATA: realBase, XDG_DATA_HOME: realBase };
  const real = realDataDirectory(env);

  it('refuses a development build without VALMU_DATA_DIR, because the default is the real directory', () => {
    expect(() => resolveConfig(env, 'development')).toThrow(ConfigError);
  });

  it('refuses a development build pointed at the real data directory or inside it', () => {
    expect(() => resolveConfig({ ...env, VALMU_DATA_DIR: real }, 'development')).toThrow(/real data directory/);
    expect(() => resolveConfig({ ...env, VALMU_DATA_DIR: path.join(real, 'ws') }, 'development')).toThrow(ConfigError);
  });

  it('accepts a development build on another directory, with loopback defaults', () => {
    const dataDir = path.resolve('some-temp-dir');
    const config = resolveConfig({ ...env, VALMU_DATA_DIR: dataDir, VALMU_PORT: '0' }, 'development');
    expect(config).toMatchObject({ dataDir, port: 0, bind: '127.0.0.1', fixedClock: undefined });
  });

  it('defaults the port to 4870', () => {
    expect(resolveConfig({ ...env, VALMU_DATA_DIR: path.resolve('x') }, 'development').port).toBe(4870);
  });

  it('refuses a non-loopback bind address (spec § 3)', () => {
    const base = { ...env, VALMU_DATA_DIR: path.resolve('x') };
    expect(() => resolveConfig({ ...base, VALMU_BIND: '0.0.0.0' }, 'development')).toThrow(/loopback/);
    expect(() => resolveConfig({ ...base, VALMU_BIND: '192.168.1.10' }, 'production')).toThrow(/loopback/);
    expect(resolveConfig({ ...base, VALMU_BIND: '::1' }, 'development').bind).toBe('::1');
  });

  it('accepts a fixed clock only as ISO 8601 and only in a development build', () => {
    const base = { ...env, VALMU_DATA_DIR: path.resolve('x') };
    expect(resolveConfig({ ...base, VALMU_CLOCK: '2026-01-15T09:00:00Z' }, 'development').fixedClock).toBe(
      '2026-01-15T09:00:00Z',
    );
    expect(() => resolveConfig({ ...base, VALMU_CLOCK: 'tomorrow' }, 'development')).toThrow(ConfigError);
    expect(() => resolveConfig({ ...base, VALMU_CLOCK: '2026-01-15T09:00:00Z' }, 'production')).toThrow(ConfigError);
  });

  it('T-036: holds the background hash of the attachment files only for a development build with the test routes', () => {
    const base = { ...env, VALMU_DATA_DIR: path.resolve('x') };
    expect(resolveConfig(base, 'development').attachmentHash).toBeUndefined();
    expect(resolveConfig({ ...base, VALMU_TEST_ROUTES: '1', VALMU_TEST_ATTACHMENT_HASH: 'manual' }, 'development').attachmentHash).toBe('manual');
    expect(() => resolveConfig({ ...base, VALMU_TEST_ATTACHMENT_HASH: 'manual' }, 'development')).toThrow(/VALMU_TEST_ROUTES/);
    expect(() => resolveConfig({ ...base, VALMU_TEST_ROUTES: '1', VALMU_TEST_ATTACHMENT_HASH: 'off' }, 'development')).toThrow(ConfigError);
    expect(() => resolveConfig({ ...base, VALMU_TEST_ROUTES: '1', VALMU_TEST_ATTACHMENT_HASH: 'manual' }, 'production')).toThrow(ConfigError);
  });

  it('refuses an invalid port', () => {
    expect(() => resolveConfig({ ...env, VALMU_DATA_DIR: path.resolve('x'), VALMU_PORT: 'abc' }, 'development')).toThrow(
      ConfigError,
    );
  });
});
