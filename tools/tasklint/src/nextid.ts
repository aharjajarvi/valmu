// The `next-id` command: the next free T-###, Q-## and D-### (AGENTS.md § 4: never reused).
//
// Where each ID is defined:
//   T-###  a file docs/tasks/T-###.md, or a row in docs/TASKS.md
//   Q-##   a `### Q-##` entry or an Answered-table row in docs/OPEN_QUESTIONS.md or docs/archive/OPEN_QUESTIONS*.md
//   D-###  a `### D-###` entry or an index-table row in docs/DECISIONS.md or docs/archive/DECISIONS*.md
// Mentions in prose are not definitions (FORMATS.md uses T-027 and Q-14 as examples).

import { loadDecisionIds, loadQuestionIds, loadTaskIds } from './repo.ts';

function next(ids: Set<string>, prefix: string, width: number): string {
  let max = 0;
  for (const id of ids) {
    const n = Number(id.slice(prefix.length + 1));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}-${String(max + 1).padStart(width, '0')}`;
}

export function nextIds(root: string): { task: string; question: string; decision: string } {
  return {
    task: next(loadTaskIds(root), 'T', 3),
    question: next(loadQuestionIds(root), 'Q', 2),
    decision: next(loadDecisionIds(root), 'D', 3),
  };
}
