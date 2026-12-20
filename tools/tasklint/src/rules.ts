// Value sets of AGENTS.md § 5 and the rule catalogue of the lint.
// The value sets are copied here; when AGENTS.md § 5 changes, change them too.

export const STATUSES = ['todo', 'in-progress', 'blocked', 'review', 'done', 'dropped'] as const;
export const CLOSED_STATUSES = ['done', 'dropped'];
export const PRIORITIES = ['must', 'should', 'later'] as const;
export const CRITERION_STATES = ['open', 'met', 'failed', 'waived'];
export const WHO = ['agent', 'human'];
export const LOG_TYPES = ['probe', 'result', 'change', 'decision', 'blocker', 'correction'];
export const PEOPLE = ['aharjajarvi'];
export const LOG_AUTHORS = ['agent', ...PEOPLE];

export const FRONTMATTER_FIELDS = ['id', 'title', 'status', 'owner', 'updated', 'blocked_by', 'priority', 'spec', 'files', 'closed'];
export const REQUIRED_FIELDS = ['id', 'title', 'status', 'owner', 'updated', 'blocked_by', 'spec'];

/** `## ` sections of a task file, in the order of the FORMATS.md § 1 template. */
export const SECTION_ORDER = ['Goal', 'Open', 'Acceptance', 'Traps', 'Design', 'Log'];
export const REQUIRED_SECTIONS = ['Goal', 'Open', 'Acceptance', 'Log'];

export const OPEN_HEADER = ['ID', 'Step', 'For', 'Who', 'Needs'];
export const ACCEPTANCE_HEADER = ['ID', 'Criterion', 'How to check', 'State', 'Evidence'];
export const TRAPS_HEADER = ['ID', 'False pass', 'Affects', 'Guard'];

/** Lines above `## Log` beyond which a task should be split (AGENTS.md § 7). A warning only. */
export const MAX_LINES_ABOVE_LOG = 150;

export type Severity = 'error' | 'warning';

export interface Rule {
  id: string;
  source: string;
  text: string;
  severity: Severity;
}

