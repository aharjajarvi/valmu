// T-038: the API suite's servers start from a bundle of the current sources, built by the global
// setup. The bundle is a development build, so the test-only routes and the refusal of the real
// data directory stay (isolation.test.ts).
import { existsSync } from 'node:fs';
import { HealthResponse } from '@valmu/schema';
import { isErrorLine, SERVER_BUNDLE_ENV, serverArgs, startIsolatedInstance } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';

describe('T-038: test servers start from the bundle of this run', () => {
  it('starts the bundle, a development build with the test routes', async () => {
    const bundle = process.env[SERVER_BUNDLE_ENV];
    expect(bundle, `${SERVER_BUNDLE_ENV} is set by apps/server/test/api/global-setup.ts`).toBeTruthy();
    expect(existsSync(bundle ?? '')).toBe(true);
    expect(serverArgs()).toEqual([bundle]);
    const instance = await startIsolatedInstance({ env: { VALMU_TEST_ROUTES: '1' } });
    try {
      expect(instance.process.spawnargs.slice(1)).toEqual([bundle]);
      const health = HealthResponse.parse(await (await fetch(new URL('/api/health', instance.url))).json());
      expect(health.build).toBe('development');
      expect(health.invariants.ok).toBe(true);
      // A route that only a development build with VALMU_TEST_ROUTES=1 has.
      const put = await instance.api('/api/test/notes/bundle', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'åäö' }),
      });
      expect(put.status).toBe(200);
      expect(await (await instance.api('/api/test/notes/bundle')).json()).toEqual({ id: 'bundle', text: 'åäö' });
      expect(instance.log.filter(isErrorLine)).toEqual([]);
    } finally {
      await instance.stop();
    }
  });
});
