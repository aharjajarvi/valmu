// T-009 C2: a key missing from fi.json or en.json, or unused, fails `check` (unit suite).
// Trap T1: the check compares the keys used in the code with both files, so a key missing from
// both files fails too.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkKeys, describeProblem, findUsedKeys, readSources } from '../src/keycheck.ts';

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');
/** Folders whose code uses message keys. A new client package adds its source folder here. */
const SOURCE_ROOTS = [path.join(REPO, 'apps', 'web', 'src')];

function readLanguageFile(name: string): Record<string, string> {
  return JSON.parse(readFileSync(path.join(REPO, 'packages', 'i18n', 'src', `${name}.json`), 'utf8')) as Record<string, string>;
}

describe('§ 12.5 Languages: every key present in fi and en; no unused keys', () => {
  it('fi.json and en.json have every key the code uses, and no other key', () => {
    const sources = readSources(SOURCE_ROOTS).map((s) => ({ ...s, path: path.relative(REPO, s.path) }));
    expect(sources.length).toBeGreaterThan(0);
    const problems = checkKeys({ fi: readLanguageFile('fi'), en: readLanguageFile('en') }, sources).map(describeProblem);
    expect(problems).toEqual([]);
  });

  it('the code uses keys through t() and msg() (the scan finds them)', () => {
    const used = new Set(readSources(SOURCE_ROOTS).flatMap((s) => findUsedKeys(s.text)));
    expect(used.has('nav.tasks')).toBe(true);
    expect(used.size).toBeGreaterThan(20);
  });
});

describe('the key check itself', () => {
  const source = [{ path: 'a.tsx', text: "t('a.one'); msg(\"a.two\"); t('a.three', { n: 1 });" }];

  it('passes when both files have exactly the used keys', () => {
    const files = {
      fi: { 'a.one': 'yksi', 'a.two': 'kaksi', 'a.three': '{n} kolme' },
      en: { 'a.one': 'one', 'a.two': 'two', 'a.three': '{n} three' },
    };
    expect(checkKeys(files, source)).toEqual([]);
  });

  it('T1: fails when both files miss the same key', () => {
    const files = { fi: { 'a.one': 'yksi', 'a.three': '{n}' }, en: { 'a.one': 'one', 'a.three': '{n}' } };
    const problems = checkKeys(files, source);
    expect(problems).toContainEqual({ kind: 'missing', language: 'fi', key: 'a.two', usedIn: ['a.tsx'] });
    expect(problems).toContainEqual({ kind: 'missing', language: 'en', key: 'a.two', usedIn: ['a.tsx'] });
  });

  it('fails on a key missing from one file, an unused key, an empty value and different placeholders', () => {
    const files = {
      fi: { 'a.one': 'yksi', 'a.two': ' ', 'a.three': 'kolme', 'a.extra': 'x' },
      en: { 'a.one': 'one', 'a.two': 'two', 'a.three': '{n} three' },
    };
    const kinds = checkKeys(files, source).map((p) => `${p.kind}:${p.key}`);
    expect(kinds).toEqual(
      expect.arrayContaining(['missing:a.extra', 'unused:a.extra', 'empty:a.two', 'placeholders:a.three']),
    );
  });
});
