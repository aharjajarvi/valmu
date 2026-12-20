// The one shortcut table (spec § 6.1): the defaults, the `?` help overlay and rebinding all come
// from here. A feature adds its row here and handles it with `useShortcut(id, handler)`.
import { type MessageKey, type MessageParams, msg } from '@valmu/i18n';
import { isReserved, overlaps } from './keys.ts';

/**
 * Where a binding applies. `global` and `goto` are always active; at most one of `list`,
 * `editor`, `meeting` and `calendar` is active at a time, so only those may reuse each other's keys.
 * `calendar` (T-030) is the month and week views: a grid of days, not a list.
 */
export const SCOPES = ['global', 'goto', 'list', 'editor', 'meeting', 'calendar'] as const;
export type Scope = (typeof SCOPES)[number];

export const SCOPE_LABELS: Readonly<Record<Scope, MessageKey>> = {
  global: msg('shortcuts.scope.global'),
  goto: msg('shortcuts.scope.goto'),
  list: msg('shortcuts.scope.list'),
  editor: msg('shortcuts.scope.editor'),
  meeting: msg('shortcuts.scope.meeting'),
  calendar: msg('calendar.shortcut.scope'),
};

export interface ShortcutDef {
  id: string;
  scope: Scope;
  /** Default key sequences; any of them triggers the action. */
  defaults: readonly string[];
  label: MessageKey;
  labelParams?: MessageParams;
  /**
   * T-027: the action does not fire while focus is in a text field, so the field keeps the key
   * (undo and redo: the editor's own undo inside a text, the tab's undo outside it).
   */
  notWhileTyping?: true;
}

const workspaceRows: ShortcutDef[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => ({
  id: `global.workspace${n}`,
  scope: 'global',
  defaults: [`Alt+Shift+${n}`],
  label: msg('shortcuts.action.workspace'),
  labelParams: { n },
}));

const priorityRows: ShortcutDef[] = [1, 2, 3].map((n) => ({
  id: `list.priority${n}`,
  scope: 'list',
  defaults: [String(n)],
  label: msg('shortcuts.action.priority'),
  labelParams: { n },
}));

