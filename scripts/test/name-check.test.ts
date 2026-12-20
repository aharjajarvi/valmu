// T-042 C6: the name check finds the stems of a private list in what a push adds. The stems here are
// invented (`zorbl`, `\bqwix`); the real list is never in the repository.
import { describe, expect, it } from 'vitest';
import { COMMIT_MARKER, findInLog, findInText, parseStems, pushRevs, report } from '../name-check-core.ts';

const STEMS = parseStems('# invented stems\n\nzorbl\n\\bqwix\n');

/** The shape of `git log --format=<COMMIT_MARKER>%H%n%B -p --text --unified=0`. */
function log(...commits: { sha: string; message: string; diff: string }[]): string {
  return commits.map((c) => `${COMMIT_MARKER}${c.sha}\n${c.message}\n\n${c.diff}`).join('\n');
}

describe('parseStems', () => {
  it('reads one case-insensitive pattern per line and skips empty lines and comments', () => {
    expect(STEMS).toHaveLength(2);
    expect(STEMS.every((s) => s.flags.includes('i'))).toBe(true);
    expect(parseStems('# only a comment\n\n')).toEqual([]);
  });
});

describe('findInText', () => {
  it('finds a stem in any case and any inflected form, and keeps \\b where the pattern has it', () => {
    const found = findInText(STEMS, 'yksi\nZorblin linja\nauto qwixx\naqwix ei', 'tree', 'docs/a.md');
    expect(found.map((f) => [f.line, f.text])).toEqual([
      [2, 'Zorblin linja'],
      [3, 'auto qwixx'],
    ]);
  });
});

describe('findInLog (what a commit adds)', () => {
  const diff = [
    'diff --git a/docs/a.md b/docs/a.md',
    '--- a/docs/a.md',
    '+++ b/docs/a.md',
    '@@ -3 +3,2 @@',
    '-vanha zorbl rivi',
    '+uusi rivi',
    '+toinen ZORBLILLE',
  ].join('\n');

  it('reports an added line with its file and line number, not a removed line', () => {
    const found = findInLog(STEMS, log({ sha: 'a'.repeat(40), message: 'Muutos', diff }));
    expect(found).toEqual([{ where: 'a'.repeat(40), file: 'docs/a.md', line: 4, text: 'toinen ZORBLILLE' }]);
  });

  it('reports a name in a commit message and in a file name', () => {
    const renamed = 'diff --git a/x/qwix.md b/x/qwix.md\nnew file mode 100644\n--- /dev/null\n+++ b/x/qwix.md\n@@ -0,0 +1 @@\n+puhdas';
    const found = findInLog(STEMS, log({ sha: 'b'.repeat(40), message: 'Lisää zorbl-kuva', diff: renamed }));
    expect(found.map((f) => f.file)).toEqual(['(message)', '(path)']);
  });

  it('a commit that only removes a name passes', () => {
    const removal = 'diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1 +0,0 @@\n-zorbl';
    expect(findInLog(STEMS, log({ sha: 'c'.repeat(40), message: 'Poista nimi', diff: removal }))).toEqual([]);
  });

  it('keeps the findings of several commits apart', () => {
    const one = 'diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -0,0 +1 @@\n+zorbl';
    const found = findInLog(STEMS, log({ sha: 'd'.repeat(40), message: 'Yksi', diff: one }, { sha: 'e'.repeat(40), message: 'Kaksi', diff: one }));
    expect(found.map((f) => f.where[0])).toEqual(['d', 'e']);
    expect(report(found)).toContain('name check: dddddddddddd a.md:1: zorbl');
  });
});

describe('pushRevs (the standard input of a pre-push hook)', () => {
  const zero = '0'.repeat(40);
  const local = '1'.repeat(40);
  const remote = '2'.repeat(40);

  it('an updated ref sends remote..local; a new ref sends what no remote ref has; a deleted ref sends nothing', () => {
    const stdin = [
      `refs/heads/main ${local} refs/heads/main ${remote}`,
      `refs/heads/new ${local} refs/heads/new ${zero}`,
      `(delete) ${zero} refs/heads/old ${remote}`,
      '',
    ].join('\n');
    expect(pushRevs(stdin, 'origin')).toEqual([[`${remote}..${local}`], [local, '--not', '--remotes=origin']]);
  });
});
