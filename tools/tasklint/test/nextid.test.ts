// C3: `next-id` prints numbers that are not in use.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextIds } from '../src/nextid.ts';
import { main } from '../src/cli.ts';
import { copyBase, edit, write } from './helpers.ts';

test('next free IDs of the base fixture; prose mentions such as D-099 are ignored', () => {
  const root = copyBase();
  assert.deepEqual(nextIds(root), { task: 'T-006', question: 'Q-04', decision: 'D-003' });
  const out: string[] = [];
  assert.equal(main(['next-id', '--root', root], (s) => out.push(s)), 0);
  assert.deepEqual(out, ['T-006', 'Q-04', 'D-003']);
});

test('a TASKS.md row without a task file still uses its number', () => {
  const root = copyBase();
  edit(root, 'docs/TASKS.md', '<!-- tasklint:index:end -->', '| [`T-009`](tasks/T-009.md) | Gone | dropped | — | — | — |\n<!-- tasklint:index:end -->');
  assert.equal(nextIds(root).task, 'T-010');
});

test('archived decisions and questions count', () => {
  const root = copyBase();
  write(root, 'docs/archive/DECISIONS-001-007.md', '### D-007 — Archived\n');
  write(root, 'docs/archive/OPEN_QUESTIONS-01-12.md', '| ID | Question |\n|---|---|\n| Q-12 | Archived |\n');
  assert.deepEqual(nextIds(root), { task: 'T-006', question: 'Q-13', decision: 'D-008' });
});

test('an open question counts, and gaps are not reused', () => {
  const root = copyBase();
  edit(root, 'docs/OPEN_QUESTIONS.md', '### Q-03', '### Q-20');
  edit(root, 'docs/tasks/T-002.md', '| Q-03 |', '| Q-20 |');
  assert.equal(nextIds(root).question, 'Q-21');
});

test('empty question and decision registers start at 1', () => {
  const root = copyBase();
  write(root, 'docs/DECISIONS.md', '# Decisions\n');
  write(root, 'docs/OPEN_QUESTIONS.md', '# Open questions\n');
  write(root, 'docs/TASKS.md', '# Tasks\n');
  for (const f of ['T-001', 'T-002', 'T-003', 'T-004', 'T-005']) write(root, `docs/tasks/${f}.md`, '');
  // Task files exist, so T numbers stay used.
  assert.deepEqual(nextIds(root), { task: 'T-006', question: 'Q-01', decision: 'D-001' });
});
