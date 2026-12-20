// The data file of the documentation viewer (docs/viewer.html): what `viewer` collects and how it writes it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { main } from '../src/cli.ts';
import { collect, featureKeysIn, type GitRunner, normaliseText, parseLog, parseStatus, renderDataFile, repoUrl, stamp, type ViewerData } from '../src/viewer.ts';
import { copyBase, write } from './helpers.ts';

const noGit: GitRunner = () => [];

/** Loads a data file the way the browser does: a script that assigns window.VIEWER_DATA. */
function load(text: string): ViewerData {
  const window: { VIEWER_DATA?: ViewerData } = {};
  runInNewContext(text, { window });
  assert.ok(window.VIEWER_DATA, 'the script assigns window.VIEWER_DATA');
  // The object comes from another realm; a JSON copy compares with deepEqual.
  return JSON.parse(JSON.stringify(window.VIEWER_DATA));
}

test('repoUrl turns a GitHub https or ssh remote into the repository page, anything else into an empty string', () => {
  assert.equal(repoUrl('https://github.com/owner/name.git\n'), 'https://github.com/owner/name');
  assert.equal(repoUrl('https://github.com/owner/name'), 'https://github.com/owner/name');
  assert.equal(repoUrl('git@github.com:owner/name.git'), 'https://github.com/owner/name');
  assert.equal(repoUrl('ssh://git@github.com/owner/name.git'), 'https://github.com/owner/name');
  assert.equal(repoUrl('https://gitlab.com/owner/name.git'), '');
  assert.equal(repoUrl(''), '');
});

test('parseLog splits the log into commits with the files each touched', () => {
  const lines = ['@abc1234\t2026-11-14\tA Person\tFirst subject', 'docs/STATUS.md', 'docs/tasks/T-001.md', '', '@def5678\t2026-11-13\tA Person\tSubject\twith a tab', '', '@bad line', 'ignored.md'];
  assert.deepEqual(parseLog(lines), [
    { hash: 'abc1234', date: '2026-11-14', author: 'A Person', subject: 'First subject', files: ['docs/STATUS.md', 'docs/tasks/T-001.md'] },
    { hash: 'def5678', date: '2026-11-13', author: 'A Person', subject: 'Subject\twith a tab', files: [] },
  ]);
});

test('parseStatus keeps the path of each porcelain line, without quotes', () => {
  assert.deepEqual(parseStatus([' M docs/STATUS.md', '?? "docs/new file.md"', 'R  a.md -> b.md', '']), ['docs/STATUS.md', 'docs/new file.md', 'a.md -> b.md']);
});

test('featureKeysIn finds the feature keys of featureRoutes calls, also over two lines, not those in comments', () => {
  const text = ["// featureRoutes(app, 'ideas', …) in a comment", ' *   featureRoutes(app, \'budgets\', (r) => {', "  featureRoutes(app, 'meetings', (r) => {", "  featureRoutes(\n    app, 'sites', (r) => {", "featureRoutes(app, 'meetings', x);"].join('\n');
  assert.deepEqual(featureKeysIn(text), ['meetings', 'sites']);
});

test('normaliseText removes a byte order mark and CRLF line endings', () => {
  assert.equal(normaliseText(`${String.fromCharCode(0xfeff)}# A\r\n\r\nb\r\n`), '# A\n\nb\n');
});

test('stamp is the local date and time to the minute', () => {
  assert.equal(stamp(new Date(2026, 0, 5, 7, 3, 59)), '2026-01-05 07:03');
});

test('renderDataFile writes a script that assigns the data; a closing script tag in a document stays text', () => {
  const data: ViewerData = {
    generated: '2026-11-14 10:00', root: 'C:/r', repo: '', branch: 'main', commit: 'abc', dirty: [], files: ['a.md'],
    docs: { 'a.md': '# A\n</script><script>alert(1)</script>\n' }, recent: [], texts: {}, featureRoutes: {},
  };
  const text = renderDataFile(data);
  assert.ok(text.startsWith('// Written by tasklint viewer.'));
  assert.ok(!text.includes('</script'), 'no literal closing tag');
  assert.deepEqual(load(text), data);
});

