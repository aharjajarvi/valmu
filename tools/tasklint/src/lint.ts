// The `lint` command: checks every docs/tasks/T-###.md against FORMATS.md § 1 and AGENTS.md § 5.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { firstTable, logEntries, section, type LogEntry, type Table, type TaskFile } from './parse.ts';
import { loadQuestions, loadTasks, taskDirEntries, TASK_FILE_RE, TASKS_DIR, type Questions } from './repo.ts';
import {
  ACCEPTANCE_HEADER,
  CLOSED_STATUSES,
  CRITERION_STATES,
  FRONTMATTER_FIELDS,
  LOG_AUTHORS,
  LOG_TYPES,
  MAX_LINES_ABOVE_LOG,
  OPEN_HEADER,
  PEOPLE,
  PRIORITIES,
  REQUIRED_FIELDS,
  REQUIRED_SECTIONS,
  rule,
  SECTION_ORDER,
  STATUSES,
  TRAPS_HEADER,
  WHO,
  type Severity,
} from './rules.ts';

export interface Violation {
  file: string;
  line?: number;
  rule: string;
  severity: Severity;
  message: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_ANYWHERE_RE = /\b\d{4}-\d{2}-\d{2}\b/;
const SPEC_RE = /^(UC\d+|§ \d+(\.\d+)*)$/;
const EMPTY_CELL = '—';

function isRealDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** YAML may give a date as a string or, in other schemas, a Date. Normalise to YYYY-MM-DD text. */
function dateText(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return undefined;
}

function ids(cell: string, re: RegExp): string[] {
  return [...cell.matchAll(re)].map((m) => m[0]);
}

export function priorityRank(p: unknown): number {
  const i = (PRIORITIES as readonly string[]).indexOf(String(p));
  return i < 0 ? -1 : PRIORITIES.length - i; // must 3, should 2, later 1
}

export interface Resolver {
  tasks: Map<string, TaskFile>;
  questions: Questions;
}

export function isResolved(id: string, r: Resolver): boolean {
  if (/^T-\d+$/.test(id)) return r.tasks.get(id)?.fm?.status === 'done';
  if (/^Q-\d+$/.test(id)) return r.questions.answered.has(id);
  return false;
}

export function lintRepo(root: string): Violation[] {
  const out: Violation[] = [];
  for (const f of taskDirEntries(root)) {
    if (!TASK_FILE_RE.test(f)) {
      out.push({ file: `${TASKS_DIR}/${f}`, rule: 'file-name', severity: 'error', message: `file name "${f}" is not T-###.md` });
    }
  }
  const tasks = loadTasks(root);
  const r: Resolver = {
    tasks: new Map(tasks.filter((t) => typeof t.fm?.id === 'string').map((t) => [t.fm!.id as string, t])),
    questions: loadQuestions(root),
  };
  for (const t of tasks) out.push(...lintTask(t, root, r));
  out.push(...lintPriorityDependencies(tasks, r));
  return out;
}

export function lintTask(t: TaskFile, root: string, r: Resolver): Violation[] {
  const out: Violation[] = [];
  const add = (ruleId: string, line: number | undefined, message: string) =>
    out.push({ file: t.path, line, rule: ruleId, severity: rule(ruleId).severity, message });
  const fmLine = (key: string) => t.fmLines.get(key) ?? 1;

  // ---- Frontmatter
  if (!t.frontmatterRaw) {
    add('fm-present', 1, 'no frontmatter: the file must start with a "---" line and close the block with "---"');
  } else if (t.fmError) {
    add('fm-yaml', t.fmError.line, `frontmatter is not valid YAML: ${t.fmError.message}`);
  }
  const fm = t.fm ?? {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(fm, k);
  if (t.fm) {
    for (const k of Object.keys(fm)) {
      if (!FRONTMATTER_FIELDS.includes(k)) {
        add('fm-unknown-field', fmLine(k), k === 'blocks' ? 'field "blocks" is not used: put the dependency in the waiting task' : `unknown field "${k}"`);
      }
    }
    for (const k of REQUIRED_FIELDS) if (!has(k)) add('fm-required', t.frontmatterEnd || 1, `field "${k}" is missing`);
  }
  const status = fm.status;
  const isClosed = CLOSED_STATUSES.includes(String(status));
  if (t.fm) {
    const expectedId = t.fileName.replace(/\.md$/, '');
    if (has('id') && (typeof fm.id !== 'string' || !/^T-\d{3}$/.test(fm.id) || fm.id !== expectedId)) {
      add('fm-id', fmLine('id'), `id "${String(fm.id)}" must be T-### and equal the file name (${expectedId})`);
    }
    if (has('title')) {
      const raw = t.frontmatterRaw?.find((l) => l.no === fmLine('title'))?.text ?? '';
      if (typeof fm.title !== 'string' || fm.title.trim() === '') add('fm-title', fmLine('title'), 'title is empty or not a string');
      else if (!/^title:\s*".*"\s*(#.*)?$/.test(raw)) add('fm-title', fmLine('title'), 'title is not in double quotes');
    }
    if (has('status') && !(STATUSES as readonly string[]).includes(String(status))) {
      add('fm-status', fmLine('status'), `status "${String(status)}" is not one of ${STATUSES.join(', ')}`);
    }
    if (has('owner') && !PEOPLE.includes(String(fm.owner))) {
      add('fm-owner', fmLine('owner'), `owner "${String(fm.owner)}" is not one of ${PEOPLE.join(', ')}`);
    }
    for (const k of ['updated', 'closed']) {
      if (!has(k)) continue;
      const d = dateText(fm[k]);
      if (d === undefined || !isRealDate(d)) add('fm-date', fmLine(k), `${k} "${String(fm[k])}" is not a date YYYY-MM-DD`);
    }
    if (has('blocked_by')) {
      const v = fm.blocked_by;
      if (!Array.isArray(v)) add('fm-blocked-by', fmLine('blocked_by'), 'blocked_by is not a list; write [] when empty');
      else {
        for (const e of v) {
          const s = String(e);
          if (!/^(T-\d{3}|Q-\d{2,})$/.test(s)) add('fm-blocked-by', fmLine('blocked_by'), `blocked_by entry "${s}" is not a T-### or Q-## ID`);
          else if (s === fm.id) add('fm-blocked-by', fmLine('blocked_by'), `the task is blocked by itself`);
          else if (s.startsWith('T-') && !r.tasks.has(s)) add('fm-blocked-by', fmLine('blocked_by'), `blocked_by entry ${s} has no task file`);
          else if (s.startsWith('Q-') && !r.questions.open.has(s) && !r.questions.answered.has(s)) {
            add('fm-blocked-by', fmLine('blocked_by'), `blocked_by entry ${s} is not in OPEN_QUESTIONS.md`);
          }
        }
      }
    }
    if (has('priority')) {
      if (!(PRIORITIES as readonly string[]).includes(String(fm.priority))) {
        add('fm-priority', fmLine('priority'), `priority "${String(fm.priority)}" is not one of ${PRIORITIES.join(', ')}`);
      }
    } else if (!isClosed) {
      add('fm-priority', t.frontmatterEnd || 1, 'priority is required on an open task');
    }
    if (has('spec')) {
      const v = fm.spec;
      if (!Array.isArray(v)) add('fm-spec', fmLine('spec'), 'spec is not a list; a tooling task writes []');
      else for (const e of v) if (typeof e !== 'string' || !SPEC_RE.test(e)) add('fm-spec', fmLine('spec'), `spec entry "${String(e)}" is not UC## or "§ n.n"`);
    }
    if (has('files')) {
      const v = fm.files;
      if (v === null || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length === 0) {
        add('fm-files', fmLine('files'), 'files must be a mapping "label: path"; leave it out while there are none');
      } else {
        for (const [label, p] of Object.entries(v as Record<string, unknown>)) {
          if (typeof p !== 'string' || p.trim() === '') add('fm-files', fmLine('files'), `files entry "${label}" has no path`);
          else if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\')) add('fm-files', fmLine('files'), `files path "${p}" is not repo-relative with forward slashes`);
          else if (!existsSync(join(root, p))) add('fm-files', fmLine('files'), `files path "${p}" does not exist`);
        }
      }
    }
    if (isClosed && !has('closed')) add('fm-closed', fmLine('status'), `status ${String(status)} requires "closed"`);
    if (!isClosed && has('closed')) add('fm-closed', fmLine('closed'), `"closed" is set but status is ${String(status)}`);
  }

  // ---- Heading
  const bodyStart = t.frontmatterEnd; // index of first body line = frontmatterEnd (0-based) since numbers are 1-based
  const firstBody = t.lines.slice(bodyStart).find((l) => l.text.trim() !== '');
  if (t.fm && typeof fm.id === 'string' && typeof fm.title === 'string') {
    const expected = `# \`${fm.id}\` — ${fm.title}`;
    if (!firstBody || firstBody.text !== expected) {
      add('heading', firstBody?.no, `first heading must be exactly: ${expected}`);
    }
  } else if (!firstBody || !firstBody.text.startsWith('# ')) {
    add('heading', firstBody?.no, 'the first line after the frontmatter is not a # heading');
  }

  // ---- Sections
  const names = t.sections.map((s) => s.name);
  for (const req of REQUIRED_SECTIONS) if (!names.includes(req)) add('sections-required', undefined, `section "## ${req}" is missing`);
  let lastIdx = -1;
  const seen = new Set<string>();
  for (const s of t.sections) {
    const idx = SECTION_ORDER.indexOf(s.name);
    if (idx < 0) add('sections-order', s.line, `"## ${s.name}" is not a task-file section (${SECTION_ORDER.join(', ')})`);
    else if (seen.has(s.name)) add('sections-order', s.line, `"## ${s.name}" appears twice`);
    else if (idx < lastIdx) add('sections-order', s.line, `"## ${s.name}" is out of order (${SECTION_ORDER.join(', ')})`);
    if (idx >= 0) {
      seen.add(s.name);
      lastIdx = Math.max(lastIdx, idx);
    }
  }
  for (const h of t.subheadings) {
    if (h.line < t.logStart && h.section !== 'Design') {
      add('subheading-place', h.line, `"${'#'.repeat(h.level)} ${h.text}" is outside Design; subsections above the Log are allowed only there`);
    }
  }

  // ---- Goal
  const goal = section(t, 'Goal');
  if (goal) {
    // "3–6 lines, then one line that starts `Out of scope:`". Coded reading (reported as a proposed
    // question): the Out of scope line starts the last paragraph of Goal and may wrap onto further
    // source lines; the 3–6 lines are the non-blank source lines before it.
    const text = goal.body.filter((l) => l.text.trim() !== '');
    const oos = text.filter((l) => l.text.startsWith('Out of scope:'));
    if (oos.length !== 1) {
      add('goal', goal.line, `Goal needs exactly one line that starts "Out of scope:" (found ${oos.length})`);
    } else {
      const start = goal.body.indexOf(oos[0]);
      const after = goal.body.slice(start + 1);
      const blank = after.findIndex((l) => l.text.trim() === '');
      if (blank >= 0 && after.slice(blank).some((l) => l.text.trim() !== '')) {
        add('goal', oos[0].no, 'the "Out of scope:" paragraph must be the last paragraph of Goal');
      }
      const prose = text.filter((l) => l.no < oos[0].no);
      if (prose.length < 3 || prose.length > 6) add('goal', goal.line, `Goal has ${prose.length} lines before "Out of scope:"; 3–6 required`);
    }
  }

  // ---- Tables
  const log = logEntries(t);
  const logById = new Map<string, LogEntry>(log.map((e) => [e.id, e]));
  const rowIds = new Set<string>();
  const tableOf = (name: string, header: string[]): Table | undefined => {
    const s = section(t, name);
    if (!s) return undefined;
    const tb = firstTable(s);
    if (!tb) {
      add('table-header', s.line, `"## ${name}" has no table; write the header row even when it is empty`);
      return undefined;
    }
    if (tb.header.join('|') !== header.join('|')) {
      add('table-header', tb.headerLine, `table header must be | ${header.join(' | ')} |`);
      return undefined;
    }
    for (const row of tb.rows) {
      if (row.cells.length !== header.length) add('row-cells', row.line, `row has ${row.cells.length} cells; the header has ${header.length}`);
      const id = row.cells[0] ?? '';
      if (rowIds.has(id)) add('row-id', row.line, `row ID ${id} is used twice in the file`);
      rowIds.add(id);
    }
    return tb;
  };
  const open = tableOf('Open', OPEN_HEADER);
  const acc = tableOf('Acceptance', ACCEPTANCE_HEADER);
  const traps = tableOf('Traps', TRAPS_HEADER);
  const criteria = new Set((acc?.rows ?? []).map((r) => r.cells[0]));

  for (const row of open?.rows ?? []) {
    const [id = '', , forCell = '', who = '', needs = ''] = row.cells;
    const isQ = /^Q-\d{2,}$/.test(id);
    if (!/^O\d+$/.test(id) && !isQ) add('row-id', row.line, `Open row ID "${id}" is not O# or Q-##`);
    if (!WHO.includes(who)) add('open-who', row.line, `Who "${who}" is not agent or human`);
    else if (isQ && who !== 'human') add('open-who', row.line, `question row ${id} must be Who: human`);
    if (isQ && !r.questions.open.has(id)) {
      add('open-question', row.line, r.questions.answered.has(id) ? `${id} is answered; remove the row and log it` : `${id} is not in the Open section of OPEN_QUESTIONS.md`);
    }
    const fors = ids(forCell, /\bC\d+\b/g);
    if (fors.length === 0) add('open-for', row.line, `For "${forCell}" names no criterion`);
    for (const c of fors) if (acc && !criteria.has(c)) add('open-for', row.line, `For names ${c}, which is not in Acceptance`);
    if (needs === '') add('open-needs', row.line, `Needs is empty; write ${EMPTY_CELL} when the step waits for nothing`);
    const bare = needs.replace(/`[^`]*`/g, '');
    for (const m of bare.matchAll(/\bT-\d{3}\b/g)) add('open-needs', row.line, `task ID ${m[0]} in Needs must be in backticks`);
  }

  for (const row of acc?.rows ?? []) {
    const [id = '', , , state = '', evidence = ''] = row.cells;
    if (!/^C\d+$/.test(id)) add('row-id', row.line, `Acceptance row ID "${id}" is not C#`);
    if (!CRITERION_STATES.includes(state)) add('criterion-state', row.line, `State "${state}" is not one of ${CRITERION_STATES.join(', ')}`);
    const cited = ids(evidence, /\bL\d+\b/g);
    for (const l of cited) if (!logById.has(l)) add('evidence', row.line, `Evidence cites ${l}, which is not in the Log`);
    if (state === 'met' && (evidence === '' || evidence === EMPTY_CELL)) add('evidence', row.line, `${id} is met but has no Evidence`);
    if (state === 'waived') {
      const ok = cited.some((l) => {
        const e = logById.get(l);
        const m = e?.firstLine ? parseLogLine(e.firstLine.text) : undefined;
        return m !== undefined && m.type === 'decision' && PEOPLE.includes(m.author);
      });
      if (!ok) add('evidence-waived', row.line, `${id} is waived but Evidence cites no "decision" Log entry by a person`);
    }
  }

  for (const row of traps?.rows ?? []) {
    const [id = '', , affects = ''] = row.cells;
    if (!/^T\d+$/.test(id)) add('row-id', row.line, `Traps row ID "${id}" is not T#`);
    const aff = ids(affects, /\bC\d+\b/g);
    if (aff.length === 0) add('traps-affects', row.line, `Affects "${affects}" names no criterion`);
    for (const c of aff) if (acc && !criteria.has(c)) add('traps-affects', row.line, `Affects names ${c}, which is not in Acceptance`);
  }

  // ---- Log
  let prevDate = '';
  const seenNums = new Set<number>();
  log.forEach((e, i) => {
    if (!/^L\d+$/.test(e.id)) add('log-numbering', e.line, `Log heading "### ${e.id}" is not ### L#`);
    else if (seenNums.has(e.num)) add('log-numbering', e.line, `${e.id} appears twice`);
    else if (e.num !== i + 1) add('log-numbering', e.line, `${e.id} is entry ${i + 1}; entries are numbered L1, L2, … in order`);
    seenNums.add(e.num);
    if (!e.firstLine) {
      add('log-line', e.line, `${e.id} has no text`);
      return;
    }
    const m = parseLogLine(e.firstLine.text);
    if (!m) {
      add('log-line', e.firstLine.no, `${e.id} first line must be "<date> · <type> · <author>"`);
      return;
    }
    if (!isRealDate(m.date)) add('log-line', e.firstLine.no, `${e.id} date "${m.date}" is not a real date`);
    if (!LOG_TYPES.includes(m.type)) add('log-line', e.firstLine.no, `${e.id} type "${m.type}" is not one of ${LOG_TYPES.join(', ')}`);
    if (!LOG_AUTHORS.includes(m.author)) add('log-line', e.firstLine.no, `${e.id} author "${m.author}" is not one of ${LOG_AUTHORS.join(', ')}`);
    if (m.type === 'correction') {
      if (!m.corrects) add('log-correction', e.firstLine.no, `${e.id} is a correction but does not say "· corrects L#"`);
      else {
        const target = Number(m.corrects.slice(1));
        if (!(target < e.num) || !logById.has(m.corrects)) add('log-correction', e.firstLine.no, `${e.id} corrects ${m.corrects}, which is not an earlier entry`);
      }
    } else if (m.corrects) {
      add('log-correction', e.firstLine.no, `${e.id} says "corrects" but its type is ${m.type}`);
    }
    if (prevDate && m.date < prevDate) add('log-order', e.firstLine.no, `${e.id} (${m.date}) is older than the entry before it (${prevDate}); oldest first`);
    if (m.date > prevDate) prevDate = m.date;
  });
  const updated = dateText(fm.updated);
  if (updated && isRealDate(updated) && prevDate && updated < prevDate) {
    add('fm-updated', fmLine('updated'), `updated ${updated} is earlier than the newest Log entry (${prevDate})`);
  }

  // ---- Everywhere
  for (const l of t.lines) {
    if (l.text.includes('~~')) add('no-strikethrough', l.no, 'strikethrough "~~" is not allowed; edit the text and log the change');
  }
  for (const l of t.lines) {
    if (l.no <= t.frontmatterEnd || l.no >= t.logStart) continue;
    if (DATE_ANYWHERE_RE.test(l.text)) add('no-dates-above-log', l.no, 'a date above the Log; state current fact and log the change');
    else if (/^\s*(\*\*|_|\*)?updated\b/i.test(l.text)) add('no-dates-above-log', l.no, 'an "Updated …" line above the Log');
  }
  if (t.logStart !== Infinity && t.logStart - 1 > MAX_LINES_ABOVE_LOG) {
    add('length', t.logStart, `${t.logStart - 1} lines above the Log (about ${MAX_LINES_ABOVE_LOG} at most); consider two tasks`);
  }

  // ---- Status requirements (AGENTS.md § 5)
  const blockedBy = Array.isArray(fm.blocked_by) ? fm.blocked_by.map(String) : [];
  const unresolved = blockedBy.filter((b) => !isResolved(b, r));
  const openRows = open?.rows ?? [];
  if ((status === 'todo' || status === 'in-progress') && unresolved.length > 0) {
    add('status-unblocked', fmLine('status'), `status ${status} but blocked_by is unresolved: ${unresolved.join(', ')}`);
  }
  if (status === 'blocked' && unresolved.length === 0) {
    add('status-blocked', fmLine('status'), 'status blocked but no blocked_by entry is unresolved');
  }
  if (status === 'review') {
    if (openRows.length === 0) add('status-review', fmLine('status'), 'status review but Open has no rows');
    for (const row of openRows) if (row.cells[3] !== 'human') add('status-review', row.line, `status review but ${row.cells[0]} is Who: ${row.cells[3]}`);
  }
  if (status === 'done') {
    for (const row of openRows) add('status-done', row.line, `status done but Open still has ${row.cells[0]}`);
    for (const row of acc?.rows ?? []) {
      if (row.cells[3] !== 'met' && row.cells[3] !== 'waived') add('status-done', row.line, `status done but ${row.cells[0]} is ${row.cells[3]}`);
    }
  }
  if (status === 'dropped') {
    const hasDecision = log.some((e) => e.firstLine && parseLogLine(e.firstLine.text)?.type === 'decision');
    if (!hasDecision) add('status-dropped', fmLine('status'), 'status dropped but no "decision" Log entry says why');
  }
  return out;
}

export function parseLogLine(text: string): { date: string; type: string; author: string; corrects?: string } | undefined {
  const m = /^(\S+) · (\S+) · (\S+)(?: · corrects (L\d+))?$/.exec(text.trim());
  if (!m) return undefined;
  return { date: m[1], type: m[2], author: m[3], corrects: m[4] };
}

/** "A task that a higher-priority task waits on has at least that priority" (AGENTS.md § 5).
 *  "Waits on" = a `blocked_by` entry, or a backticked task ID in an Open row's Needs. Closed tasks are skipped. */
export function lintPriorityDependencies(tasks: TaskFile[], r: Resolver): Violation[] {
  const out: Violation[] = [];
  for (const t of tasks) {
    const fm = t.fm;
    if (!fm || CLOSED_STATUSES.includes(String(fm.status))) continue;
    const mine = priorityRank(fm.priority);
    if (mine < 0) continue;
    const deps = new Map<string, number>();
    if (Array.isArray(fm.blocked_by)) for (const b of fm.blocked_by) deps.set(String(b), t.fmLines.get('blocked_by') ?? 1);
    const openSec = section(t, 'Open');
    const tb = openSec ? firstTable(openSec) : undefined;
    for (const row of tb?.rows ?? []) {
      for (const m of (row.cells[4] ?? '').matchAll(/`(T-\d{3})`/g)) if (!deps.has(m[1])) deps.set(m[1], row.line);
    }
    for (const [dep, line] of deps) {
      const d = r.tasks.get(dep);
      if (!d?.fm || CLOSED_STATUSES.includes(String(d.fm.status))) continue;
      const theirs = priorityRank(d.fm.priority);
      if (theirs >= 0 && theirs < mine) {
        out.push({
          file: t.path,
          line,
          rule: 'priority-dependency',
          severity: 'error',
          message: `${String(fm.id)} (${String(fm.priority)}) waits on ${dep} (${String(d.fm.priority)}); ${dep} needs at least ${String(fm.priority)}`,
        });
      }
    }
  }
  return out;
}

export function formatViolation(v: Violation): string {
  const loc = v.line ? `${v.file}:${v.line}` : v.file;
  return `${loc}: ${v.severity} [${v.rule}] ${v.message}`;
}
