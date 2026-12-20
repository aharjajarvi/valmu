// The request plumbing of task T-007 in isolation: the one mapping of refusals to HTTP, the change
// events of a request's writes, the VALMU_AUTH setting and the feature list of spec § 3.1.
import { API_ERRORS, FEATURE_KEYS, OPTIONAL_FEATURES, presetFeatures } from '@valmu/schema';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { ApiError, apiErrorResponse, WRITE_ERROR_CODES } from '../../src/api/errors.ts';
import { ConfigError, resolveConfig } from '../../src/config.ts';
import { type ChangeEvent, WriteError, type WriteErrorCode } from '../../src/entities/write-path.ts';
import { createChangeBus } from '../../src/events.ts';
import { publishWrites } from '../../src/workspaces/routing.ts';

async function answer(err: unknown): Promise<{ status: number; body: unknown } | undefined> {
  const app = new Hono();
  app.get('/', () => {
    throw err;
  });
  app.onError((e, c) => apiErrorResponse(e, c) ?? c.json({ error: 'unexpected' }, 500));
  const res = await app.request('/');
  return { status: res.status, body: await res.json() };
}

describe('refusals become HTTP answers in one place', () => {
  it('maps every WriteError code; version-conflict answers 409 with the current row', async () => {
    const statuses = Object.fromEntries(
      (Object.keys(WRITE_ERROR_CODES) as WriteErrorCode[]).map((code) => [code, API_ERRORS[WRITE_ERROR_CODES[code]]]),
    );
    expect(statuses).toEqual({
      'not-found': 404,
      'version-conflict': 409,
      deleted: 409,
      'not-deleted': 409,
      'invalid-input': 400,
      'nested-transaction': 500,
    });
    expect(await answer(new WriteError('version-conflict', 'stale', { id: 'X', version: 3 }))).toEqual({
      status: 409,
      body: { error: 'version-conflict', message: 'stale', current: { id: 'X', version: 3 } },
    });
    // A nested transaction is a programming error: not a refusal, so the caller logs it as an error.
    expect(await answer(new WriteError('nested-transaction', 'nested'))).toEqual({ status: 500, body: { error: 'unexpected' } });
  });

  it('an ApiError answers its code’s status with its extra fields; any other error is not a refusal', async () => {
    expect(await answer(new ApiError('feature-disabled', 'off', { feature: 'ideas' }))).toEqual({
      status: 403,
      body: { error: 'feature-disabled', message: 'off', feature: 'ideas' },
    });
    expect(await answer(new Error('boom'))).toEqual({ status: 500, body: { error: 'unexpected' } });
  });
});

describe('change events of a request’s writes', () => {
  it('one bus event per entity and operation, with the workspace and the IDs only', () => {
    const bus = createChangeBus();
    const seen: unknown[] = [];
    bus.subscribe((e) => seen.push(e));
    const write = (entityId: string, action: ChangeEvent['action'], entity = 'container'): ChangeEvent => ({
      entity,
      entityId,
      containerId: null,
      action,
      version: 1,
      versionNo: 1,
      at: '2026-01-15T09:00:00.000Z',
      userId: 'U1',
    });
    publishWrites(bus, 'W1', [write('A', 'create'), write('B', 'create'), write('A', 'update'), write('C', 'restore'), write('D', 'delete'), write('T', 'create', 'task')]);
    expect(seen).toEqual([
      { seq: 1, entity: 'container', ids: ['A', 'B'], op: 'create', workspaceId: 'W1' },
      { seq: 2, entity: 'container', ids: ['A', 'C'], op: 'update', workspaceId: 'W1' },
      { seq: 3, entity: 'container', ids: ['D'], op: 'delete', workspaceId: 'W1' },
      { seq: 4, entity: 'task', ids: ['T'], op: 'create', workspaceId: 'W1' },
    ]);
  });
});

describe('VALMU_AUTH (spec § 3)', () => {
  const env = { VALMU_DATA_DIR: 'C:/temp/valmu-unit' };
  it('accepts none, the default, and refuses password and anything else in this build', () => {
    expect(() => resolveConfig(env, 'development')).not.toThrow();
    expect(() => resolveConfig({ ...env, VALMU_AUTH: 'none' }, 'development')).not.toThrow();
    expect(() => resolveConfig({ ...env, VALMU_AUTH: 'password' }, 'development')).toThrow(ConfigError);
    expect(() => resolveConfig({ ...env, VALMU_AUTH: 'proxy' }, 'production')).toThrow(/VALMU_AUTH must be "none"/);
  });
});

describe('the optional features of spec § 3.1', () => {
  it('are the 17 of the spec, MCP off by default; Minimal ticks none, Everything every default-on one', () => {
    expect(FEATURE_KEYS).toHaveLength(17);
    expect(OPTIONAL_FEATURES.filter((f) => !f.defaultOn).map((f) => f.key)).toEqual(['mcp']);
    expect(presetFeatures('minimal')).toEqual([]);
    expect(presetFeatures('everything')).toEqual(FEATURE_KEYS.filter((k) => k !== 'mcp'));
  });
});