test('collect without git lists every file, reads every Markdown file and the feature list', () => {
  const root = copyBase();
  write(root, 'packages/schema/src/features.ts', "export const OPTIONAL_FEATURES = [\r\n  { key: 'meetings', specName: 'Meetings', defaultOn: true },\r\n];\r\n");
  write(root, 'apps/server/src/meetings/routes.ts', "featureRoutes(app, 'meetings', (r) => {});\n");
  write(root, 'node_modules/x/README.md', '# not listed\n');
  const d = collect(root, { git: noGit, now: new Date(2026, 10, 14, 9, 5) });
  assert.equal(d.generated, '2026-11-14 09:05');
  assert.equal(d.repo, '');
  assert.equal(d.branch, '');
  assert.deepEqual(d.recent, []);
  assert.ok(d.files.includes('docs/tasks/T-001.md'));
  assert.ok(d.files.includes('LICENSE'));
  assert.ok(!d.files.some((f) => f.startsWith('node_modules/')), 'node_modules is skipped');
  assert.deepEqual(d.files, [...d.files].sort());
  assert.deepEqual(Object.keys(d.docs).sort(), d.files.filter((f) => f.endsWith('.md')));
  assert.equal(d.texts['packages/schema/src/features.ts'].includes('\r'), false);
  assert.deepEqual(d.featureRoutes, { meetings: ['apps/server/src/meetings/routes.ts'] });
});

test('collect takes the GitHub link from the remote `github`, else from `origin`', () => {
  const root = copyBase();
  const remotes: Record<string, string> = { origin: 'https://github.com/o/fallback.git' };
  const git: GitRunner = (_r, args) => (args[0] === 'remote' ? (remotes[args[2]] ? [remotes[args[2]]] : []) : []);
  assert.equal(collect(root, { git }).repo, 'https://github.com/o/fallback');
  remotes.github = 'git@github.com:o/main.git';
  assert.equal(collect(root, { git }).repo, 'https://github.com/o/main');
});

test('collect lists the files git names and reads only those Markdown files', () => {
  const root = copyBase();
  write(root, 'docs/ignored.md', '# Ignored\n');
  const git: GitRunner = (_r, args) => {
    if (args.includes('ls-files') && args.includes('-co')) return ['docs/TASKS.md', 'docs/tasks/T-001.md', 'docs/gone.md', 'LICENSE', ''];
    if (args.includes('ls-files')) return ['docs/TASKS.md'];
    if (args[0] === 'rev-parse') return [args.includes('--short') ? 'abc1234' : 'main'];
    return [];
  };
  const d = collect(root, { git });
  assert.deepEqual(d.files, ['LICENSE', 'docs/TASKS.md', 'docs/gone.md', 'docs/tasks/T-001.md']);
  assert.deepEqual(Object.keys(d.docs), ['docs/TASKS.md', 'docs/tasks/T-001.md'], 'a listed file that is gone is not read');
  assert.equal(d.branch, 'main');
  assert.equal(d.commit, 'abc1234');
});

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

test('viewer writes the data file of a real git repository', { skip: !hasGit && 'git is not installed' }, () => {
  const root = copyBase();
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'github', 'https://github.com/o/r.git');
  write(root, '.gitignore', 'docs/viewer-data.js\ndocs/generated.html\nsecret/\n');
  write(root, 'secret/notes.md', '# Not listed\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'First commit');
  write(root, 'docs/STATUS.md', '# Status\n');
  write(root, 'docs/generated.html', '<p>generated</p>\n');
  const logs: string[] = [];
  assert.equal(main(['viewer', '--root', root], (s) => logs.push(s)), 0);
  assert.match(logs.join('\n'), /written: \d+ documents/);
  const d = load(readFileSync(join(root, 'docs/viewer-data.js'), 'utf8'));
  assert.equal(d.repo, 'https://github.com/o/r');
  assert.equal(d.branch, 'main');
  assert.match(d.commit, /^[0-9a-f]{7,}$/);
  assert.deepEqual(d.dirty, ['docs/STATUS.md']);
  assert.equal(d.recent.length, 1);
  assert.equal(d.recent[0].subject, 'First commit');
  assert.ok(d.recent[0].files.includes('docs/tasks/T-001.md'));
  assert.ok(d.docs['docs/STATUS.md'] !== undefined, 'an untracked document is read');
  assert.ok(!d.files.includes('secret/notes.md'), 'an ignored file outside docs/ is not listed');
  assert.ok(d.files.includes('docs/generated.html'), 'the ignored files under docs/ are listed');
});

test('viewer --out writes elsewhere; --out with another command is a usage error', () => {
  const root = copyBase();
  assert.equal(main(['viewer', '--out', 'out.js', '--root', root], () => {}), 0);
  assert.ok(load(readFileSync(join(root, 'out.js'), 'utf8')).docs['docs/TASKS.md'] !== undefined);
  assert.equal(main(['lint', '--out', 'x.js', '--root', root], () => {}, () => {}), 2);
  assert.equal(main(['viewer', '--out'], () => {}, () => {}), 2);
});