export const SHORTCUTS: readonly ShortcutDef[] = [
  { id: 'global.palette', scope: 'global', defaults: ['Ctrl+K'], label: msg('shortcuts.action.palette') },
  // T-012: focuses the capture line ("Capture in ≤ 5 seconds", spec § 2); `a` for "add".
  { id: 'global.capture', scope: 'global', defaults: ['a'], label: msg('capture.shortcut.focus') },
  { id: 'global.search', scope: 'global', defaults: ['/'], label: msg('shortcuts.action.search') },
  { id: 'global.help', scope: 'global', defaults: ['?'], label: msg('shortcuts.action.help') },
  ...workspaceRows,
  { id: 'global.timer', scope: 'global', defaults: ['Alt+Shift+T'], label: msg('shortcuts.action.timer') },
  { id: 'global.undo', scope: 'global', defaults: ['Ctrl+Z'], label: msg('shortcuts.action.undo'), notWhileTyping: true },
  { id: 'global.redo', scope: 'global', defaults: ['Ctrl+Shift+Z'], label: msg('shortcuts.action.redo'), notWhileTyping: true },
  { id: 'global.close', scope: 'global', defaults: ['Escape'], label: msg('shortcuts.action.close') },

  { id: 'goto.overview', scope: 'goto', defaults: ['g o'], label: msg('nav.overview') },
  { id: 'goto.tasks', scope: 'goto', defaults: ['g t'], label: msg('nav.tasks') },
  { id: 'goto.calendar', scope: 'goto', defaults: ['g c'], label: msg('nav.calendar') },
  { id: 'goto.journal', scope: 'goto', defaults: ['g j'], label: msg('nav.journal') },
  { id: 'goto.projects', scope: 'goto', defaults: ['g p'], label: msg('nav.projects') },
  { id: 'goto.meetings', scope: 'goto', defaults: ['g m'], label: msg('nav.meetings') },
  { id: 'goto.time', scope: 'goto', defaults: ['g h'], label: msg('nav.time') },
  { id: 'goto.inbox', scope: 'goto', defaults: ['g i'], label: msg('nav.inbox') },
  { id: 'goto.summary', scope: 'goto', defaults: ['g s'], label: msg('nav.summary') },
  { id: 'goto.trash', scope: 'goto', defaults: ['g r'], label: msg('nav.trash') },

  { id: 'list.up', scope: 'list', defaults: ['ArrowUp', 'k'], label: msg('shortcuts.action.moveUp') },
  { id: 'list.down', scope: 'list', defaults: ['ArrowDown', 'j'], label: msg('shortcuts.action.moveDown') },
  { id: 'list.open', scope: 'list', defaults: ['Enter'], label: msg('shortcuts.action.open') },
  { id: 'list.editTitle', scope: 'list', defaults: ['F2', 'e'], label: msg('shortcuts.action.editTitle') },
  { id: 'list.select', scope: 'list', defaults: ['x'], label: msg('shortcuts.action.select') },
  { id: 'list.extendUp', scope: 'list', defaults: ['Shift+ArrowUp'], label: msg('shortcuts.action.extendUp') },
  { id: 'list.extendDown', scope: 'list', defaults: ['Shift+ArrowDown'], label: msg('shortcuts.action.extendDown') },
  { id: 'list.done', scope: 'list', defaults: ['d'], label: msg('shortcuts.action.done') },
  { id: 'list.waiting', scope: 'list', defaults: ['w'], label: msg('shortcuts.action.waiting') },
  ...priorityRows,
  { id: 'list.due', scope: 'list', defaults: ['t'], label: msg('shortcuts.action.due') },
  { id: 'list.move', scope: 'list', defaults: ['m'], label: msg('shortcuts.action.move') },
  { id: 'list.tags', scope: 'list', defaults: ['l'], label: msg('shortcuts.action.tags') },
  { id: 'list.subtask', scope: 'list', defaults: ['s'], label: msg('shortcuts.action.subtask') },
  { id: 'list.orderUp', scope: 'list', defaults: ['Alt+ArrowUp'], label: msg('shortcuts.action.orderUp') },
  { id: 'list.orderDown', scope: 'list', defaults: ['Alt+ArrowDown'], label: msg('shortcuts.action.orderDown') },
  { id: 'list.trash', scope: 'list', defaults: ['Delete'], label: msg('shortcuts.action.trash') },
  // T-011: spec § 6 "Task editor … Opens from any task title or `N`".
  { id: 'list.new', scope: 'list', defaults: ['n'], label: msg('task.shortcut.new') },

  { id: 'editor.bold', scope: 'editor', defaults: ['Ctrl+B'], label: msg('shortcuts.action.bold') },
  { id: 'editor.italic', scope: 'editor', defaults: ['Ctrl+I'], label: msg('shortcuts.action.italic') },
  { id: 'editor.toggleMarkdown', scope: 'editor', defaults: ['Ctrl+Alt+M'], label: msg('shortcuts.action.toggleMarkdown') },
  { id: 'editor.saveClose', scope: 'editor', defaults: ['Ctrl+Enter'], label: msg('shortcuts.action.saveClose') },
  { id: 'editor.save', scope: 'editor', defaults: ['Ctrl+S'], label: msg('shortcuts.action.save') },
  // T-053 (`D-093`): the previous and next task of the list in the editor dialog, also from a text
  // field; outside a text field `k` `↑` and `j` `↓` (the list's own keys) do the same.
  { id: 'editor.prevTask', scope: 'editor', defaults: ['Alt+PageUp'], label: msg('shortcuts.action.prevTask') },
  { id: 'editor.nextTask', scope: 'editor', defaults: ['Alt+PageDown'], label: msg('shortcuts.action.nextTask') },

  { id: 'meeting.discussed', scope: 'meeting', defaults: ['d'], label: msg('shortcuts.action.discussed') },
  { id: 'meeting.carriedOver', scope: 'meeting', defaults: ['c'], label: msg('shortcuts.action.carriedOver') },

  // T-030: the calendar moves its selected day by a day, a week or a month, and opens a task.
  { id: 'calendar.prevDay', scope: 'calendar', defaults: ['ArrowLeft'], label: msg('calendar.shortcut.prevDay') },
  { id: 'calendar.nextDay', scope: 'calendar', defaults: ['ArrowRight'], label: msg('calendar.shortcut.nextDay') },
  { id: 'calendar.prevWeek', scope: 'calendar', defaults: ['ArrowUp'], label: msg('calendar.shortcut.prevWeek') },
  { id: 'calendar.nextWeek', scope: 'calendar', defaults: ['ArrowDown'], label: msg('calendar.shortcut.nextWeek') },
  { id: 'calendar.prevMonth', scope: 'calendar', defaults: ['PageUp'], label: msg('calendar.shortcut.prevMonth') },
  { id: 'calendar.nextMonth', scope: 'calendar', defaults: ['PageDown'], label: msg('calendar.shortcut.nextMonth') },
  { id: 'calendar.today', scope: 'calendar', defaults: ['t'], label: msg('calendar.shortcut.today') },
  { id: 'calendar.monthView', scope: 'calendar', defaults: ['m'], label: msg('calendar.shortcut.monthView') },
  { id: 'calendar.weekView', scope: 'calendar', defaults: ['w'], label: msg('calendar.shortcut.weekView') },
  { id: 'calendar.open', scope: 'calendar', defaults: ['Enter'], label: msg('calendar.shortcut.open') },
];

