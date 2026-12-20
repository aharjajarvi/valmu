// T-008 C4 (spec § 3.3 "Live refresh", § 12.5 "Single instance / tabs": a change in one tab
// appears in another). Until the database exists (`T-004`) the change is a write to the
// development-only test route, which publishes a change event as a feature route will.
import { EVENTS_PATH } from '@valmu/schema';
import { type IsolatedInstance, openEventStream, startIsolatedInstance } from '@valmu/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

let instance: IsolatedInstance;
beforeAll(async () => {
  instance = await startIsolatedInstance({ env: { VALMU_TEST_ROUTES: '1' } });
});
afterAll(async () => {
  await instance.stop();
});

describe('T-008 C4: a change made through one connection arrives as an event on the others', () => {
  it('answers GET /api/events as an event stream', async () => {
    const abort = new AbortController();
    const res = await instance.api(EVENTS_PATH, { signal: abort.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    abort.abort();
  });

  it('delivers the change to two other open streams within one second, with IDs only', async () => {
    const tabA = await openEventStream(instance);
    const tabB = await openEventStream(instance);
    try {
      const marker = `MARKER-C4-${Date.now()}`;
      const started = performance.now();
      const res = await instance.api('/api/test/notes/n-c4', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: marker }),
      });
      expect(res.status).toBe(200);
      const { seq } = (await res.json()) as { seq: number };

      for (const tab of [tabA, tabB]) {
        const event = await tab.next((e) => e.seq === seq, 1_000);
        expect(event).toEqual({ seq, entity: 'test-note', ids: ['n-c4'], op: 'create' });
        const elapsed = (tab.arrivedAt.get(seq) ?? Number.POSITIVE_INFINITY) - started;
        expect(elapsed, 'milliseconds from the write to the event').toBeLessThan(1_000);
        expect(JSON.stringify(tab.events)).not.toContain(marker);
      }

      // A second write to the same row is an update, in order.
      const res2 = await instance.api('/api/test/notes/n-c4', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'second' }),
      });
      const { seq: seq2 } = (await res2.json()) as { seq: number };
      expect(seq2).toBeGreaterThan(seq);
      expect((await tabB.next((e) => e.seq === seq2, 1_000)).op).toBe('update');
    } finally {
      tabA.close();
      tabB.close();
    }
  });
});
