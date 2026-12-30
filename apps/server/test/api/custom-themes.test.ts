// Custom themes over the API (task T-067 C2, C3; spec § 5 `CustomTheme`, § 6.2): create, rename, change,
// delete, the choice of a theme, the refusals, and that a user gets only their own themes. The seed's
// second user has a theme (`SEED_THEME`) and uses it; the local user of the server is the first one.
import path from 'node:path';
import { type ApiErrorBody, CustomThemeResponse, HealthResponse, UserSettings } from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, openEventStream, SEED_THEME, startIsolatedInstance } from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

async function start(): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance();
  instances.push(instance);
  return instance;
}

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

const THEMES = '/api/me/themes';
const SETTINGS = '/api/me/settings';
const FOREST = { name: 'Metsä', base: 'dark', colours: { background: '#10201A', panel: '#182b23', line: '#2f4a3e', text: '#e6f2ec', secondaryText: '#9db8ab' } } as const;
const PAPER = { name: 'Paperi', base: 'light', colours: { background: '#f4ecd8', panel: '#fffaf0', line: '#d8ccb0', text: '#2b2418', secondaryText: '#5f5540' } } as const;

const settings = async (i: IsolatedInstance) => UserSettings.parse((await call(i, 'GET', SETTINGS)).body);
async function create(i: IsolatedInstance, body: unknown) {
  const res = await call(i, 'POST', THEMES, body);
  expect(res.status).toBe(201);
  return CustomThemeResponse.parse(res.body).theme;
}
async function refusal(i: IsolatedInstance, method: string, url: string, body?: unknown) {
  const res = await call<ApiErrorBody>(i, method, url, body);
  return [res.status, res.body.error];
}

describe('T-067 custom themes', () => {
  it('C2: creates, chooses, renames, changes and deletes a theme; deleting the theme in use leaves the built-in one of its base', async () => {
    const i = await start();
    const stream = await openEventStream(i);
    const forest = await create(i, { ...FOREST, name: '  Metsä ' });
    await stream.next((e) => e.entity === 'user-setting');
    await stream.close();
    // Trimmed, and the colours in lower case.
    expect(forest).toEqual({ id: forest.id, ...FOREST, colours: { ...FOREST.colours, background: '#10201a' } });
    expect(await settings(i)).toMatchObject({ theme: 'system', customThemeId: null, customThemes: [forest] });

    // The choice stores the base too, whatever `theme` the request has.
    expect((await call(i, 'PATCH', SETTINGS, { theme: 'light', customThemeId: forest.id })).status).toBe(200);
    expect(await settings(i)).toMatchObject({ theme: 'dark', customThemeId: forest.id });
    // Another setting keeps it; a new base of the theme in use is stored with the setting.
    await call(i, 'PATCH', SETTINGS, { language: 'fi' });
    const changed = CustomThemeResponse.parse((await call(i, 'PUT', `${THEMES}/${forest.id}`, { ...PAPER, name: 'METSÄ 2' })).body).theme;
    expect(changed).toEqual({ id: forest.id, ...PAPER, name: 'METSÄ 2' });
    expect(await settings(i)).toMatchObject({ language: 'fi', theme: 'light', customThemeId: forest.id, customThemes: [changed] });

    const paper = await create(i, PAPER);
    expect((await call(i, 'DELETE', `${THEMES}/${forest.id}`)).status).toBe(200);
    expect(await settings(i)).toMatchObject({ theme: 'light', customThemeId: null, customThemes: [paper] });
    // A built-in choice ends the use of a custom theme.
    await call(i, 'PATCH', SETTINGS, { customThemeId: paper.id });
    await call(i, 'PATCH', SETTINGS, { theme: 'system' });
    expect(await settings(i)).toMatchObject({ theme: 'system', customThemeId: null });
    expect(HealthResponse.parse((await call(i, 'POST', '/api/invariants/check')).body ? (await call(i, 'GET', '/api/health')).body : null).invariants.ok).toBe(true);
  });

  it('C3: refuses unreadable text, a name in use (ignoring case) and a body that does not fit, and stores nothing', async () => {
    const i = await start();
    const forest = await create(i, FOREST);
    const paper = await create(i, PAPER);
    const grey = { ...PAPER, name: 'Harmaa', colours: { ...PAPER.colours, secondaryText: '#a09880' } };
    expect(await refusal(i, 'POST', THEMES, grey)).toEqual([400, 'theme-contrast']);
    expect(await refusal(i, 'PUT', `${THEMES}/${paper.id}`, grey)).toEqual([400, 'theme-contrast']);
    expect(await refusal(i, 'POST', THEMES, { ...PAPER, name: ' METSÄ' })).toEqual([409, 'theme-name-taken']);
    expect(await refusal(i, 'PUT', `${THEMES}/${paper.id}`, { ...PAPER, name: 'metsä' })).toEqual([409, 'theme-name-taken']);
    for (const bad of [{ ...PAPER, name: ' ' }, { ...PAPER, name: 'a\nb' }, { ...PAPER, name: 'x'.repeat(81) }, { ...PAPER, base: 'system' }, { ...PAPER, colours: { ...PAPER.colours, line: 'red' } }, { name: 'X', base: 'light' }]) {
      expect(await refusal(i, 'POST', THEMES, bad), JSON.stringify(bad)).toEqual([400, 'invalid-input']);
    }
    expect((await settings(i)).customThemes).toEqual([forest, paper]);
  });

  it('C2: a user does not get the themes of another user, and cannot choose, change or delete them', async () => {
    const i = await start();
    const db = new Database(path.join(i.dataDir, 'instance.db'), { readonly: true });
    try {
      const other = () => db.prepare('SELECT * FROM custom_theme').all() as { id: string; name: string }[];
      const before = other();
      expect(before.map((t) => t.name)).toEqual([SEED_THEME]);
      const id = before[0]?.id ?? '';
      expect((await settings(i)).customThemes).toEqual([]);
      expect(await refusal(i, 'PATCH', SETTINGS, { customThemeId: id })).toEqual([404, 'not-found']);
      expect(await refusal(i, 'PUT', `${THEMES}/${id}`, FOREST)).toEqual([404, 'not-found']);
      expect(await refusal(i, 'DELETE', `${THEMES}/${id}`)).toEqual([404, 'not-found']);
      expect(other()).toEqual(before);
      // The same name is free for this user.
      await create(i, { ...FOREST, name: SEED_THEME });
    } finally {
      db.close();
    }
  });
});