export const SHORTCUTS_BY_ID: ReadonlyMap<string, ShortcutDef> = new Map(SHORTCUTS.map((s) => [s.id, s]));

export type Bindings = Readonly<Record<string, readonly string[]>>;

/** The defaults with the user's rebound actions applied. Unknown ids in `overrides` are ignored. */
export function effectiveBindings(overrides: Bindings): Bindings {
  return Object.fromEntries(SHORTCUTS.map((s) => [s.id, overrides[s.id] ?? s.defaults]));
}

/** Whether two scopes can be active at the same time. */
export function scopesMeet(a: Scope, b: Scope): boolean {
  return a === b || a === 'global' || a === 'goto' || b === 'global' || b === 'goto';
}

export interface Conflict {
  a: string;
  b: string;
  sequence: string;
}

/** Pairs of actions whose sequences are equal or prefixes of each other in scopes active together. */
export function findConflicts(bindings: Bindings): Conflict[] {
  const conflicts: Conflict[] = [];
  const entries = SHORTCUTS.map((s) => ({ def: s, keys: bindings[s.id] ?? [] }));
  for (let i = 0; i < entries.length; i++) {
    const x = entries[i];
    if (!x) continue;
    // The same key twice in one action is a duplicate too.
    const seen = new Set<string>();
    for (const k of x.keys) {
      if (seen.has(k)) conflicts.push({ a: x.def.id, b: x.def.id, sequence: k });
      seen.add(k);
    }
    for (let j = i + 1; j < entries.length; j++) {
      const y = entries[j];
      if (!y || !scopesMeet(x.def.scope, y.def.scope)) continue;
      for (const kx of x.keys) for (const ky of y.keys) if (overlaps(kx, ky)) conflicts.push({ a: x.def.id, b: y.def.id, sequence: kx });
    }
  }
  return conflicts;
}

export type RebindResult = { ok: true } | { ok: false; reason: 'reserved' } | { ok: false; reason: 'conflict'; with: string };

/** Whether `id` may be bound to `sequence`, given the current bindings of the other actions. */
export function checkRebind(id: string, sequence: string, bindings: Bindings): RebindResult {
  if (isReserved(sequence)) return { ok: false, reason: 'reserved' };
  const conflict = findConflicts({ ...bindings, [id]: [sequence] }).find(
    (c) => (c.a === id || c.b === id) && c.a !== c.b,
  );
  return conflict ? { ok: false, reason: 'conflict', with: conflict.a === id ? conflict.b : conflict.a } : { ok: true };
}
