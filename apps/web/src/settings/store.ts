// The per-user shell settings: language, theme and key bindings (spec § 6.1, § 6.2).
// Every read and write goes through `SettingsStore`. The store keeps them in `UserSetting` on the
// server (`GET` and `PATCH /api/me/settings`, T-007), so they follow the user to another browser
// (T-033 C6). The browser's local storage holds none of them.
import { type Language, parseLanguage } from '@valmu/i18n';
import { UpdateUserSettingsRequest, UserSettings } from '@valmu/schema';
import { apiFetch } from '../api.ts';

export const THEME_SETTINGS = ['system', 'light', 'dark'] as const;
export type ThemeSetting = (typeof THEME_SETTINGS)[number];

export interface ShellSettings {
  /** `null` follows the browser's language. */
  language: Language | null;
  /** `system` follows the operating system. */
  theme: ThemeSetting;
  /** Rebound shortcuts only: action id → key sequences. A missing action uses its default. */
  bindings: Readonly<Record<string, readonly string[]>>;
  /** Single-key shortcuts as a group (spec § 6.1). */
  singleKeyShortcuts: boolean;
}

export const DEFAULT_SETTINGS: ShellSettings = {
  language: null,
  theme: 'system',
  bindings: {},
  singleKeyShortcuts: true,
};

export interface SettingsStore {
  load(): Promise<ShellSettings>;
  save(settings: ShellSettings): Promise<void>;
}

/** Turns any stored value into valid settings; unknown or broken parts fall back to the defaults. */
export function parseSettings(raw: unknown): ShellSettings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_SETTINGS;
  const r = raw as Record<string, unknown>;
  const theme = THEME_SETTINGS.find((t) => t === r['theme']) ?? DEFAULT_SETTINGS.theme;
  const bindings: Record<string, string[]> = {};
  if (typeof r['bindings'] === 'object' && r['bindings'] !== null) {
    for (const [id, keys] of Object.entries(r['bindings'] as Record<string, unknown>)) {
      if (Array.isArray(keys) && keys.every((k) => typeof k === 'string')) bindings[id] = keys as string[];
    }
  }
  return {
    language: parseLanguage(r['language']),
    theme,
    bindings,
    singleKeyShortcuts: typeof r['singleKeyShortcuts'] === 'boolean' ? r['singleKeyShortcuts'] : true,
  };
}

/**
 * `UserSetting.keyBindings` is one string per action. An action with several key sequences
 * stores them separated by a line break (no key is named with one). The group switch of
 * single-key shortcuts is stored under this name, which is not an action id, with the value `off`.
 */
export const SINGLE_KEY_SETTING = 'single-key-shortcuts';
const SEQUENCE_SEPARATOR = '\n';

/** The server's `UserSettings` as shell settings. */
export function fromUserSettings(user: UserSettings): ShellSettings {
  const bindings: Record<string, string[]> = {};
  for (const [id, value] of Object.entries(user.keyBindings)) {
    if (id === SINGLE_KEY_SETTING) continue;
    const sequences = value.split(SEQUENCE_SEPARATOR).filter(Boolean);
    if (sequences.length > 0) bindings[id] = sequences;
  }
  return parseSettings({
    language: user.language,
    theme: user.theme,
    bindings,
    singleKeyShortcuts: user.keyBindings[SINGLE_KEY_SETTING] !== 'off',
  });
}

/** Shell settings as the body of `PATCH /api/me/settings`. */
export function toUserSettings(settings: ShellSettings): UpdateUserSettingsRequest {
  const keyBindings: Record<string, string> = {};
  for (const [id, sequences] of Object.entries(settings.bindings)) {
    if (sequences.length > 0) keyBindings[id] = sequences.join(SEQUENCE_SEPARATOR);
  }
  if (!settings.singleKeyShortcuts) keyBindings[SINGLE_KEY_SETTING] = 'off';
  return { language: settings.language, theme: settings.theme, keyBindings };
}

export const USER_SETTINGS_PATH = '/api/me/settings';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The store on the server. A failed load gives the defaults (with a console warning), so the app
 * still opens; a failed save throws.
 */
export function createServerSettingsStore(fetchFn: Fetch = (input, init) => apiFetch(input, init)): SettingsStore {
  return {
    async load() {
      try {
        const res = await fetchFn(USER_SETTINGS_PATH);
        if (!res.ok) throw new Error(`${USER_SETTINGS_PATH} answered ${res.status}`);
        return fromUserSettings(UserSettings.parse(await res.json()));
      } catch (err) {
        console.warn(`settings: using the defaults; ${(err as Error).message}`);
        return DEFAULT_SETTINGS;
      }
    },
    async save(settings) {
      const body = UpdateUserSettingsRequest.parse(toUserSettings(settings));
      const res = await fetchFn(USER_SETTINGS_PATH, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${USER_SETTINGS_PATH} answered ${res.status}`);
    },
  };
}
