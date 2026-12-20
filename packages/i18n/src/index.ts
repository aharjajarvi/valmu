// User-facing strings in Finnish and English, and the date and number formats of each language
// (spec § 6.2). One flat JSON file per language; `en.json` defines the key type, and `fi.json`
// must have exactly the same keys (checked by the type below and by `test/keys.test.ts`).
// Adding a language means adding one JSON file and one entry in MESSAGES.
// The import attribute lets Node.js load the files too (the end-to-end tests import this module).
import en from './en.json' with { type: 'json' };
import fi from './fi.json' with { type: 'json' };

export const LANGUAGES = ['fi', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

/** The language used when the browser asks for neither Finnish nor English (spec § 6.2). */
export const FALLBACK_LANGUAGE: Language = 'fi';

/** Every message key. A key that is not in `en.json` is a type error wherever it is used. */
export type MessageKey = keyof typeof en;
export type Messages = Readonly<Record<MessageKey, string>>;

// A key missing from fi.json is a type error here.
const fiMessages: Messages = fi;
const enMessages: Messages = en;

export const MESSAGES: Readonly<Record<Language, Messages>> = { fi: fiMessages, en: enMessages };

/** Values for `{name}` placeholders in a message. */
export type MessageParams = Readonly<Record<string, string | number>>;

/**
 * Marks a string literal as a message key without translating it, for tables that store keys
 * (navigation, shortcuts). The key check finds keys only in `t('…')` and `msg('…')` calls.
 */
export function msg<K extends MessageKey>(key: K): K {
  return key;
}

/** The message for `key` in `language`, with `{name}` placeholders replaced from `params`. */
export function translate(language: Language, key: MessageKey, params?: MessageParams): string {
  const template = MESSAGES[language][key];
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = params[name];
    return value === undefined ? whole : String(value);
  });
}

function isLanguage(value: string): value is Language {
  return (LANGUAGES as readonly string[]).includes(value);
}

/**
 * The UI language from the browser's preferred languages (`navigator.languages`): the first one
 * whose primary subtag is a supported language, otherwise Finnish (spec § 6.2).
 */
export function detectLanguage(preferred: readonly string[]): Language {
  for (const tag of preferred) {
    const primary = tag.toLowerCase().split('-')[0] ?? '';
    if (isLanguage(primary)) return primary;
  }
  return FALLBACK_LANGUAGE;
}

/** Parses a stored value; anything that is not a supported language gives `null`. */
export function parseLanguage(value: unknown): Language | null {
  return typeof value === 'string' && isLanguage(value) ? value : null;
}

/** BCP 47 locale used with `Intl` for each language. English uses day-month-year (spec § 6.2). */
const LOCALES: Readonly<Record<Language, string>> = { fi: 'fi-FI', en: 'en-GB' };

const DATE_OPTIONS: Readonly<Record<Language, Intl.DateTimeFormatOptions>> = {
  fi: { day: 'numeric', month: 'numeric', year: 'numeric' },
  en: { day: 'numeric', month: 'short', year: 'numeric' },
};

/** A date in the language's format: `15.11.2026` (fi), `15 Nov 2026` (en). */
export function formatDate(language: Language, date: Date, timeZone?: string): string {
  return new Intl.DateTimeFormat(LOCALES[language], {
    ...DATE_OPTIONS[language],
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

/**
 * A calendar date `YYYY-MM-DD` (a due date, a journal day; spec § 3.3: no time zone, never shifts)
 * in the language's format. It is formatted as that day in UTC, so neither the browser's nor the
 * process's time zone moves it: "noon UTC in the local zone" is the next day at UTC+13 and more.
 */
export function formatCalendarDate(language: Language, date: string): string {
  return formatDate(language, new Date(`${date}T00:00:00.000Z`), 'UTC');
}

/** A number in the language's format: `1 234,56` (fi), `1,234.56` (en). */
export function formatNumber(language: Language, value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(LOCALES[language], options).format(value);
}

/** The week starts on Monday in both languages (spec § 6.2); 1 = Monday as in ISO 8601. */
export const WEEK_STARTS_ON = 1;

/** ISO 8601 week number of the calendar date of `date` in local time. */
export function isoWeek(date: Date): number {
  const day = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const weekday = day.getUTCDay() || 7;
  // The Thursday of this week decides the week's year.
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  return Math.ceil(((day.getTime() - yearStart) / 86_400_000 + 1) / 7);
}
