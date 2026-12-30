// The per-user shell settings: language, theme and key bindings (spec § 6.1, § 6.2).
// Every read and write goes through `SettingsStore`. The store keeps them in `UserSetting` on the
// server (`GET` and `PATCH /api/me/settings`, T-007), so they follow the user to another browser
// (T-033 C6). The browser's local storage holds none of them.
import { type Language, parseLanguage } from '@valmu/i18n';
import { ApiErrorBody, CustomTheme, type CustomThemeRequest, CustomThemeResponse, UpdateUserSettingsRequest, UserSettings } from '@valmu/schema';
import { apiFetch } from '../api.ts';

export const THEME_SETTINGS = ['system', 'light', 'dark'] as const;
export type ThemeSetting = (typeof THEME_SETTINGS)[number];

export interface ShellSettings {
  /** `null` follows the browser's language. */
  language: Language | null;
  /** `system` follows the operating system. */
  theme: ThemeSetting;
  /** The custom theme in use (T-067), one of `customThemes`; `theme` is then its base. */
  customThemeId: string | null;
  /** The user's own themes. They are changed with `createTheme`, `updateTheme` and `deleteTheme` of the store. */
  customThemes: readonly CustomTheme[];
  /** Rebound shortcuts only: action id → key sequences. A missing action uses its default. */
  bindings: Readonly<Record<string, readonly string[]>>;
  /** Single-key shortcuts as a group (spec § 6.1). */
  singleKeyShortcuts: boolean;
}

export const DEFAULT_SETTINGS: ShellSettings = {
  language: null,
  theme: 'system',
  customThemeId: null,
  customThemes: [],
  bindings: {},
  singleKeyShortcuts: true,
};

export interface SettingsStore {
  load(): Promise<ShellSettings>;
  /**
   * Saves the settings. With `changed` only those are sent, so a tab with older settings does not
   * write back what another tab or browser changed since (T-067: a theme deleted there).
   */
  save(settings: ShellSettings, changed?: readonly (keyof ShellSettings)[]): Promise<void>;
  /** The three writes of custom themes throw `ThemeWriteError` with the server's error code. */
  createTheme(theme: CustomThemeRequest): Promise<CustomTheme>;
  updateTheme(id: string, theme: CustomThemeRequest): Promise<CustomTheme>;
  deleteTheme(id: string): Promise<void>;
}

/** A refused write of a custom theme. */
export class ThemeWriteError extends Error {
  constructor(readonly code: ApiErrorBody['error'] | 'unknown') {
    super(`the theme was not saved: ${code}`);
    this.name = 'ThemeWriteError';
  }
}

/** Turns any stored value into valid settings; unknown or broken parts fall back to the defaults. */
export function parseSettings(raw: unknown): ShellSettings {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_SETTINGS;
  const r = raw as Record<string, unknown>;
  const theme = THEME_SETTINGS.find((t) => t === r['theme']) ?? DEFAULT_SETTINGS.theme;
  const customThemes = Array.isArray(r['customThemes']) ? (r['customThemes'] as unknown[]).flatMap((c) => CustomTheme.safeParse(c).data ?? []) : [];
  const bindings: Record<string, string[]> = {};
  if (typeof r['bindings'] === 'object' && r['bindings'] !== null) {
    for (const [id, keys] of Object.entries(r['bindings'] as Record<string, unknown>)) {
      if (Array.isArray(keys) && keys.every((k) => typeof k === 'string')) bindings[id] = keys as string[];
    }
  }
  return {
    language: parseLanguage(r['language']),
    theme,
    customThemeId: customThemes.find((c) => c.id === r['customThemeId'])?.id ?? null,
    customThemes,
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
    customThemeId: user.customThemeId,
    customThemes: user.customThemes,
    bindings,
    singleKeyShortcuts: user.keyBindings[SINGLE_KEY_SETTING] !== 'off',
  });
}

/** Shell settings as the body of `PATCH /api/me/settings`: all of them, or the `changed` ones. */
export function toUserSettings(settings: ShellSettings, changed?: readonly (keyof ShellSettings)[]): UpdateUserSettingsRequest {
  const has = (...keys: (keyof ShellSettings)[]) => !changed || keys.some((k) => changed.includes(k));
  const keyBindings: Record<string, string> = {};
  for (const [id, sequences] of Object.entries(settings.bindings)) {
    if (sequences.length > 0) keyBindings[id] = sequences.join(SEQUENCE_SEPARATOR);
  }
  if (!settings.singleKeyShortcuts) keyBindings[SINGLE_KEY_SETTING] = 'off';
  return {
    ...(has('language') ? { language: settings.language } : {}),
    ...(has('theme', 'customThemeId') ? { theme: settings.theme, customThemeId: settings.customThemeId } : {}),
    ...(has('bindings', 'singleKeyShortcuts') ? { keyBindings } : {}),
  };
}

export const USER_SETTINGS_PATH = '/api/me/settings';
export const THEMES_PATH = '/api/me/themes';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * The store on the server. A failed load gives the defaults (with a console warning), so the app
 * still opens; a failed save throws.
 */
export function createServerSettingsStore(fetchFn: Fetch = (input, init) => apiFetch(input, init)): SettingsStore {
  const writeTheme = async (method: string, path: string, theme?: CustomThemeRequest): Promise<CustomTheme> => {
    const res = await fetchFn(path, theme ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(theme) } : { method });
    const body: unknown = await res.json().catch(() => undefined);
    if (!res.ok) throw new ThemeWriteError(ApiErrorBody.safeParse(body).data?.error ?? 'unknown');
    return CustomThemeResponse.parse(body).theme;
  };
  return {
    createTheme: (theme) => writeTheme('POST', THEMES_PATH, theme),
    updateTheme: (id, theme) => writeTheme('PUT', `${THEMES_PATH}/${id}`, theme),
    async deleteTheme(id) {
      await writeTheme('DELETE', `${THEMES_PATH}/${id}`);
    },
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
    async save(settings, changed) {
      const body = UpdateUserSettingsRequest.parse(toUserSettings(settings, changed));
      const res = await fetchFn(USER_SETTINGS_PATH, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${USER_SETTINGS_PATH} answered ${res.status}`);
    },
  };
}
