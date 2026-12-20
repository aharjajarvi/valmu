// T-008 C5 (spec § 11 "Logs"): the server logs into `<data dir>/logs`, one JSON line per event,
// and no user content reaches the log. Until the database exists (`T-004`) the user content is a
// note stored through the development-only test route.
import { randomBytes } from 'node:crypto';
import { readLogFiles, startIsolatedInstance } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';

describe('T-008 C5: log files in the data directory without user content', () => {
  it('writes JSON lines into <data dir>/logs/valmu-<date>.log, and a stored marker is not in them', async () => {
    const instance = await startIsolatedInstance({ env: { VALMU_TEST_ROUTES: '1' } });
    const marker = `MARKER-C5-${process.pid}-${Date.now()}`;
    const shortMarker = `QZ${randomBytes(4).toString('hex').toUpperCase()}`;
    try {
      // Store the marker as content, read it back, and send it once more as malformed JSON,
      // whose parser error message quotes the body (the error handler must not log it).
      const put = await instance.api('/api/test/notes/n-c5', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: marker }),
      });
      expect(put.status).toBe(200);
      const got = (await (await instance.api('/api/test/notes/n-c5')).json()) as { text: string };
      expect(got.text).toBe(marker);
      // Node quotes a short input whole in the message (a long one is cut), so this body is short.
      const bad = await instance.api('/api/test/notes/n-c5-bad', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: shortMarker,
      });
      expect(bad.status).toBe(500);
      // Content in the query string is not logged either.
      await instance.api(`/api/test/notes/n-c5?q=${marker}`);

      // The fixed test clock is 2026-01-15, so the file name is known.
      const files = readLogFiles(instance.dataDir);
      expect(Object.keys(files)).toEqual(['valmu-2026-01-15.log']);
      const text = files['valmu-2026-01-15.log'] ?? '';
      const lines = text.trim().split('\n').map((l) => JSON.parse(l) as { msg: string; path?: string; error?: string });
      expect(lines.map((l) => l.msg)).toContain('listening');
      expect(lines.some((l) => l.msg === 'request' && l.path === '/api/test/notes/n-c5')).toBe(true);
      // Control: the error was logged, without its message.
      expect(lines.some((l) => l.msg === 'unhandled error' && l.error === 'SyntaxError')).toBe(true);

      const stdio = instance.log.map((l) => l.text).join('\n');
      for (const m of [marker, shortMarker]) {
        expect(text).not.toContain(m);
        expect(stdio).not.toContain(m);
      }
    } finally {
      await instance.stop();
    }
  });
});
