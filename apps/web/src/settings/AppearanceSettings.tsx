// Settings → Appearance and language (task T-047, `D-076`; spec § 6.2): the theme and the UI language
// of the user, a choice from a list each, saved at once with "Saved". They are the same settings as
// the theme and language buttons of the top bar (`TopBar.tsx`), which stay as quick switches.
// T-067: the user's own themes are in the list of themes, and are made below (`CustomThemes.tsx`).
import { LANGUAGES, msg } from '@valmu/i18n';
import { useId, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { INPUT_CLASS } from '../workspace/labels.ts';
import { useSettings } from './context.tsx';
import { CustomThemes } from './CustomThemes.tsx';
import { SavedNote, SettingRow, SettingRows, SettingsPage } from './parts.tsx';
import { useThemeChoices } from './theme-choices.ts';

const LANGUAGE_LABELS = { fi: msg('settings.language.fi'), en: msg('settings.language.en') } as const;

export function AppearanceSettings() {
  const { t } = useI18n();
  const { settings, update } = useSettings();
  const ids = { theme: useId(), language: useId() };
  const [saved, setSaved] = useState<'theme' | 'language' | null>(null);
  const themes = useThemeChoices();
  const save = (which: 'theme' | 'language', saving: ReturnType<typeof update>) => {
    setSaved(null);
    void saving.then((ok) => ok && setSaved(which));
  };
  return (
    <SettingsPage id="appearance" testId="settings-appearance" intro={t('settings.appearance.intro')}>
      <SettingRows>
        <SettingRow label={t('settings.appearance.theme')} help={t('settings.appearance.help.theme')} htmlFor={ids.theme}>
          <select
            id={ids.theme}
            data-testid="settings-theme"
            className={`${INPUT_CLASS} max-w-full`}
            value={themes.current.id}
            onChange={(e) => save('theme', themes.choose(e.target.value))}
          >
            {themes.choices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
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
            onChange={(e) => save('language', update({ language: LANGUAGES.find((l) => l === e.target.value) ?? null }))}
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
      <CustomThemes />
    </SettingsPage>
  );
}
