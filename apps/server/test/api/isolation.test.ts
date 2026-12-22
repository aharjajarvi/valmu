// T-002 C6 and trap T3: a development build refuses to start on the real data directory.
// The test does not rely on the real directory existing: it creates a marker directory, points
// the platform's "real" location at it, and expects refusal and an untouched marker.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cleanEnv, spawnServer, startIsolatedInstance } from '@valmu/testkit';
import { afterAll, describe, expect, it } from 'vitest';

interface Exit {
  code: number | null;
  output: string;
}

function runServer(env: NodeJS.ProcessEnv): Promise<Exit> {
  const child = spawnServer(env);
  let output = '';
  child.stdout?.on('data', (d: Buffer) => (output += d.toString()));
  child.stderr?.on('data', (d: Buffer) => (output += d.toString()));
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill(), 60_000);
    // 'close', after the output pipes are read to the end ('exit' can come first; T-018 L27).
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

describe('T-002 C6: tests and trial runs never touch the real data directory', () => {
  const marker = mkdtempSync(path.join(tmpdir(), 'valmu-real-marker-'));
  // The platform's real data directory, relocated into the marker: %LOCALAPPDATA%\Valmu on
  // Windows, $XDG_DATA_HOME/valmu elsewhere.
  const realDir = path.join(marker, process.platform === 'win32' ? 'Valmu' : 'valmu');
  mkdirSync(realDir);
  writeFileSync(path.join(realDir, 'marker.txt'), 'real data stand-in\n');
  const pointRealAtMarker = { LOCALAPPDATA: marker, XDG_DATA_HOME: marker, VALMU_PORT: '0' };
  const linkRoot = mkdtempSync(path.join(tmpdir(), 'valmu-real-link-'));

  afterAll(() => {
    // The link first, so that removing it can never reach into the marker.
    rmSync(linkRoot, { recursive: true, force: true });
    rmSync(marker, { recursive: true, force: true });
  });

  it('the test process has no VALMU_ALLOW_REAL_DATA set', () => {
    expect(process.env['VALMU_ALLOW_REAL_DATA']).toBeUndefined();
  });

  it('refuses to start when VALMU_DATA_DIR is the real data directory', async () => {
    const result = await runServer(cleanEnv({ ...pointRealAtMarker, VALMU_DATA_DIR: realDir }));
    expect(result.code).toBe(2);
    expect(result.output).toMatch(/refusing to start a development build on the real data directory/);
  });

  it('refuses to start when VALMU_DATA_DIR is unset, since the default is the real data directory', async () => {
    const result = await runServer(cleanEnv(pointRealAtMarker));
    expect(result.code).toBe(2);
    expect(result.output).toMatch(/real data directory/);
  });

  it('refuses a path inside the real data directory, and one spelled with a trailing separator', async () => {
    const inside = await runServer(cleanEnv({ ...pointRealAtMarker, VALMU_DATA_DIR: path.join(realDir, 'ws1') }));
    expect(inside.code, inside.output).toBe(2);
    const trailing = await runServer(cleanEnv({ ...pointRealAtMarker, VALMU_DATA_DIR: `${realDir}${path.sep}` }));
    expect(trailing.code, trailing.output).toBe(2);
  });

  // T-018 L28: the GitHub Windows runner spells the temp folder with an 8.3 short name
  // (`RUNNER~1`), and a new folder inside the real directory was not recognised through it. A
  // junction (Windows) or symbolic link (elsewhere) to the marker is the same kind of alias here.
  it('refuses a new folder inside the real data directory spelled through a link to it', async () => {
    const link = path.join(linkRoot, 'link');
    symlinkSync(marker, link, 'junction');
    const viaLink = await runServer(cleanEnv({ ...pointRealAtMarker, VALMU_DATA_DIR: path.join(link, path.basename(realDir), 'ws2') }));
    expect(viaLink.code, viaLink.output).toBe(2);
    expect(viaLink.output).toMatch(/real data directory/);
  });

  it('left the marker directory untouched', () => {
    expect(readdirSync(realDir)).toEqual(['marker.txt']);
  });

  it('an isolated instance uses a fresh temporary directory outside the real one', async () => {
    const instance = await startIsolatedInstance({ env: pointRealAtMarker });
    try {
      expect(path.dirname(instance.dataDir)).toBe(path.resolve(tmpdir()));
      expect(path.basename(instance.dataDir)).toMatch(/^valmu-test-/);
      const res = await fetch(new URL('/api/health', instance.url));
      const body = (await res.json()) as { dataDir: string };
      expect(body.dataDir).toBe(instance.dataDir);
    } finally {
      await instance.stop();
    }
    expect(readdirSync(realDir)).toEqual(['marker.txt']);
  });
});
