// Reads the repository files the tool needs. `root` is the repository root.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTask, splitLines, splitRow, type TaskFile } from './parse.ts';

export const TASKS_DIR = 'docs/tasks';
export const TASKS_INDEX = 'docs/TASKS.md';
export const QUESTIONS = 'docs/OPEN_QUESTIONS.md';
export const DECISIONS = 'docs/DECISIONS.md';
export const ARCHIVE_DIR = 'docs/archive';

/** tools/tasklint/src -> repository root */
export function defaultRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
}

export const TASK_FILE_RE = /^T-\d{3}\.md$/;

export function loadTasks(root: string): TaskFile[] {
  const dir = join(root, TASKS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => TASK_FILE_RE.test(f))
    .sort()
    .map((f) => parseTask(`${TASKS_DIR}/${f}`, readFileSync(join(dir, f), 'utf8')));
}

/** Every `.md` file in docs/tasks, including names that do not match T-###.md. */
export function taskDirEntries(root: string): string[] {
  const dir = join(root, TASKS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort();
}

function readIfExists(root: string, rel: string): string | undefined {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, 'utf8') : undefined;
}

function archiveFiles(root: string, prefix: string): string[] {
  const dir = join(root, ARCHIVE_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.md'))
    .map((f) => `${ARCHIVE_DIR}/${f}`);
}

export interface Questions {
  open: Set<string>; // `### Q-## — …` entries in the Open section
  answered: Set<string>; // first column of the Answered table
}

/** OPEN_QUESTIONS.md (FORMATS.md § 2): `## Open` with `### Q-##` entries, `## Answered` with a table. */
export function loadQuestions(root: string): Questions {
  const q: Questions = { open: new Set(), answered: new Set() };
  const text = readIfExists(root, QUESTIONS);
  if (text === undefined) return q;
  let sectionName = '';
  for (const { text: t } of splitLines(text).lines) {
    const h2 = /^## (.*)$/.exec(t);
    if (h2) {
      sectionName = h2[1].trim();
      continue;
    }
    if (sectionName === 'Open') {
      const m = /^### (Q-\d+)\b/.exec(t);
      if (m) q.open.add(m[1]);
    } else if (sectionName === 'Answered' && t.trim().startsWith('|')) {
      const id = splitRow(t)[0].replace(/`/g, '');
      if (/^Q-\d+$/.test(id)) q.answered.add(id);
    }
  }
  return q;
}

/** Every D-### defined in DECISIONS.md and its archives: index table rows and `### D-###` headings. */
export function loadDecisionIds(root: string): Set<string> {
  const ids = new Set<string>();
  const files = [DECISIONS, ...archiveFiles(root, 'DECISIONS')];
  for (const rel of files) {
    const text = readIfExists(root, rel);
    if (text === undefined) continue;
    for (const { text: t } of splitLines(text).lines) {
      let m = /^### (D-\d+)\b/.exec(t);
      if (m) ids.add(m[1]);
      if (t.trim().startsWith('|')) {
        const id = splitRow(t)[0].replace(/`/g, '');
        m = /^(D-\d+)$/.exec(id);
        if (m) ids.add(m[1]);
      }
    }
  }
  return ids;
}

/** Every Q-## defined in OPEN_QUESTIONS.md and its archives. */
export function loadQuestionIds(root: string): Set<string> {
  const q = loadQuestions(root);
  const ids = new Set<string>([...q.open, ...q.answered]);
  for (const rel of archiveFiles(root, 'OPEN_QUESTIONS')) {
    const text = readIfExists(root, rel);
    if (text === undefined) continue;
    for (const { text: t } of splitLines(text).lines) {
      const m = /^### (Q-\d+)\b/.exec(t);
      if (m) ids.add(m[1]);
      if (t.trim().startsWith('|')) {
        const id = splitRow(t)[0].replace(/`/g, '');
        if (/^Q-\d+$/.test(id)) ids.add(id);
      }
    }
  }
  return ids;
}

/** Every T-### that has a task file or a row in TASKS.md. */
export function loadTaskIds(root: string): Set<string> {
  const ids = new Set<string>();
  for (const f of taskDirEntries(root)) {
    const m = /^(T-\d+)\.md$/.exec(f);
    if (m) ids.add(m[1]);
  }
  const index = readIfExists(root, TASKS_INDEX);
  if (index !== undefined) {
    for (const { text: t } of splitLines(index).lines) {
      if (!t.trim().startsWith('|')) continue;
      const m = /\b(T-\d+)\b/.exec(splitRow(t)[0]);
      if (m) ids.add(m[1]);
    }
  }
  return ids;
}
