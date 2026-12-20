// The name check of T-042 C6. Refuses what holds a name of the private stems file
// (`name-check-core.ts` says what the file is and where it is). Without the file it says that it did
// not run and exits 0, so a clone without the list (CI, another machine) is not blocked.
//
//   tsx scripts/name-check.ts tree                    the tracked files of the working tree, and their names
//   tsx scripts/name-check.ts range <rev>...          what the commits of `git log <rev>...` add
//   tsx scripts/name-check.ts pre-push <remote> <url> the commits a push sends (`.githooks/pre-push`)
//
// Exit code: 0 no finding (or no stems file), 1 a finding, 2 a usage or git error.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { COMMIT_MARKER, type Finding, findInLog, findInText, matches, parseStems, pushRevs, report } from './name-check-core.ts';

function git(args: readonly string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
}

function stemsFile(): string {
  const fromEnv = process.env.VALMU_NAME_STEMS;
  if (fromEnv) return path.resolve(fromEnv);
  return path.resolve(git(['rev-parse', '--git-path', 'info/name-stems']).trim());
}

function logOf(revs: readonly string[]): string {
  return git(['log', `--format=${COMMIT_MARKER}%H%n%B`, '-p', '--text', '--unified=0', '--no-color', '--no-ext-diff', '--no-renames', ...revs]);
}

function main(): number {
  const [mode, ...rest] = process.argv.slice(2);
  if (mode !== 'tree' && mode !== 'range' && mode !== 'pre-push') {
    console.error('usage: tsx scripts/name-check.ts tree | range <rev>... | pre-push <remote> <url>');
    return 2;
  }
  const file = stemsFile();
  if (!existsSync(file)) {
    console.log(`name check: did not run: no stems file at ${file} (T-042 C6)`);
    return 0;
  }
  const stems = parseStems(readFileSync(file, 'utf8'));
  if (stems.length === 0) {
    console.log(`name check: did not run: the stems file ${file} holds no pattern (T-042 C6)`);
    return 0;
  }

  const found: Finding[] = [];
  let what = '';
  if (mode === 'tree') {
    const files = git(['ls-files', '-z']).split('\0').filter(Boolean);
    for (const f of files) {
      if (matches(stems, f)) found.push({ where: 'tree', file: '(path)', line: 0, text: f });
      if (existsSync(f)) found.push(...findInText(stems, readFileSync(f, 'utf8'), 'tree', f));
    }
    what = `${files.length} tracked files`;
  } else if (mode === 'range') {
    if (rest.length === 0) {
      console.error('usage: tsx scripts/name-check.ts range <rev>...');
      return 2;
    }
    found.push(...findInLog(stems, logOf(rest)));
    what = `the commits of ${rest.join(' ')}`;
  } else {
    const remote = rest[0];
    if (!remote) {
      console.error('usage: tsx scripts/name-check.ts pre-push <remote> <url>');
      return 2;
    }
    const revs = pushRevs(readFileSync(0, 'utf8'), remote);
    for (const r of revs) found.push(...findInLog(stems, logOf(r)));
    what = `the commits of ${revs.length} pushed ref(s)`;
  }

  if (found.length > 0) {
    console.error(report(found));
    console.error(`name check: FAIL: ${found.length} finding(s) in ${what}; stems from ${file}`);
    return 1;
  }
  console.log(`name check: passed: ${stems.length} patterns, ${what}`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`name check: error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
