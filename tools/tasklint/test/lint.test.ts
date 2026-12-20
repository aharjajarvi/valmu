// C1: the lint passes on the valid base fixture and fails on a fixture for each rule.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lintRepo, formatViolation } from '../src/lint.ts';
import { RULES } from '../src/rules.ts';
import { main } from '../src/cli.ts';
import { copyBase, edit, read, write } from './helpers.ts';

const T1 = 'docs/tasks/T-001.md';
const T2 = 'docs/tasks/T-002.md';
const T3 = 'docs/tasks/T-003.md';
const T4 = 'docs/tasks/T-004.md';
const T5 = 'docs/tasks/T-005.md';

interface Case {
  rule: string;
  name: string;
  apply: (root: string) => void;
}

/** One or more fixtures per rule. Each breaks exactly one rule of a valid fixture repository. */
const CASES: Case[] = [
  { rule: 'file-name', name: 'a .md file in docs/tasks that is not T-###.md', apply: (r) => write(r, 'docs/tasks/notes.md', '# Notes\n') },
  { rule: 'fm-present', name: 'no frontmatter', apply: (r) => edit(r, T4, /^---\n[\s\S]*?\n---\n/, '') },
  { rule: 'fm-yaml', name: 'unclosed YAML list', apply: (r) => edit(r, T4, 'spec: ["§ 12.8"]', 'spec: ["§ 12.8"') },
  { rule: 'fm-unknown-field', name: 'a "blocks" field', apply: (r) => edit(r, T4, 'priority: later\n', 'priority: later\nblocks: ["T-003"]\n') },
  { rule: 'fm-required', name: 'owner missing', apply: (r) => edit(r, T4, 'owner: aharjajarvi\n', '') },
  {
    rule: 'fm-id',
    name: 'id differs from the file name',
    apply: (r) => {
      edit(r, T4, 'id: T-004', 'id: T-044');
      edit(r, T4, '# `T-004`', '# `T-044`');
    },
  },
  { rule: 'fm-title', name: 'title without double quotes', apply: (r) => edit(r, T4, 'title: "Hand the fixture to a person"', 'title: Hand the fixture to a person') },
  { rule: 'fm-status', name: 'status "wip"', apply: (r) => edit(r, T4, 'status: review', 'status: wip') },
  { rule: 'fm-owner', name: 'owner not in People', apply: (r) => edit(r, T4, 'owner: aharjajarvi', 'owner: someone') },
  { rule: 'fm-date', name: 'updated is not a real date', apply: (r) => edit(r, T4, 'updated: 2026-11-12', 'updated: 2026-13-01') },
  { rule: 'fm-updated', name: 'updated older than the newest Log entry', apply: (r) => edit(r, T4, 'updated: 2026-11-12', 'updated: 2026-11-11') },
  { rule: 'fm-blocked-by', name: 'blocked_by names a task with no file', apply: (r) => edit(r, T4, 'blocked_by: []', 'blocked_by: ["T-099"]') },
  { rule: 'fm-blocked-by', name: 'blocked_by entry is not an ID', apply: (r) => edit(r, T4, 'blocked_by: []', 'blocked_by: ["the database"]') },
  { rule: 'fm-blocked-by', name: 'blocked_by is not a list', apply: (r) => edit(r, T4, 'blocked_by: []', 'blocked_by: T-002') },
  { rule: 'fm-priority', name: 'open task without priority', apply: (r) => edit(r, T4, 'priority: later\n', '') },
  { rule: 'fm-priority', name: 'priority "high"', apply: (r) => edit(r, T4, 'priority: later', 'priority: high') },
  { rule: 'fm-spec', name: 'spec entry without §', apply: (r) => edit(r, T4, 'spec: ["§ 12.8"]', 'spec: ["12.8"]') },
  { rule: 'fm-spec', name: 'spec is a sentence', apply: (r) => edit(r, T4, 'spec: ["§ 12.8"]', 'spec: the agent-run loop') },
  { rule: 'fm-files', name: 'files path does not exist', apply: (r) => edit(r, T1, 'Licence: LICENSE', 'Licence: MISSING.txt') },
  { rule: 'fm-closed', name: 'closed on an open task', apply: (r) => edit(r, T4, 'priority: later\n', 'priority: later\nclosed: 2026-11-12\n') },
  { rule: 'fm-closed', name: 'done without closed', apply: (r) => edit(r, T1, 'closed: 2026-11-12\n', '') },
  { rule: 'heading', name: 'heading without backticks', apply: (r) => edit(r, T4, '# `T-004` — Hand', '# T-004 — Hand') },
  { rule: 'heading', name: 'heading title differs from frontmatter', apply: (r) => edit(r, T4, '— Hand the fixture to a person', '— Hand the fixture over') },
  { rule: 'sections-required', name: 'no Acceptance section', apply: (r) => edit(r, T5, /## Acceptance\n[\s\S]*?(?=## Log)/, '') },
  { rule: 'sections-order', name: 'a section that is not in the template', apply: (r) => edit(r, T4, '## Log', '## Notes\n\nText.\n\n## Log') },
  { rule: 'sections-order', name: 'Acceptance before Open', apply: (r) => edit(r, T4, /(## Open\n[\s\S]*?)(## Acceptance\n[\s\S]*?)(## Log)/, '$2$1$3') },
  { rule: 'subheading-place', name: 'a ### heading in Acceptance', apply: (r) => edit(r, T4, '## Log', '### Detail\n\nText.\n\n## Log') },
  { rule: 'goal', name: 'no Out of scope line', apply: (r) => edit(r, T4, 'Out of scope: the agent work, which is done.\n', '') },
  { rule: 'goal', name: 'two lines of Goal', apply: (r) => edit(r, T4, 'person. It has a lower priority than the other open tasks, and no\n', '') },
  { rule: 'goal', name: 'text after Out of scope', apply: (r) => edit(r, T4, 'which is done.\n', 'which is done.\n\nMore text.\n') },
  { rule: 'table-header', name: 'Open header without Needs', apply: (r) => edit(r, T3, '| ID | Step | For | Who | Needs |\n|---|---|---|---|---|', '| ID | Step | For | Who |\n|---|---|---|---|') },
  { rule: 'row-id', name: 'Open row ID X2', apply: (r) => edit(r, T3, '| O2 |', '| X2 |') },
  { rule: 'row-id', name: 'row ID used twice', apply: (r) => edit(r, T3, '| O2 | Use the feature | C1 | agent | `T-002` |', '| O2 | Use the feature | C1 | agent | `T-002` |\n| O2 | Again | C1 | agent | — |') },
  { rule: 'row-id', name: 'Acceptance row ID A1', apply: (r) => edit(r, T5, '| C1 | Nothing |', '| A1 | Nothing |') },
  { rule: 'row-cells', name: 'a row with six cells', apply: (r) => edit(r, T3, '| agent | `T-002` |', '| agent | `T-002` | extra |') },
  { rule: 'open-who', name: 'Who "robot"', apply: (r) => edit(r, T3, '| C1 | agent |', '| C1 | robot |') },
  { rule: 'open-who', name: 'question row for an agent', apply: (r) => edit(r, T2, '| C1, C2 | human |', '| C1, C2 | agent |') },
  { rule: 'open-question', name: 'question row for an answered question', apply: (r) => edit(r, T2, '| Q-03 |', '| Q-02 |') },
  { rule: 'open-for', name: 'For names a criterion that does not exist', apply: (r) => edit(r, T3, '| Use the feature | C1 |', '| Use the feature | C9 |') },
  { rule: 'open-for', name: 'For names no criterion', apply: (r) => edit(r, T3, '| Use the feature | C1 |', '| Use the feature | later |') },
  { rule: 'open-needs', name: 'task ID in Needs without backticks', apply: (r) => edit(r, T3, '| agent | `T-002` |', '| agent | T-002 |') },
  { rule: 'criterion-state', name: 'State "done"', apply: (r) => edit(r, T3, '| Run it | open |', '| Run it | done |') },
  { rule: 'evidence', name: 'met without Evidence', apply: (r) => edit(r, T1, '| met | L2, `LICENSE` |', '| met | — |') },
  { rule: 'evidence', name: 'Evidence cites a missing Log entry', apply: (r) => edit(r, T1, '| met | L2, `LICENSE` |', '| met | L9 |') },
  { rule: 'evidence-waived', name: 'waived citing an agent result', apply: (r) => edit(r, T1, '| waived | L3 |', '| waived | L2 |') },
  { rule: 'traps-affects', name: 'Affects names a missing criterion', apply: (r) => edit(r, T1, '| C1 | Read the named file |', '| C7 | Read the named file |') },
  { rule: 'log-numbering', name: 'L1 then L3', apply: (r) => edit(r, T3, '### L2', '### L3') },
  { rule: 'log-line', name: 'first line with hyphens', apply: (r) => edit(r, T3, '2026-11-11 · change · agent', '2026-11-11 - change - agent') },
  { rule: 'log-line', name: 'unknown Log type', apply: (r) => edit(r, T4, '2026-11-12 · change · agent', '2026-11-12 · note · agent') },
  { rule: 'log-line', name: 'unknown Log author', apply: (r) => edit(r, T4, '2026-11-12 · change · agent', '2026-11-12 · change · bob') },
  { rule: 'log-correction', name: 'correction without "corrects"', apply: (r) => edit(r, T3, ' · corrects L1', '') },
  { rule: 'log-correction', name: 'correction of a later entry', apply: (r) => edit(r, T3, ' · corrects L1', ' · corrects L2') },
  { rule: 'log-order', name: 'newer entry first', apply: (r) => edit(r, T1, '2026-11-11 · result · agent', '2026-11-09 · result · agent') },
  { rule: 'no-strikethrough', name: '~~ in the Log', apply: (r) => edit(r, T3, 'Task created.', 'Task created. ~~old~~') },
  { rule: 'no-dates-above-log', name: 'a date in Goal', apply: (r) => edit(r, T3, 'unresolved. Its Log', 'unresolved as of 2026-11-12. Its Log') },
  { rule: 'no-dates-above-log', name: 'an Updated line', apply: (r) => edit(r, T3, '## Log', '**Updated:** for the fixture.\n\n## Log') },
  { rule: 'status-unblocked', name: 'todo with an unanswered question in blocked_by', apply: (r) => edit(r, T2, 'blocked_by: ["Q-01", "T-001"]', 'blocked_by: ["Q-03"]') },
  { rule: 'status-unblocked', name: 'in-progress with a todo task in blocked_by', apply: (r) => edit(r, T4, /status: review\nowner: aharjajarvi\nupdated: 2026-11-12\nblocked_by: \[\]/, 'status: in-progress\nowner: aharjajarvi\nupdated: 2026-11-12\nblocked_by: ["T-002"]') },
  { rule: 'status-blocked', name: 'blocked on a done task', apply: (r) => edit(r, T3, 'blocked_by: ["T-002"]', 'blocked_by: ["T-001"]') },
  { rule: 'status-review', name: 'review with an agent row', apply: (r) => edit(r, T4, '| C1 | human |', '| C1 | agent |') },
  { rule: 'status-review', name: 'review with no Open rows', apply: (r) => edit(r, T4, '| O3 | Check it on a machine | C1 | human | — |\n', '') },
  { rule: 'status-done', name: 'done with an open criterion', apply: (r) => edit(r, T1, '| met | L2, `LICENSE` |', '| open | L2, `LICENSE` |') },
  { rule: 'status-done', name: 'done with an Open row', apply: (r) => edit(r, T1, '| ID | Step | For | Who | Needs |\n|---|---|---|---|---|\n', '| ID | Step | For | Who | Needs |\n|---|---|---|---|---|\n| O1 | Left over | C1 | agent | — |\n') },
  { rule: 'status-dropped', name: 'dropped without a decision entry', apply: (r) => edit(r, T5, '2026-11-11 · decision · aharjajarvi', '2026-11-11 · change · aharjajarvi') },
  { rule: 'priority-dependency', name: 'a must task waits on a later task', apply: (r) => edit(r, T2, 'priority: must', 'priority: later') },
  {
    rule: 'length',
    name: '151 lines above the Log',
    apply: (r) => edit(r, T4, '## Log', `## Design\n\n${'Text.\n'.repeat(151)}\n## Log`),
  },
];

test('the base fixture repository passes the lint with no message', () => {
  const root = copyBase();
  const vs = lintRepo(root);
  assert.deepEqual(vs.map(formatViolation), []);
  assert.equal(main(['lint', '--root', root], () => {}), 0);
});

test('every rule has at least one failing fixture', () => {
  const covered = new Set(CASES.map((c) => c.rule));
  const missing = RULES.map((r) => r.id).filter((id) => !covered.has(id));
  assert.deepEqual(missing, []);
});

for (const c of CASES) {
  test(`[${c.rule}] fails on: ${c.name}`, () => {
    const root = copyBase();
    c.apply(root);
    const vs = lintRepo(root);
    const rules = [...new Set(vs.map((v) => v.rule))];
    assert.deepEqual(rules, [c.rule], `expected only [${c.rule}], got:\n${vs.map(formatViolation).join('\n')}`);
    const sev = RULES.find((r) => r.id === c.rule)!.severity;
    assert.equal(main(['lint', '--root', root], () => {}), sev === 'error' ? 1 : 0);
    for (const v of vs) assert.ok(v.file.startsWith('docs/tasks/'), 'message names the file');
  });
}

test('a message names the file, the line and the rule', () => {
  const root = copyBase();
  edit(root, T4, 'status: review', 'status: wip');
  const [v] = lintRepo(root);
  assert.equal(formatViolation(v), 'docs/tasks/T-004.md:4: error [fm-status] status "wip" is not one of todo, in-progress, blocked, review, done, dropped');
});

test('CRLF task files lint the same as LF', () => {
  const root = copyBase();
  for (const f of [T1, T2, T3, T4, T5]) {
    write(root, f, read(root, f).replace(/\n/g, '\r\n'));
  }
  assert.deepEqual(lintRepo(root).map(formatViolation), []);
});

test('usage errors exit 2', () => {
  assert.equal(main([], () => {}, () => {}), 2);
  assert.equal(main(['lint', '--check'], () => {}, () => {}), 2);
  assert.equal(main(['lint', '--root'], () => {}, () => {}), 2);
});
