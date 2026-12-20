import { describe, expect, it } from 'vitest';
import { HealthResponse, SCHEMA_VERSION } from '../src/index.ts';

describe('HealthResponse', () => {
  const valid = {
    status: 'ok',
    version: '0.0.0',
    build: 'development',
    schemaVersion: SCHEMA_VERSION,
    dataDir: '/tmp/valmu-test-x',
    // T-029 O8, O10: when the invariants were checked and how to check now; the read-only databases.
    invariants: { ok: true, checked: 4, checkedAt: '2026-01-15T09:00:00.000Z', source: 'start', checkPath: '/api/invariants/check' },
    readOnly: [],
    // T-036: the background hash of the attachment files.
    attachmentHash: { state: 'running', files: 3, bytes: 2048, hashedFiles: 1, hashedBytes: 70, startedAt: '2026-01-15T09:00:00.000Z', finishedAt: null, problems: 0 },
    now: '2026-01-15T09:00:00.000Z',
  };

  it('accepts a complete health response', () => {
    expect(HealthResponse.parse(valid)).toEqual(valid);
  });

  it('rejects a response without the data directory', () => {
    const { dataDir: _omit, ...rest } = valid;
    expect(HealthResponse.safeParse(rest).success).toBe(false);
  });
});
