import { HealthResponse } from '@valmu/schema';
import { DEFAULT_TEST_CLOCK, isErrorLine, startIsolatedInstance } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';

describe('T-002 C8: GET /api/health on an isolated instance', () => {
  it('reports the instance data directory and the injected clock', async () => {
    const instance = await startIsolatedInstance({ clock: DEFAULT_TEST_CLOCK });
    try {
      const res = await fetch(new URL('/api/health', instance.url));
      expect(res.status).toBe(200);
      const body = HealthResponse.parse(await res.json());
      expect(body.dataDir).toBe(instance.dataDir);
      expect(body.now).toBe(DEFAULT_TEST_CLOCK);
      expect(body.invariants.ok).toBe(true);
      expect(instance.log.filter(isErrorLine)).toEqual([]);
    } finally {
      await instance.stop();
    }
  });
});
