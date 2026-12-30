// The choices of a theme (T-067, `D-102`): follow the system, light, dark, then the user's custom
// themes by name. The list of the top bar and the one in Settings are both made from this.
import { type MessageKey, msg } from '@valmu/i18n';
import { useI18n } from '../i18n/context.tsx';
import { useSettings } from './context.tsx';
import { THEME_SETTINGS, type ThemeSetting } from './store.ts';

const THEME_LABELS: Readonly<Record<ThemeSetting, MessageKey>> = {
  system: msg('settings.theme.system'),
  light: msg('settings.theme.light'),
  dark: msg('settings.theme.dark'),
};

export interface ThemeChoice {
  /** `system`, `light`, `dark`, or the ID of a custom theme. */
  id: string;
  label: string;
}

export interface ThemeChoices {
  choices: readonly ThemeChoice[];
  current: ThemeChoice;
  /** The setting while no custom theme is in use, else null. */
  builtIn: ThemeSetting | null;
  /** Applies the choice at once; resolves with whether it was saved. */
  choose(id: string): Promise<boolean>;
}

export function useThemeChoices(): ThemeChoices {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const builtIns = THEME_SETTINGS.map((id) => ({ id: id as string, label: t(THEME_LABELS[id]) }));
  const own = settings.customThemes.map((c) => ({ id: c.id, label: c.name })).sort((a, b) => a.label.localeCompare(b.label, 'fi'));
  const chosen = own.find((c) => c.id === settings.customThemeId);
  return {
    choices: [...builtIns, ...own],
    current: chosen ?? { id: settings.theme, label: t(THEME_LABELS[settings.theme]) },
    builtIn: chosen ? null : settings.theme,
    choose(id) {
      const custom = settings.customThemes.find((c) => c.id === id);
      if (custom) return update({ theme: custom.base, customThemeId: custom.id });
      return update({ theme: THEME_SETTINGS.find((s) => s === id) ?? 'system', customThemeId: null });
    },
  };
}
