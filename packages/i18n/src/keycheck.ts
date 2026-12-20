// The message key check (spec § 6.2, § 12.5 "Languages"; T-009 C2 and trap T1).
// It compares the keys used in the source code with every language file, so a key that is
// missing from both files fails as well as a key missing from one. Used by
// `packages/i18n/test/keys.test.ts`, which runs in the `unit` suite of `npm run check`.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface SourceFile {
  path: string;
  text: string;
}

export type KeyProblem =
  | { kind: 'missing'; language: string; key: string; usedIn: string[] }
  | { kind: 'unused'; language: string; key: string }
  | { kind: 'empty'; language: string; key: string }
  | { kind: 'placeholders'; key: string; detail: string };

/**
 * Keys reach the code only as string literals in `t('…')` or `msg('…')` calls
 * (`useI18n().t` and `msg` of `@valmu/i18n`). Any other way of building a key is not seen here.
 */
const KEY_CALL = /\b(?:t|msg)\(\s*(['"])([A-Za-z0-9_.-]+)\1/g;

export function findUsedKeys(text: string): string[] {
  return [...text.matchAll(KEY_CALL)].map((m) => m[2] as string);
}

function placeholders(message: string): string {
  return [...message.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(',');
}

/** Every problem with the language files against the sources. An empty list passes. */
export function checkKeys(files: Readonly<Record<string, Readonly<Record<string, string>>>>, sources: readonly SourceFile[]): KeyProblem[] {
  const problems: KeyProblem[] = [];
  const used = new Map<string, string[]>();
  for (const source of sources) {
    for (const key of findUsedKeys(source.text)) used.set(key, [...(used.get(key) ?? []), source.path]);
  }
  const allKeys = new Set<string>(used.keys());
  for (const messages of Object.values(files)) for (const key of Object.keys(messages)) allKeys.add(key);

  for (const [language, messages] of Object.entries(files)) {
    for (const key of [...allKeys].sort()) {
      const value = messages[key];
      if (value === undefined) problems.push({ kind: 'missing', language, key, usedIn: used.get(key) ?? [] });
      else if (value.trim() === '') problems.push({ kind: 'empty', language, key });
      if (value !== undefined && !used.has(key)) problems.push({ kind: 'unused', language, key });
    }
  }

  const languages = Object.keys(files);
  for (const key of [...allKeys].sort()) {
    const sets = languages.map((l) => {
      const value = files[l]?.[key];
      return value === undefined ? undefined : `${l}: {${placeholders(value)}}`;
    });
    const present = sets.filter((s): s is string => s !== undefined);
    const distinct = new Set(present.map((s) => s.slice(s.indexOf(':'))));
    if (distinct.size > 1) problems.push({ kind: 'placeholders', key, detail: present.join('; ') });
  }
  return problems;
}

/** Reads every `.ts` and `.tsx` file under the given folders. */
export function readSources(roots: readonly string[]): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(name)) out.push({ path: full, text: readFileSync(full, 'utf8') });
    }
  };
  for (const root of roots) walk(root);
  return out;
}

export function describeProblem(p: KeyProblem): string {
  switch (p.kind) {
    case 'missing':
      return `key "${p.key}" is missing from ${p.language}.json${p.usedIn.length > 0 ? ` (used in ${p.usedIn.join(', ')})` : ''}`;
    case 'unused':
      return `key "${p.key}" in ${p.language}.json is not used in the code`;
    case 'empty':
      return `key "${p.key}" in ${p.language}.json is empty`;
    case 'placeholders':
      return `key "${p.key}" has different placeholders: ${p.detail}`;
  }
}
