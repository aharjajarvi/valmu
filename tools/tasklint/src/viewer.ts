// Writes docs/viewer-data.js: every Markdown file of the repository, the list of all its files, the recent commits and the
// optional features of the app, as one script that the committed docs/viewer.html loads. A <script src> loads from
// file:// where fetch() does not, so the viewer opens from a checkout with no server. The data file is not tracked: it
// changes with every document. Same data shape as the TaskTool viewer of another project of the owner, plus `texts` and `featureRoutes`.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

export const VIEWER_OUT = 'docs/viewer-data.js';

/** Non-Markdown files the viewer reads as data. Keep this list short: the data file is loaded on every page view. */
export const VIEWER_TEXT_FILES = ['packages/schema/src/features.ts'];

/** Where the server registers the routes of an optional feature: `featureRoutes(app, '<key>', …)`. */
export const FEATURE_ROUTES_DIR = 'apps/server/src';
const FEATURE_ROUTES_RE = /featureRoutes\(\s*\w+\s*,\s*'([a-z0-9-]+)'/g;

/** The git remotes the GitHub link is taken from, first found wins. */
export const REMOTES = ['github', 'origin'];

/** The number of commits listed. */
export const RECENT_COMMITS = 60;

export interface Commit {
  hash: string;
  date: string;
  author: string;
  subject: string;
  files: string[];
}

export interface ViewerData {
  generated: string;
  root: string;
  repo: string;
  branch: string;
  commit: string;
  dirty: string[];
  files: string[];
  docs: Record<string, string>;
  recent: Commit[];
  texts: Record<string, string>;
  featureRoutes: Record<string, string[]>;
}

/** Runs git in `root` and returns its output lines; an empty list when git fails or is missing. */
export type GitRunner = (root: string, args: string[]) => string[];

export const runGit: GitRunner = (root, args) => {
  try {
    const out = execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split(/\r?\n/);
  } catch {
    return [];
  }
};

/** https://github.com/owner/name for an https or ssh GitHub remote; empty for anything else. */
export function repoUrl(remote: string): string {
  let url = remote.trim();
  if (url.startsWith('git@github.com:')) url = `https://github.com/${url.slice('git@github.com:'.length)}`;
  if (url.startsWith('ssh://git@github.com/')) url = `https://github.com/${url.slice('ssh://git@github.com/'.length)}`;
  if (url.endsWith('.git')) url = url.slice(0, -4);
  url = url.replace(/\/+$/, '');
  return /^https:\/\/github\.com\/[^/\s]+\/[^/\s]+$/.test(url) ? url : '';
}

/** `git log --name-only --format=@%h\t%ad\t%an\t%s`: a line `@<hash>\t<date>\t<author>\t<subject>` starts a commit. */
export function parseLog(lines: string[]): Commit[] {
  const out: Commit[] = [];
  let cur: Commit | null = null;
  for (const line of lines) {
    if (line.startsWith('@')) {
      if (cur) out.push(cur);
      const p = line.slice(1).split('\t');
      cur = p.length >= 4 ? { hash: p[0], date: p[1], author: p[2], subject: p.slice(3).join('\t'), files: [] } : null;
    } else if (line.length > 0 && cur) cur.files.push(line);
  }
  if (cur) out.push(cur);
  return out;
}

/** `git status --porcelain` lines to paths; a rename keeps `old -> new` as git prints it. */
export function parseStatus(lines: string[]): string[] {
  return lines.filter((l) => l.length > 3).map((l) => l.slice(3).replace(/^"|"$/g, ''));
}

/** The keys of the optional features whose routes a file registers. A comment line (an example in a doc comment) does not count. */
export function featureKeysIn(text: string): string[] {
  const code = text
    .split(/\r?\n/)
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l))
    .join('\n');
  return [...new Set([...code.matchAll(FEATURE_ROUTES_RE)].map((m) => m[1]))];
}

/** LF line endings, no byte order mark. */
export const normaliseText = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).split('\r\n').join('\n');

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', 'test-results', 'playwright-report']);

