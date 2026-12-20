// T-008 unit checks: log rotation and retention (spec § 11), the token file (spec § 3) and the
// change bus (spec § 3.3).
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Clock } from '../../src/clock.ts';
import { createChangeBus } from '../../src/events.ts';
import { createLogFileSink, pruneLogFiles } from '../../src/log-files.ts';
import { errorFields } from '../../src/logger.ts';
import { loadOrCreateToken, loopbackHosts } from '../../src/security.ts';

const dirs: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'valmu-unit-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('T-008 log files (spec § 11)', () => {
  it('starts a new file when the clock passes midnight UTC', () => {
    const dataDir = tempDir();
    let now = Date.parse('2026-03-01T23:59:59.000Z');
    const clock: Clock = { now: () => new Date(now) };
    const sink = createLogFileSink(dataDir, clock);
    sink.write('{"msg":"a"}');
    now = Date.parse('2026-03-02T00:00:01.000Z');
    sink.write('{"msg":"b"}');
    sink.close();
    const logs = path.join(dataDir, 'logs');
    expect(readdirSync(logs).sort()).toEqual(['valmu-2026-03-01.log', 'valmu-2026-03-02.log']);
    expect(readFileSync(path.join(logs, 'valmu-2026-03-02.log'), 'utf8')).toBe('{"msg":"b"}\n');
  });

  it('keeps 14 days: deletes older valmu-*.log files and nothing else', () => {
    const dir = tempDir();
    for (const name of ['valmu-2026-03-01.log', 'valmu-2026-03-02.log', 'valmu-2026-03-15.log', 'other.txt']) {
      writeFileSync(path.join(dir, name), '');
    }
    // 2026-03-15 and the 13 days before it are kept: 2026-03-02 .. 2026-03-15.
    expect(pruneLogFiles(dir, '2026-03-15')).toEqual(['valmu-2026-03-01.log']);
    expect(readdirSync(dir).sort()).toEqual(['other.txt', 'valmu-2026-03-02.log', 'valmu-2026-03-15.log']);
  });

  it('logs an error by name and stack frames, without its message', () => {
    let err: unknown;
    try {
      JSON.parse('secret note text');
    } catch (e) {
      err = e;
    }
    const fields = errorFields(err);
    expect(fields.error).toBe('SyntaxError');
    expect(JSON.stringify(fields)).not.toContain('secret');
  });
});

describe('T-008 per-install token (spec § 3)', () => {
  it('is created once and then read back unchanged', () => {
    const dir = tempDir();
    const first = loadOrCreateToken(dir);
    expect(first.created).toBe(true);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const second = loadOrCreateToken(dir);
    expect(second).toEqual({ token: first.token, created: false });
  });

  it('replaces a damaged token file', () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, 'install-token'), 'short\n');
    const result = loadOrCreateToken(dir);
    expect(result.created).toBe(true);
    expect(result.token).not.toBe('short');
  });

  it('lists the loopback hosts with the port', () => {
    expect([...loopbackHosts(4870)]).toEqual(['127.0.0.1:4870', 'localhost:4870', '[::1]:4870']);
  });
});

describe('T-008 change bus (spec § 3.3)', () => {
  it('numbers changes and delivers them to every subscriber until it unsubscribes', () => {
    const bus = createChangeBus();
    const a: number[] = [];
    const b: number[] = [];
    const stopA = bus.subscribe((e) => a.push(e.seq));
    bus.subscribe((e) => b.push(e.seq));
    bus.publish({ entity: 'task', ids: ['t1'], op: 'update' });
    stopA();
    bus.publish({ entity: 'task', ids: ['t2'], op: 'delete' });
    expect(a).toEqual([1]);
    expect(b).toEqual([1, 2]);
    let closed = 0;
    bus.subscribe(() => undefined, () => closed++);
    bus.close();
    expect(closed).toBe(1);
    expect(bus.size()).toBe(0);
  });
});
