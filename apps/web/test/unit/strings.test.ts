// No user-facing string is written in a component (spec § 6.2): JSX text and the text
// attributes must come from `t()`. Product-neutral symbols (`+`, `…`) are allowed.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..', '..', 'src');

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return tsxFiles(full);
    return full.endsWith('.tsx') ? [full] : [];
  });
}

const LETTER = /\p{L}/u;
/** JSX text between tags on one line, e.g. `<p>Hello</p>` or `>Hello<`. */
const JSX_TEXT = />([^<>{}]*)</g;
/** A text attribute with a literal value. */
const TEXT_ATTRIBUTE = /\b(?:aria-label|aria-description|title|placeholder|alt|label)=["']([^"']*)["']/g;

function hardCodedStrings(text: string): string[] {
  const found: string[] = [];
  text.split('\n').forEach((line, i) => {
    // Comments and type declarations (`interface P extends A<B>, C<D>`) are not JSX.
    if (/^\s*(\/\/|\*|\/\*|(export\s+)?(interface|type)\s)/.test(line)) return;
    for (const m of line.matchAll(JSX_TEXT)) {
      const value = (m[1] ?? '').trim();
      // Generic type arguments (`useState<string>(x)`) and arrows are code, not text.
      if (LETTER.test(value) && !/[=();:|&]/.test(value)) found.push(`${i + 1}: ${value}`);
    }
    for (const m of line.matchAll(TEXT_ATTRIBUTE)) {
      if (LETTER.test(m[1] ?? '')) found.push(`${i + 1}: ${m[0]}`);
    }
  });
  return found;
}

describe('§ 6.2 no string is hard-coded in a component', () => {
  it('finds a hard-coded string (the scan works)', () => {
    expect(hardCodedStrings('return <p className="x">Hello</p>;')).toEqual(['1: Hello']);
    expect(hardCodedStrings('<button aria-label="Close">')).toHaveLength(1);
    expect(hardCodedStrings('<p>{t(\'a.b\')}</p>; useState<string | undefined>(undefined)')).toEqual([]);
  });

  it('every .tsx file in apps/web/src', () => {
    const files = tsxFiles(SRC);
    expect(files.length).toBeGreaterThan(5);
    const found = files.flatMap((file) => hardCodedStrings(readFileSync(file, 'utf8')).map((s) => `${path.relative(SRC, file)}:${s}`));
    expect(found).toEqual([]);
  });
});
