// The UI language for components: `const { t } = useI18n()`. No user-facing string is written in a
// component; every string is a key in `packages/i18n/src/{fi,en}.json` (spec § 6.2).
import {
  detectLanguage,
  formatCalendarDate,
  formatDate,
  formatNumber,
  type Language,
  type MessageKey,
  type MessageParams,
  translate,
} from '@valmu/i18n';
import { createContext, type ReactNode, useContext, useEffect, useMemo } from 'react';
import { useSettings } from '../settings/context.tsx';

export interface I18n {
  language: Language;
  t(key: MessageKey, params?: MessageParams): string;
  formatDate(date: Date): string;
  /** A calendar date `YYYY-MM-DD` as that day, whatever the browser's time zone. */
  formatCalendarDate(date: string): string;
  formatNumber(value: number, options?: Intl.NumberFormatOptions): string;
}

const I18nContext = createContext<I18n | null>(null);

function browserLanguages(): readonly string[] {
  return typeof navigator === 'undefined' ? [] : navigator.languages;
}

/** The language setting, or the browser's language when the setting is empty. Sets `<html lang>`. */
export function I18nProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const language = settings.language ?? detectLanguage(browserLanguages());

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const value = useMemo<I18n>(
    () => ({
      language,
      t: (key, params) => translate(language, key, params),
      formatDate: (date) => formatDate(language, date),
      formatCalendarDate: (date) => formatCalendarDate(language, date),
      formatNumber: (n, options) => formatNumber(language, n, options),
    }),
    [language],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n() outside <I18nProvider>');
  return value;
}
