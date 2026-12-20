// C2: `generate` writes the index table between the markers, in the documented order.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { compareEntries, generate, renderRow, replaceBetweenMarkers, type IndexEntry } from '../src/generate.ts';
import { main } from '../src/cli.ts';
import { copyBase, edit, read, write } from './helpers.ts';

const EXPECTED_BASE = [
  '# Tasks',
  '',
  '> Fixture index. The table between the markers is generated.',
  '',
  '<!-- tasklint:index:begin -->',
  '| ID | Title | Status | Priority | Spec | Blocked by |',
  '|---|---|---|---|---|---|',
  '| [`T-002`](tasks/T-002.md) | Build the fixture feature | todo | must | UC01 | `Q-01`, `T-001` |',
  '| [`T-003`](tasks/T-003.md) | Wait for the fixture feature | blocked | must | — | `T-002` |',
  '| [`T-004`](tasks/T-004.md) | Hand the fixture to a person | review | later | § 12.8 | — |',
  '| [`T-001`](tasks/T-001.md) | Close a finished fixture task | done | must | § 15, UC20 | — |',
  '| [`T-005`](tasks/T-005.md) | Drop the fixture idea | dropped | — | — | — |',
  '<!-- tasklint:index:end -->',
  '',
  'Text after the table stays as it is.',
  '',
].join('\n');

test('generate writes the table between the markers and leaves the rest of the file', () => {
  const root = copyBase();
  const r = generate(root, { check: false });
  assert.equal(r.changed, true);
  assert.equal(read(root, 'docs/TASKS.md'), EXPECTED_BASE);
});

test('a second run changes nothing, and --check then passes', () => {
  const root = copyBase();
  generate(root, { check: false });
  assert.equal(generate(root, { check: false }).changed, false);
  assert.equal(main(['generate', '--check', '--root', root], () => {}), 0);
});

test('generate also writes the viewer data, with the new index in it (D-069)', () => {
  const root = copyBase();
  const out: string[] = [];
  assert.equal(main(['generate', '--root', root], (s) => out.push(s)), 0);
  assert.ok(existsSync(join(root, 'docs/viewer-data.js')));
  const data = read(root, 'docs/viewer-data.js');
  assert.ok(data.includes('T-004'), 'the data holds the regenerated TASKS.md');
  assert.ok(out.some((l) => l.includes('viewer-data.js written')));
});

test('generate --check writes no viewer data', () => {
  const root = copyBase();
  generate(root, { check: false });
  main(['generate', '--check', '--root', root], () => {});
  assert.equal(existsSync(join(root, 'docs/viewer-data.js')), false);
});

test('--check reports a stale table, exits 1 and does not write', () => {
  const root = copyBase();
  generate(root, { check: false });
  edit(root, 'docs/tasks/T-004.md', 'status: review', 'status: in-progress');
  const before = read(root, 'docs/TASKS.md');
  const out: string[] = [];
  assert.equal(main(['generate', '--check', '--root', root], (s) => out.push(s)), 1);
  assert.equal(read(root, 'docs/TASKS.md'), before);
  assert.ok(out.some((l) => l.startsWith('+ | [`T-004`]') && l.includes('| in-progress |')));
});

test('CRLF line endings of TASKS.md are kept', () => {
  const root = copyBase();
  write(root, 'docs/TASKS.md', read(root, 'docs/TASKS.md').replace(/\n/g, '\r\n'));
  generate(root, { check: false });
  assert.equal(read(root, 'docs/TASKS.md'), EXPECTED_BASE.replace(/\n/g, '\r\n'));
});

test('missing or misplaced markers are an error, exit 2', () => {
  assert.throws(() => replaceBetweenMarkers('# Tasks\n\n| a |\n', []), /has no/);
  assert.throws(() => replaceBetweenMarkers('<!-- tasklint:index:end -->\n<!-- tasklint:index:begin -->\n', []), /before/);
  const root = copyBase();
  edit(root, 'docs/TASKS.md', '<!-- tasklint:index:end -->\n', '');
  assert.equal(main(['generate', '--root', root], () => {}, () => {}), 2);
});

test('a | in a title is escaped', () => {
  const e: IndexEntry = { id: 'T-007', num: 7, title: 'A | B', status: 'todo', priority: 'must', spec: [], blockedBy: [], closed: '' };
  assert.equal(renderRow(e), '| [`T-007`](tasks/T-007.md) | A \\| B | todo | must | — | — |');
});

function entry(id: string, status: string, priority: string, closed = ''): IndexEntry {
  return { id, num: Number(id.slice(2)), title: id, status, priority, spec: [], blockedBy: [], closed };
}

test('the ordering rule reproduces the order of the hand-written TASKS.md', () => {
  // Status and priority of T-001 … T-005 as they were when the hand-written table was replaced.
  const real = [
    entry('T-001', 'done', 'must', '2026-11-12'),
    entry('T-002', 'todo', 'must'),
    entry('T-003', 'todo', 'must'),
    entry('T-004', 'blocked', 'must'),
    entry('T-005', 'todo', 'later'),
  ];
  assert.deepEqual(real.sort(compareEntries).map((e) => e.id), ['T-003', 'T-002', 'T-004', 'T-005', 'T-001']);
});

test('ordering: open before closed; priority; status; newest ID first; closed by date', () => {
  const list = [
    entry('T-010', 'done', 'must', '2026-11-01'),
    entry('T-011', 'dropped', 'later', '2026-11-05'),
    entry('T-001', 'blocked', 'must'),
    entry('T-002', 'review', 'must'),
    entry('T-003', 'todo', 'must'),
    entry('T-004', 'in-progress', 'must'),
    entry('T-005', 'todo', 'must'),
    entry('T-006', 'todo', 'should'),
    entry('T-007', 'in-progress', 'later'),
  ];
  assert.deepEqual(list.sort(compareEntries).map((e) => e.id), [
    'T-004', 'T-005', 'T-003', 'T-002', 'T-001', 'T-006', 'T-007', 'T-011', 'T-010',
  ]);
});
