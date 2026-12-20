// The name check of T-042 C6: finds the names of a private list in text that is about to be pushed.
// The list is never in the repository: one regular expression per line in a stems file outside the
// tracked tree (default `.git/info/name-stems`, or the path in `VALMU_NAME_STEMS`). Pure functions only;
// `name-check.ts` runs git and calls them.

export interface Finding {
  /** A commit (`<sha>`), or a tracked file of the working tree (`tree`). */
  where: string;
  /** The file, or `(message)` for a commit message, or `(path)` for a file name. */
  file: string;
  line: number;
  text: string;
}

/** One regular expression per line, case-insensitive; empty lines and lines starting with `#` are skipped. */
export function parseStems(text: string): RegExp[] {
  const stems: RegExp[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    stems.push(new RegExp(line, 'iu'));
  }
  return stems;
}

export function matches(stems: readonly RegExp[], text: string): boolean {
  return stems.some((s) => s.test(text));
}

/** Every line of one text that holds a stem. */
export function findInText(stems: readonly RegExp[], text: string, where: string, file: string): Finding[] {
  const found: Finding[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (matches(stems, line)) found.push({ where, file, line: i + 1, text: line.trim().slice(0, 200) });
  }
  return found;
}

/** The marker `name-check.ts` puts before each commit in `git log --format`. */
export const COMMIT_MARKER = '\u0001commit ';

/**
 * Reads the output of `git log --format=<COMMIT_MARKER>%H%n%B -p --text --unified=0 --no-color` and
 * returns the stems in what the commits add: each message line, each file name of a `diff --git` header
 * and each added line. A removed line is not a finding: removing a name is what the check wants.
 */
export function findInLog(stems: readonly RegExp[], log: string): Finding[] {
  const found: Finding[] = [];
  let commit = '';
  let file = '(message)';
  let inDiff = false;
  let addedLine = 0;
  let messageLine = 0;
  for (const line of log.split(/\r?\n/)) {
    if (line.startsWith(COMMIT_MARKER)) {
      commit = line.slice(COMMIT_MARKER.length).trim();
      file = '(message)';
      inDiff = false;
      messageLine = 0;
      continue;
    }
    if (line.startsWith('diff --git ')) {
      inDiff = true;
      file = line.replace(/^diff --git a\/(.*) b\/.*$/, '$1');
      if (matches(stems, line)) found.push({ where: commit, file: '(path)', line: 0, text: line.slice('diff --git '.length) });
      continue;
    }
    if (!inDiff) {
      messageLine++;
      if (matches(stems, line)) found.push({ where: commit, file: '(message)', line: messageLine, text: line.trim().slice(0, 200) });
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      addedLine = Number(hunk[1]);
      continue;
    }
    if (line.startsWith('+++ ') || line.startsWith('--- ')) continue;
    if (line.startsWith('+')) {
      if (matches(stems, line.slice(1))) found.push({ where: commit, file, line: addedLine, text: line.slice(1).trim().slice(0, 200) });
      addedLine++;
    }
  }
  return found;
}

const ZERO = /^0+$/;

/**
 * The `git log` revision arguments for each ref of a pre-push hook's standard input
 * (`<local ref> <local sha> <remote ref> <remote sha>` per line). A deleted ref sends nothing; a new
 * ref sends every commit that no ref of the remote has; an updated ref sends `<remote sha>..<local sha>`.
 */
export function pushRevs(stdin: string, remote: string): string[][] {
  const revs: string[][] = [];
  for (const raw of stdin.split(/\r?\n/)) {
    const parts = raw.trim().split(/\s+/);
    if (parts.length !== 4) continue;
    const [, localSha, , remoteSha] = parts as [string, string, string, string];
    if (ZERO.test(localSha)) continue;
    revs.push(ZERO.test(remoteSha) ? [localSha, '--not', `--remotes=${remote}`] : [`${remoteSha}..${localSha}`]);
  }
  return revs;
}

export function report(found: readonly Finding[]): string {
  return found.map((f) => `name check: ${f.where.slice(0, 12)} ${f.file}${f.line ? `:${f.line}` : ''}: ${f.text}`).join('\n');
}
