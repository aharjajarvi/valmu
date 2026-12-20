// Settings → Appearance and language (task T-047, `D-076`; spec § 6.2): the theme and the UI language
// of the user, a choice from a list each, saved at once with "Saved". They are the same settings as
// the theme and language buttons of the top bar (`TopBar.tsx`), which stay as quick switches.
import { LANGUAGES, type MessageKey, msg } from '@valmu/i18n';
import { useId, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { INPUT_CLASS } from '../workspace/labels.ts';
import { useSettings } from './context.tsx';
import { SavedNote, SettingRow, SettingRows, SettingsPage } from './parts.tsx';
import { THEME_SETTINGS, type ThemeSetting } from './store.ts';

const THEME_LABELS: Readonly<Record<ThemeSetting, MessageKey>> = {
  system: msg('settings.theme.system'),
  light: msg('settings.theme.light'),
  dark: msg('settings.theme.dark'),
};

const LANGUAGE_LABELS = { fi: msg('settings.language.fi'), en: msg('settings.language.en') } as const;

export function AppearanceSettings() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const ids = { theme: useId(), language: useId() };
  const [saved, setSaved] = useState<'theme' | 'language' | null>(null);
  const save = (which: 'theme' | 'language', patch: Parameters<typeof update>[0]) => {
    setSaved(null);
    void update(patch).then((ok) => ok && setSaved(which));
  };
  return (
    <SettingsPage id="appearance" testId="settings-appearance" intro={t('settings.appearance.intro')}>
      <SettingRows>
        <SettingRow label={t('settings.appearance.theme')} help={t('settings.appearance.help.theme')} htmlFor={ids.theme}>
          <select
            id={ids.theme}
            data-testid="settings-theme"
            className={INPUT_CLASS}
            value={settings.theme}
            onChange={(e) => save('theme', { theme: THEME_SETTINGS.find((s) => s === e.target.value) ?? 'system' })}
          >
            {THEME_SETTINGS.map((s) => (
              <option key={s} value={s}>
                {t(THEME_LABELS[s])}
              </option>
            ))}
          </select>
          <SavedNote shown={saved === 'theme'} testId="settings-theme-saved" />
        </SettingRow>
        <SettingRow label={t('settings.language.label')} help={t('settings.appearance.help.language')} htmlFor={ids.language}>
          <select
            id={ids.language}
            data-testid="settings-language"
            className={INPUT_CLASS}
            value={settings.language ?? 'auto'}
            onChange={(e) => save('language', { language: LANGUAGES.find((l) => l === e.target.value) ?? null })}
          >
            <option value="auto">{t('settings.language.auto')}</option>
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {t(LANGUAGE_LABELS[l])}
              </option>
            ))}
          </select>
          <SavedNote shown={saved === 'language'} testId="settings-language-saved" />
        </SettingRow>
      </SettingRows>
    </SettingsPage>
  );
}
