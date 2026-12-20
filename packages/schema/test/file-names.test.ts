// File names and reference paths from the user (task T-016 C2, trap T1; spec § 3.2 "File names are
// treated as case-sensitive and written with a safe character set"). The API suite checks the same
// rules through the server (apps/server/test/api/attachments.test.ts).
import { describe, expect, it } from 'vitest';
import { FILE_NAME_MAX, fileExtension, isReservedFileName, pathRefusal, relativeFilePath, safeFileName } from '../src/core/file-names.ts';

describe('safeFileName: a display name that is never a path', () => {
  it.each([
    ['Kuvakaappaus åäö 2026-01-15.png', 'Kuvakaappaus åäö 2026-01-15.png'],
    ['../../evil.txt', 'evil.txt'],
    ['..\\..\\evil.txt', 'evil.txt'],
    ['/etc/passwd', 'passwd'],
    ['C:\\Windows\\win.ini', 'win.ini'],
    ['C:evil.txt', 'C_evil.txt'],
    ['\\\\palvelin\\jako\\x.txt', 'x.txt'],
    ['a.txt:stream:$DATA', 'a.txt_stream_$DATA'],
    ['CON', '_CON'],
    ['con.txt', '_con.txt'],
    ['Aux .log', '_Aux .log'],
    ['COM¹', '_COM¹'],
    ['LPT9.tar.gz', '_LPT9.tar.gz'],
    ['CONSOLE.txt', 'CONSOLE.txt'],
    ['..', 'file'],
    ['...', 'file'],
    ['', 'file'],
    ['   ', 'file'],
    ['nimi. . ', 'nimi'],
    ['.gitignore', '.gitignore'],
    ['tab\there?.txt', 'tab_here_.txt'],
    ['a\u0308.png', '\u00e4.png'],
  ])('%j → %j', (given, stored) => {
    expect(safeFileName(given)).toBe(stored);
  });

  it('keeps the extension when it shortens a long name, and never ends in a dot or a space', () => {
    const long = `${'ä'.repeat(300)}.pdf`;
    const name = safeFileName(long);
    expect(Array.from(name).length).toBe(FILE_NAME_MAX);
    expect(name.endsWith('.pdf')).toBe(true);
    expect(safeFileName(`${'a'.repeat(199)}. .x`)).not.toMatch(/[. ]$/);
  });

  it('every result is one part: no separator, no `..`, no reserved character or name', () => {
    const tricky = ['../a', 'a/..', '..\\..', 'C:', 'C:\\', '\\\\?\\C:\\x', 'nul', 'x\u0000y', 'a|b', 'a<b>c', '"q"', 'a*?'];
    for (const t of tricky) {
      const name = safeFileName(t);
      // biome-ignore lint/suspicious/noControlCharactersInRegex: the check is that no control character is left
      expect(name, t).not.toMatch(/[\\/:*?"<>|\u0000-\u001f]/);
      expect(name, t).not.toBe('..');
      expect(isReservedFileName(name), t).toBe(false);
    }
  });
});

describe('relativeFilePath: a path inside a file root', () => {
  it('accepts relative paths with either separator, spaces and åäö', () => {
    expect(relativeFilePath('Projektit/Covec linja/sähkö kaavio.pdf')).toEqual(['Projektit', 'Covec linja', 'sähkö kaavio.pdf']);
    expect(relativeFilePath('Projektit\\Covec\\a.pdf')).toEqual(['Projektit', 'Covec', 'a.pdf']);
    expect(relativeFilePath('a\u0308.pdf')).toEqual(['\u00e4.pdf']);
  });

  it.each([
    '../install-token',
    'a/../../b',
    'a/./b',
    './a',
    '/etc/passwd',
    '\\Windows',
    '\\\\server\\share\\x',
    '//server/share/x',
    'C:\\x',
    'c:x',
    'a//b',
    'a/',
    '',
    'a/CON',
    'a/nul.txt',
    'a.txt:stream',
    'a/b.',
    'a/b ',
    'a\u0000b',
    'a?b',
  ])('refuses %j', (p) => {
    expect(relativeFilePath(p)).toBeNull();
  });

  it.each([
    ['', 'empty'],
    ['/etc/passwd', 'absolute'],
    ['\\Windows', 'absolute'],
    ['\\\\server\\share\\x', 'absolute'],
    ['C:\\x', 'drive'],
    ['c:x', 'drive'],
    ['a//b', 'empty-part'],
    ['../x', 'dot-part'],
    ['a/..', 'dot-part'],
    ['./a', 'dot-part'],
    ['a?b', 'character'],
    ['a.txt:stream', 'character'],
    ['a/CON', 'device-name'],
    ['a/b.', 'trailing-dot-or-space'],
    ['Projektit/a.pdf', null],
  ] as const)('%j is refused by the rule %s (each rule is checked for what it names, though they overlap)', (p, reason) => {
    expect(pathRefusal(p)).toBe(reason);
  });

  it('refuses more than 64 parts', () => {
    expect(relativeFilePath(Array.from({ length: 65 }, () => 'a').join('/'))).toBeNull();
    expect(relativeFilePath(Array.from({ length: 64 }, () => 'a').join('/'))).toHaveLength(64);
  });

  it('extensions are lower case, without the dot', () => {
    expect([fileExtension('A.PNG'), fileExtension('.gitignore'), fileExtension('x'), fileExtension('a.tar.GZ')]).toEqual(['png', '', '', 'gz']);
  });
});
