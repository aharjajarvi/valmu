import { describe, expect, it } from 'vitest';
import { detectLanguage, formatDate, formatNumber, isoWeek, MESSAGES, parseLanguage, translate, WEEK_STARTS_ON } from '../src/index.ts';

// Intl uses a no-break space (U+00A0) as the Finnish group separator; the spec writes a space.
const plain = (s: string): string => s.replace(/[  ]/g, ' ');

describe('§ 6.2 dates and numbers follow the UI language', () => {
  const date = new Date(Date.UTC(2026, 10, 15, 12));

  it('formats a date as 15.11.2026 in Finnish and 15 Nov 2026 in English', () => {
    expect(formatDate('fi', date, 'UTC')).toBe('15.11.2026');
    expect(formatDate('en', date, 'UTC')).toBe('15 Nov 2026');
  });

  it('formats a number as 1 234,56 in Finnish and 1,234.56 in English', () => {
    expect(plain(formatNumber('fi', 1234.56))).toBe('1 234,56');
    expect(formatNumber('en', 1234.56)).toBe('1,234.56');
  });

  it('starts the week on Monday and gives ISO week numbers', () => {
    expect(WEEK_STARTS_ON).toBe(1);
    expect(isoWeek(new Date(2026, 10, 12))).toBe(46);
    expect(isoWeek(new Date(2026, 0, 1))).toBe(1);
    // 2026-12-31 is a Thursday: week 53 of 2026. 2027-01-01 is still in that week.
    expect(isoWeek(new Date(2026, 11, 31))).toBe(53);
    expect(isoWeek(new Date(2027, 0, 1))).toBe(53);
    expect(isoWeek(new Date(2027, 0, 4))).toBe(1);
  });
});

describe('§ 6.2 the UI language defaults to the browser language, Finnish if neither matches', () => {
  it.each([
    [['fi-FI', 'en-US'], 'fi'],
    [['en-US'], 'en'],
    [['sv-SE', 'en-GB'], 'en'],
    [['de-DE'], 'fi'],
    [[], 'fi'],
  ] as const)('%j gives %s', (preferred, expected) => {
    expect(detectLanguage(preferred)).toBe(expected);
  });

  it('accepts only a supported language as a stored value', () => {
    expect(parseLanguage('en')).toBe('en');
    expect(parseLanguage('sv')).toBeNull();
    expect(parseLanguage(3)).toBeNull();
  });
});

describe('translate', () => {
  it('replaces placeholders and leaves an unknown one as written', () => {
    expect(translate('en', 'shell.today', { date: '15 Jan 2026', week: 3 })).toBe('15 Jan 2026 · week 3');
    expect(translate('fi', 'shell.today', { date: '15.1.2026', week: 3 })).toBe('15.1.2026 · vko 3');
    expect(translate('en', 'shell.today')).toBe('{date} · week {week}');
  });

  it('has the same number of messages in every language', () => {
    expect(Object.keys(MESSAGES.fi).length).toBe(Object.keys(MESSAGES.en).length);
  });
});
