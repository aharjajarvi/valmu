// The custom themes of the user (task T-067, `D-102`; spec § 5 `CustomTheme`, § 6.2). The contract is
// packages/schema/src/theme-api.ts. A user reads and changes only their own themes. The list is part of
// `GET /api/me/settings` (routes.ts), so the client has the colours before it draws the app.
import { type CustomTheme, CustomThemeRequest, type CustomThemeResponse, themeContrastProblems, themeNameKey, ulid } from '@valmu/schema';
import type { Hono } from 'hono';
import type { Db } from '../db/sqlite.ts';
import { ApiError, parseBody } from './errors.ts';
import type { ApiDeps } from './routes.ts';

interface ThemeRow {
  id: string;
  name: string;
  base: CustomTheme['base'];
  background: string;
  panel: string;
  line: string;
  text: string;
  secondary_text: string;
}

function toTheme(r: ThemeRow): CustomTheme {
  return { id: r.id, name: r.name, base: r.base, colours: { background: r.background, panel: r.panel, line: r.line, text: r.text, secondaryText: r.secondary_text } };
}

const SELECT = 'SELECT id, name, base, background, panel, line, text, secondary_text FROM custom_theme WHERE user_id = ?';

export function listCustomThemes(db: Db, userId: string): CustomTheme[] {
  return (db.prepare(`${SELECT} ORDER BY created_at, rowid`).all(userId) as ThemeRow[]).map(toTheme);
}

export function findCustomTheme(db: Db, userId: string, themeId: string): CustomTheme | undefined {
  const row = db.prepare(`${SELECT} AND id = ?`).get(userId, themeId) as ThemeRow | undefined;
  return row && toTheme(row);
}

/** Refuses a theme with unreadable text, or with a name another theme of the user has. */
function assertAcceptable(db: Db, userId: string, request: CustomThemeRequest, ownId: string | null): void {
  const problems = themeContrastProblems(request.base, request.colours);
  if (problems.length > 0) {
    throw new ApiError('theme-contrast', `below 4.5:1: ${problems.map((p) => `${p.text} on ${p.on} ${p.ratio.toFixed(2)}`).join(', ')}`);
  }
  const key = themeNameKey(request.name);
  if (listCustomThemes(db, userId).some((t) => t.id !== ownId && themeNameKey(t.name) === key)) {
    throw new ApiError('theme-name-taken', 'another theme of the user has this name');
  }
}

export function registerThemeRoutes(app: Hono, { workspaces, clock, bus }: Pick<ApiDeps, 'workspaces' | 'clock' | 'bus'>): void {
  const changed = (userId: string) => bus.publish({ entity: 'user-setting', ids: [userId], op: 'update' });

  app.post('/api/me/themes', async (c) => {
    const request = await parseBody(c, CustomThemeRequest);
    workspaces.assertInstanceWritable();
    const userId = c.get('user').id;
    const db = workspaces.instanceDb;
    assertAcceptable(db, userId, request, null);
    const now = clock.now();
    const id = ulid(now);
    const { background, panel, line, text, secondaryText } = request.colours;
    db.prepare(
      `INSERT INTO custom_theme (id, user_id, name, base, background, panel, line, text, secondary_text, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, request.name, request.base, background, panel, line, text, secondaryText, now.toISOString(), now.toISOString());
    changed(userId);
    const body: CustomThemeResponse = { theme: { id, ...request } };
    return c.json(body, 201);
  });

  app.put('/api/me/themes/:themeId', async (c) => {
    const request = await parseBody(c, CustomThemeRequest);
    workspaces.assertInstanceWritable();
    const userId = c.get('user').id;
    const id = c.req.param('themeId');
    const db = workspaces.instanceDb;
    if (!findCustomTheme(db, userId, id)) throw new ApiError('not-found', 'no such theme of this user');
    assertAcceptable(db, userId, request, id);
    const stamp = clock.now().toISOString();
    const { background, panel, line, text, secondaryText } = request.colours;
    db.transaction(() => {
      db.prepare(
        `UPDATE custom_theme SET name = ?, base = ?, background = ?, panel = ?, line = ?, text = ?, secondary_text = ?, updated_at = ?
         WHERE id = ? AND user_id = ?`,
      ).run(request.name, request.base, background, panel, line, text, secondaryText, stamp, id, userId);
      // The stored theme of a user of this theme is its base, also after the base changed.
      db.prepare('UPDATE user_setting SET theme = ?, updated_at = ? WHERE user_id = ? AND custom_theme_id = ? AND theme <> ?').run(request.base, stamp, userId, id, request.base);
    })();
    changed(userId);
    const body: CustomThemeResponse = { theme: { id, ...request } };
    return c.json(body);
  });

  app.delete('/api/me/themes/:themeId', (c) => {
    workspaces.assertInstanceWritable();
    const userId = c.get('user').id;
    const id = c.req.param('themeId');
    const db = workspaces.instanceDb;
    const theme = findCustomTheme(db, userId, id);
    if (!theme) throw new ApiError('not-found', 'no such theme of this user');
    db.transaction(() => {
      // `user_setting.theme` holds the base already, so the built-in theme of the base is in use now.
      db.prepare('UPDATE user_setting SET custom_theme_id = NULL, updated_at = ? WHERE user_id = ? AND custom_theme_id = ?').run(clock.now().toISOString(), userId, id);
      db.prepare('DELETE FROM custom_theme WHERE id = ? AND user_id = ?').run(id, userId);
    })();
    changed(userId);
    const body: CustomThemeResponse = { theme };
    return c.json(body);
  });
}
