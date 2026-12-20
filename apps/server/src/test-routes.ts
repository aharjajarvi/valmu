// Development-only routes for the tests of local security, live refresh and logs (`T-008`).
// Registered only when `VALMU_TEST_ROUTES=1`, which a production build refuses (config.ts).
// They stand in for real user content until the database exists (`T-004`): a note is held in
// memory, and every write publishes a change event like a feature route does.
import type { Hono } from 'hono';
import type { ChangeBus } from './events.ts';

export const TEST_ROUTE_PREFIX = '/api/test';
export const TEST_ENTITY = 'test-note';

export function registerTestRoutes(app: Hono, bus: ChangeBus): void {
  const notes = new Map<string, string>();

  app.get(`${TEST_ROUTE_PREFIX}/notes/:id`, (c) => {
    const text = notes.get(c.req.param('id'));
    return text === undefined ? c.json({ error: 'not found' }, 404) : c.json({ id: c.req.param('id'), text });
  });

  app.put(`${TEST_ROUTE_PREFIX}/notes/:id`, async (c) => {
    const id = c.req.param('id');
    // Deliberately unvalidated: malformed JSON reaches the error handler, whose log line must
    // not repeat the body (the JSON parser's message quotes it).
    const body = (await c.req.json()) as { text?: unknown };
    const op = notes.has(id) ? 'update' : 'create';
    notes.set(id, String(body.text ?? ''));
    const event = bus.publish({ entity: TEST_ENTITY, ids: [id], op });
    return c.json({ id, seq: event.seq });
  });
}
