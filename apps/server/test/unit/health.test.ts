import path from 'node:path';
import { HealthResponse, SCHEMA_VERSION } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';
import { fixedClock } from '../../src/clock.ts';
import { createChangeBus } from '../../src/events.ts';
import { createLogger, type LogLevel } from '../../src/logger.ts';
import { loopbackHosts } from '../../src/security.ts';

function makeApp() {
  const clock = fixedClock('2026-01-15T09:00:00.000Z');
  const lines: { level: LogLevel; line: string }[] = [];
  const logger = createLogger(clock, (level, line) => lines.push({ level, line }));
  const dataDir = path.resolve('unit-test-data-dir');
  const app = createApp({
    config: { dataDir, port: 0, bind: '127.0.0.1', fixedClock: undefined, webDir: undefined },
    clock,
    logger,
    invariants: () => ({ ok: true, checked: 4 }),
    security: { token: 'unit-test-token', allowedHosts: loopbackHosts(4870) },
    bus: createChangeBus(),
  });
  const request = (urlPath: string) =>
    app.request(urlPath, { headers: { host: '127.0.0.1:4870', 'x-valmu-token': 'unit-test-token' } });
  return { app: { request }, lines, dataDir };
}

describe('GET /api/health (spec § 12.8)', () => {
  it('reports version, schema version, data directory, invariants and the injected clock', async () => {
    const { app, dataDir } = makeApp();
    const res = await app.request('/api/health');
    expect(res.status).toBe(200);
    const body = HealthResponse.parse(await res.json());
    expect(body).toMatchObject({
      status: 'ok',
      build: 'development',
      schemaVersion: SCHEMA_VERSION,
      dataDir,
      invariants: { ok: true, checked: 4 },
      now: '2026-01-15T09:00:00.000Z',
    });
  });

  it('answers 404 JSON for an unknown API path and logs no error', async () => {
    const { app, lines } = makeApp();
    const res = await app.request('/api/nothing-here');
    expect(res.status).toBe(404);
    expect(lines.filter((l) => l.level === 'error')).toEqual([]);
  });
});
