// The settings store of the shell: kept in `UserSetting` on the server (T-033 O6, T-009 O5).
import { UpdateUserSettingsRequest } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import {
  createServerSettingsStore,
  DEFAULT_SETTINGS,
  fromUserSettings,
  parseSettings,
  SINGLE_KEY_SETTING,
  type ShellSettings,
  toUserSettings,
  USER_SETTINGS_PATH,
} from '../../src/settings/store.ts';

/** A stand-in for the server routes: one stored `UserSettings`, PATCH merges like the server. */
function fakeServer(initial = { language: null as 'fi' | 'en' | null, theme: 'system', keyBindings: {} as Record<string, string> }) {
  let stored = { ...initial };
  const calls: { method: string; path: string }[] = [];
  const fetchFn = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: input });
    if (input !== USER_SETTINGS_PATH) return new Response('{}', { status: 404 });
    if (method === 'PATCH') {
      const patch = UpdateUserSettingsRequest.parse(JSON.parse(String(init.body)));
      stored = { ...stored, ...patch } as typeof stored;
    }
    return new Response(JSON.stringify(stored), { status: 200 });
  };
  return { fetchFn, calls, stored: () => stored };
}

describe('shell settings', () => {
  it('defaults to the browser language, the system theme, default keys and single-key shortcuts on', () => {
    expect(DEFAULT_SETTINGS).toEqual({ language: null, theme: 'system', bindings: {}, singleKeyShortcuts: true });
  });

  it('turns broken values into defaults, part by part', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ language: 'sv', theme: 'blue', bindings: { a: [1], b: ['q'] }, singleKeyShortcuts: 'no' })).toEqual({
      ...DEFAULT_SETTINGS,
      bindings: { b: ['q'] },
    });
  });

  it('maps to and from UserSettings without loss, several sequences and the single-key group included', () => {
    const settings: ShellSettings = {
      language: 'en',
      theme: 'dark',
      bindings: { 'goto.tasks': ['q'], 'list.up': ['ArrowUp', 'Shift+K'], 'goto.inbox': ['g x'] },
      singleKeyShortcuts: false,
    };
    const body = UpdateUserSettingsRequest.parse(toUserSettings(settings));
    expect(body.keyBindings?.[SINGLE_KEY_SETTING]).toBe('off');
    expect(fromUserSettings({ language: body.language ?? null, theme: body.theme ?? 'system', keyBindings: body.keyBindings ?? {} })).toEqual(settings);
    expect(toUserSettings(DEFAULT_SETTINGS)).toEqual({ language: null, theme: 'system', keyBindings: {} });
  });

  it('ignores unknown or empty values from the server', () => {
    expect(fromUserSettings({ language: null, theme: 'light', keyBindings: { a: '', [SINGLE_KEY_SETTING]: 'on' } })).toEqual({
      ...DEFAULT_SETTINGS,
      theme: 'light',
    });
  });

  it('saves through PATCH and loads through GET of /api/me/settings', async () => {
    const server = fakeServer();
    const store = createServerSettingsStore(server.fetchFn);
    const settings = { language: 'en', theme: 'dark', bindings: { 'goto.tasks': ['q'] }, singleKeyShortcuts: false } as const;
    await store.save(settings);
    expect(server.calls).toEqual([{ method: 'PATCH', path: USER_SETTINGS_PATH }]);
    expect(await createServerSettingsStore(server.fetchFn).load()).toEqual(settings);
    expect(server.calls.at(-1)).toEqual({ method: 'GET', path: USER_SETTINGS_PATH });
  });

  it('loads the defaults when the server refuses, and a refused save throws', async () => {
    const refuse = async () => new Response('{"error":"internal"}', { status: 500 });
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      expect(await createServerSettingsStore(refuse).load()).toEqual(DEFAULT_SETTINGS);
    } finally {
      console.warn = warn;
    }
    await expect(createServerSettingsStore(refuse).save(DEFAULT_SETTINGS)).rejects.toThrow(/500/);
  });
});