export const RULES: Rule[] = [
  { id: 'file-name', source: 'AGENTS.md § 4', text: 'A file in docs/tasks is named T-###.md', severity: 'error' },
  { id: 'fm-present', source: 'FORMATS.md § 1', text: 'The file starts with a YAML frontmatter block between --- lines', severity: 'error' },
  { id: 'fm-yaml', source: 'FORMATS.md § 1', text: 'The frontmatter is valid YAML and a mapping', severity: 'error' },
  { id: 'fm-unknown-field', source: 'FORMATS.md § 1', text: 'Only the template fields; no `blocks`', severity: 'error' },
  { id: 'fm-required', source: 'FORMATS.md § 1', text: 'id, title, status, owner, updated, blocked_by and spec are present', severity: 'error' },
  { id: 'fm-id', source: 'AGENTS.md § 4', text: '`id` is T-### and equals the file name', severity: 'error' },
  { id: 'fm-title', source: 'FORMATS.md § 1', text: '`title` is a non-empty string in double quotes', severity: 'error' },
  { id: 'fm-status', source: 'AGENTS.md § 5', text: '`status` is one of the six values', severity: 'error' },
  { id: 'fm-owner', source: 'AGENTS.md § 5', text: '`owner` is one of the People', severity: 'error' },
  { id: 'fm-date', source: 'FORMATS.md § 1', text: '`updated` and `closed` are real dates YYYY-MM-DD', severity: 'error' },
  { id: 'fm-updated', source: 'FORMATS.md § 1', text: '`updated` is not earlier than the newest Log entry', severity: 'error' },
  { id: 'fm-blocked-by', source: 'FORMATS.md § 1', text: '`blocked_by` is a list of existing T-### or Q-## IDs, not the task itself', severity: 'error' },
  { id: 'fm-priority', source: 'AGENTS.md § 5', text: '`priority` is must, should or later; required on every open task', severity: 'error' },
  { id: 'fm-spec', source: 'FORMATS.md § 1', text: '`spec` is a list of UC## or "§ n.n" values', severity: 'error' },
  { id: 'fm-files', source: 'FORMATS.md § 1', text: '`files` is a non-empty mapping label: path, and every path exists', severity: 'error' },
  { id: 'fm-closed', source: 'AGENTS.md § 5', text: '`closed` is set exactly when status is done or dropped', severity: 'error' },
  { id: 'heading', source: 'FORMATS.md § 1', text: 'The first line after the frontmatter is # `<id>` — <title>', severity: 'error' },
  { id: 'sections-required', source: 'FORMATS.md § 1', text: 'Goal, Open, Acceptance and Log sections exist', severity: 'error' },
  { id: 'sections-order', source: 'FORMATS.md § 1', text: 'Sections are the template ones, once each, in template order', severity: 'error' },
  { id: 'subheading-place', source: 'FORMATS.md § 1', text: '### subsections above the Log only inside Design', severity: 'error' },
  { id: 'goal', source: 'FORMATS.md § 1', text: 'Goal is 3–6 lines, then one line that starts "Out of scope:"', severity: 'error' },
  { id: 'table-header', source: 'FORMATS.md § 1', text: 'Open, Acceptance and Traps have their table with the template header', severity: 'error' },
  { id: 'row-id', source: 'FORMATS.md § 1', text: 'Row IDs: Open O# or Q-##, Acceptance C#, Traps T#; unique in the file', severity: 'error' },
  { id: 'row-cells', source: 'FORMATS.md § 1', text: 'A table row has as many cells as its header', severity: 'error' },
  { id: 'open-who', source: 'AGENTS.md § 5', text: 'Open `Who` is agent or human; a Q-## row is human', severity: 'error' },
  { id: 'open-question', source: 'FORMATS.md § 1', text: 'A Q-## Open row names a question in the Open section of OPEN_QUESTIONS.md', severity: 'error' },
  { id: 'open-for', source: 'FORMATS.md § 1', text: 'Open `For` names at least one criterion, and each exists', severity: 'error' },
  { id: 'open-needs', source: 'FORMATS.md § 1', text: 'Open `Needs` is not empty, and task IDs in it are in backticks', severity: 'error' },
  { id: 'criterion-state', source: 'AGENTS.md § 5', text: 'Criterion `State` is open, met, failed or waived', severity: 'error' },
  { id: 'evidence', source: 'AGENTS.md § 5', text: 'A met criterion has Evidence; every L# cited exists', severity: 'error' },
  { id: 'evidence-waived', source: 'AGENTS.md § 5', text: 'A waived criterion cites a `decision` Log entry by a person', severity: 'error' },
  { id: 'traps-affects', source: 'FORMATS.md § 1', text: 'Traps `Affects` names at least one criterion, and each exists', severity: 'error' },
  { id: 'log-numbering', source: 'FORMATS.md § 1', text: 'Log entries are ### L1, L2, … in order, without gaps or repeats', severity: 'error' },
  { id: 'log-line', source: 'FORMATS.md § 1', text: 'Each Log entry starts with "<date> · <type> · <author>"', severity: 'error' },
  { id: 'log-correction', source: 'FORMATS.md § 1', text: 'A correction adds "· corrects L#" naming an earlier entry; no other type does', severity: 'error' },
  { id: 'log-order', source: 'FORMATS.md § 1', text: 'Log entries are oldest first', severity: 'error' },
  { id: 'no-strikethrough', source: 'FORMATS.md § 1', text: 'No ~~ anywhere', severity: 'error' },
  { id: 'no-dates-above-log', source: 'FORMATS.md § 1', text: 'No dates and no "Updated …" lines above the Log', severity: 'error' },
  { id: 'status-unblocked', source: 'AGENTS.md § 5', text: 'todo and in-progress: every blocked_by entry is resolved', severity: 'error' },
  { id: 'status-blocked', source: 'AGENTS.md § 5', text: 'blocked: at least one blocked_by entry is unresolved', severity: 'error' },
  { id: 'status-review', source: 'AGENTS.md § 5', text: 'review: Open has rows and each is Who: human', severity: 'error' },
  { id: 'status-done', source: 'AGENTS.md § 5', text: 'done: Open is empty and every criterion is met or waived', severity: 'error' },
  { id: 'status-dropped', source: 'AGENTS.md § 5', text: 'dropped: a `decision` Log entry exists', severity: 'error' },
  { id: 'priority-dependency', source: 'AGENTS.md § 5', text: 'An open task that an open task waits on has at least that priority', severity: 'error' },
  { id: 'length', source: 'AGENTS.md § 7', text: 'At most about 150 lines above the Log (warning)', severity: 'warning' },
];

export function rule(id: string): Rule {
  const r = RULES.find((x) => x.id === id);
  if (!r) throw new Error(`unknown rule ${id}`);
  return r;
}