/** Every file under `root`, repo-relative with forward slashes; used when git gives no file list. */
export function walkFiles(root: string, dir = root): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    let isDir = false;
    try {
      isDir = statSync(full).isDirectory();
    } catch {
      continue;
    }
    if (isDir) {
      if (!SKIP_DIRS.has(name) && relative(root, full).replace(/\\/g, '/') !== '.claude/worktrees') out.push(...walkFiles(root, full));
    } else out.push(relative(root, full).replace(/\\/g, '/'));
  }
  return out;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Local time as `YYYY-MM-DD HH:mm`. */
export function stamp(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function collect(root: string, opts: { git?: GitRunner; now?: Date } = {}): ViewerData {
  const git = opts.git ?? runGit;
  const g = (...args: string[]) => git(root, args);
  const first = (...args: string[]) => g(...args).find((l) => l.length > 0) ?? '';

  // Tracked and untracked files that .gitignore does not exclude, and the ignored files under docs/ (the generated
  // pages the documents link to). Without git: every file under the root except .git and build output.
  let files = [
    ...g('-c', 'core.quotepath=off', 'ls-files', '-co', '--exclude-standard'),
    ...g('-c', 'core.quotepath=off', 'ls-files', '-oi', '--exclude-standard', '--', 'docs'),
  ].filter((l) => l.length > 0);
  files = [...new Set(files)];
  if (files.length === 0) files = walkFiles(root);
  files.sort();

  const docs: Record<string, string> = {};
  for (const rel of files.filter((f) => /\.md$/i.test(f))) {
    const full = join(root, rel);
    if (existsSync(full)) docs[rel] = normaliseText(readFileSync(full, 'utf8'));
  }

  const texts: Record<string, string> = {};
  for (const rel of VIEWER_TEXT_FILES) {
    const full = join(root, rel);
    if (existsSync(full)) texts[rel] = normaliseText(readFileSync(full, 'utf8'));
  }

  const featureRoutes: Record<string, string[]> = {};
  for (const rel of files.filter((f) => f.startsWith(`${FEATURE_ROUTES_DIR}/`) && f.endsWith('.ts'))) {
    const full = join(root, rel);
    if (!existsSync(full)) continue;
    for (const key of featureKeysIn(readFileSync(full, 'utf8'))) featureRoutes[key] = [...(featureRoutes[key] ?? []), rel];
  }

  let repo = '';
  for (const name of REMOTES) {
    repo = repoUrl(first('remote', 'get-url', name));
    if (repo) break;
  }

  return {
    generated: stamp(opts.now ?? new Date()),
    root: resolve(root).replace(/\\/g, '/'),
    repo,
    branch: first('rev-parse', '--abbrev-ref', 'HEAD'),
    commit: first('rev-parse', '--short', 'HEAD'),
    dirty: parseStatus(g('-c', 'core.quotepath=off', 'status', '--porcelain')),
    files,
    docs,
    recent: parseLog(g('-c', 'core.quotepath=off', 'log', '-n', String(RECENT_COMMITS), '--name-only', '--format=@%h\t%ad\t%an\t%s', '--date=short')),
    texts,
    featureRoutes,
  };
}

/** The data file: one assignment to `window.VIEWER_DATA`. Every `<` becomes the JSON escape u003c (char 92 is the backslash), so no text can close a script element. */
export function renderDataFile(data: ViewerData): string {
  const json = JSON.stringify(data).replace(/</g, `${String.fromCharCode(92)}u003c`);
  return `// Written by tasklint viewer. Not tracked; do not edit.\nwindow.VIEWER_DATA = ${json};\n`;
}

export function writeViewerData(root: string, out = VIEWER_OUT, opts: { git?: GitRunner; now?: Date } = {}): { path: string; docs: number; files: number; bytes: number } {
  const data = collect(root, opts);
  const path = resolve(root, out);
  const text = renderDataFile(data);
  writeFileSync(path, text, 'utf8');
  return { path, docs: Object.keys(data.docs).length, files: data.files.length, bytes: Buffer.byteLength(text) };
}
