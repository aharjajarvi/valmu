// The `generate` command: rewrites the index table of docs/TASKS.md between two marker lines.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TaskFile } from './parse.ts';
import { loadTasks, TASKS_INDEX } from './repo.ts';
import { CLOSED_STATUSES, PRIORITIES } from './rules.ts';

export const BEGIN_MARKER = '<!-- tasklint:index:begin -->';
export const END_MARKER = '<!-- tasklint:index:end -->';
export const INDEX_HEADER = ['| ID | Title | Status | Priority | Spec | Blocked by |', '|---|---|---|---|---|---|'];

/** Order of open statuses inside one priority group. */
export const OPEN_STATUS_ORDER = ['in-progress', 'todo', 'review', 'blocked'];

export interface IndexEntry {
  id: string;
  num: number;
  title: string;
  status: string;
  priority: string;
  spec: string[];
  blockedBy: string[];
  closed: string;
}

function str(v: unknown): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return v === undefined || v === null ? '' : String(v);
}

export function toEntry(t: TaskFile): IndexEntry {
  if (!t.fm || typeof t.fm.id !== 'string') throw new Error(`${t.path}: frontmatter has no id; run lint`);
  const fm = t.fm;
  return {
    id: fm.id as string,
    num: Number(String(fm.id).slice(2)),
    title: str(fm.title),
    status: str(fm.status),
    priority: str(fm.priority),
    spec: Array.isArray(fm.spec) ? fm.spec.map(String) : [],
    blockedBy: Array.isArray(fm.blocked_by) ? fm.blocked_by.map(String) : [],
    closed: str(fm.closed),
  };
}

function rankOf(list: readonly string[], v: string): number {
  const i = list.indexOf(v);
  return i < 0 ? list.length : i;
}

/**
 * Ordering rule (reproduces the row order of the hand-written table it replaced):
 * 1. Open tasks (status not done or dropped) before closed tasks.
 * 2. Open tasks: by priority must, should, later; then by status in-progress, todo, review, blocked;
 *    then by ID descending (newest first).
 * 3. Closed tasks: by `closed` date descending (most recently closed first), then by ID descending.
 */
export function compareEntries(a: IndexEntry, b: IndexEntry): number {
  const aClosed = CLOSED_STATUSES.includes(a.status);
  const bClosed = CLOSED_STATUSES.includes(b.status);
  if (aClosed !== bClosed) return aClosed ? 1 : -1;
  if (!aClosed) {
    const p = rankOf(PRIORITIES, a.priority) - rankOf(PRIORITIES, b.priority);
    if (p !== 0) return p;
    const s = rankOf(OPEN_STATUS_ORDER, a.status) - rankOf(OPEN_STATUS_ORDER, b.status);
    if (s !== 0) return s;
  } else if (a.closed !== b.closed) {
    return a.closed < b.closed ? 1 : -1;
  }
  return b.num - a.num;
}

function cell(s: string): string {
  return s.replace(/\|/g, '\\|');
}

export function renderRow(e: IndexEntry): string {
  const spec = e.spec.length ? e.spec.join(', ') : '—';
  const blocked = e.blockedBy.length ? e.blockedBy.map((b) => `\`${b}\``).join(', ') : '—';
  return `| [\`${e.id}\`](tasks/${e.id}.md) | ${cell(e.title)} | ${e.status} | ${e.priority || '—'} | ${cell(spec)} | ${blocked} |`;
}

export function renderTable(tasks: TaskFile[]): string[] {
  const entries = tasks.map(toEntry).sort(compareEntries);
  return [...INDEX_HEADER, ...entries.map(renderRow)];
}

/** Replaces the lines strictly between the markers. Throws when the markers are missing or out of order. */
export function replaceBetweenMarkers(text: string, table: string[]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const b = lines.findIndex((l) => l.trim() === BEGIN_MARKER);
  const e = lines.findIndex((l) => l.trim() === END_MARKER);
  if (b < 0 || e < 0) throw new Error(`${TASKS_INDEX} has no "${BEGIN_MARKER}" and "${END_MARKER}" lines`);
  if (e < b) throw new Error(`${TASKS_INDEX}: the end marker is before the begin marker`);
  if (lines.filter((l) => l.trim() === BEGIN_MARKER).length > 1 || lines.filter((l) => l.trim() === END_MARKER).length > 1) {
    throw new Error(`${TASKS_INDEX}: a marker appears more than once`);
  }
  return [...lines.slice(0, b + 1), ...table, ...lines.slice(e)].join(eol);
}

export interface GenerateResult {
  changed: boolean;
  before: string;
  after: string;
}

export function generate(root: string, opts: { check: boolean }): GenerateResult {
  const path = join(root, TASKS_INDEX);
  const before = readFileSync(path, 'utf8');
  const after = replaceBetweenMarkers(before, renderTable(loadTasks(root)));
  const changed = after !== before;
  if (changed && !opts.check) writeFileSync(path, after, 'utf8');
  return { changed, before, after };
}

/** Lines that differ between two versions of the table region, for the --check report. */
export function tableDiff(before: string, after: string): string[] {
  const region = (t: string) => {
    const lines = t.split(/\r?\n/);
    const b = lines.findIndex((l) => l.trim() === BEGIN_MARKER);
    const e = lines.findIndex((l) => l.trim() === END_MARKER);
    return b >= 0 && e > b ? lines.slice(b + 1, e) : lines;
  };
  const a = region(before);
  const c = region(after);
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, c.length); i++) {
    if (a[i] !== c[i]) {
      if (a[i] !== undefined) out.push(`- ${a[i]}`);
      if (c[i] !== undefined) out.push(`+ ${c[i]}`);
    }
  }
  return out;
}
