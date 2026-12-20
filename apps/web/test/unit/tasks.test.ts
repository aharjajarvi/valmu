// The rules of the task list and editor (task T-011; spec UC25, § 6 Task editor, § 6.1).
import { calendarDate, type Task } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { afterIdForStep, dueDateFor, nextPriority, nextStatus, progressOf, taskRows, toggledDone } from '../../src/tasks/logic.ts';

let n = 0;
function task(values: Partial<Task> & { title: string; rank: string }): Task {
  n++;
  return {
    id: `01KF0E44M0T00000000000${String(n).padStart(4, '0')}`,
    containerId: '01KF0E44M0C0000000000000A1',
    parentTaskId: null,
    bodyMd: null,
    status: 'todo',
    priority: null,
    dueDate: null,
    startDate: null,
    doneAt: null,
    sourceRef: null,
    ownerPersonId: null,
    waitingPersonId: null,
    waitingOrganizationId: null,
    waitingSince: null,
    siteId: null,
    needsPresence: false,
    recurringTemplateId: null,
    occurrenceDate: null,
    version: 1,
    createdAt: '2026-01-15T09:00:00.000Z',
    updatedAt: '2026-01-15T09:00:00.000Z',
    deletedAt: null,
    ...values,
  };
}

const parent = task({ title: 'Koeajo', rank: 'b', dueDate: '2026-02-01', priority: 2 });
const a = task({ title: 'Aakkoset', rank: 'a', dueDate: '2026-03-01' });
const z = task({ title: 'Öljy', rank: 'c', priority: 1 });
const subs = [
  task({ title: 'Turvapiiri', rank: 'b', parentTaskId: parent.id, status: 'done' }),
  task({ title: 'Anturit', rank: 'a', parentTaskId: parent.id, dueDate: '2026-01-20' }),
  task({ title: 'Dokumentit', rank: 'c', parentTaskId: parent.id, status: 'dropped' }),
];
const all = [z, ...subs, parent, a];

describe('task list rows', () => {
  it('tree view: top-level tasks in manual order, each followed by its subtasks, indented; the parent shows its progress', () => {
    const rows = taskRows(all, 'tree', 'manual');
    expect(rows.map((r) => [r.task.title, r.depth])).toEqual([
      ['Aakkoset', 0],
      ['Koeajo', 0],
      ['Anturit', 1],
      ['Turvapiiri', 1],
      ['Dokumentit', 1],
      ['Öljy', 0],
    ]);
    // 1 done of the 2 that are not dropped.
    expect(rows[1]?.progress).toEqual({ done: 1, total: 2 });
    expect(rows[0]?.progress).toBeNull();
    expect(progressOf(all, parent.id)).toEqual({ done: 1, total: 2 });
  });

  it('flat view: every row at depth 0, a subtask with its parent title; another order sorts all rows together', () => {
    const manual = taskRows(all, 'flat', 'manual');
    expect(manual.map((r) => [r.task.title, r.depth, r.parentTitle])).toEqual([
      ['Aakkoset', 0, null],
      ['Koeajo', 0, null],
      ['Anturit', 0, 'Koeajo'],
      ['Turvapiiri', 0, 'Koeajo'],
      ['Dokumentit', 0, 'Koeajo'],
      ['Öljy', 0, null],
    ]);
    expect(taskRows(all, 'flat', 'due').map((r) => r.task.title)).toEqual(['Anturit', 'Koeajo', 'Aakkoset', 'Turvapiiri', 'Öljy', 'Dokumentit']);
    expect(taskRows(all, 'flat', 'priority').map((r) => r.task.title)).toEqual(['Öljy', 'Koeajo', 'Aakkoset', 'Anturit', 'Turvapiiri', 'Dokumentit']);
    expect(taskRows(all, 'flat', 'title', 'fi').map((r) => r.task.title)).toEqual(['Aakkoset', 'Anturit', 'Dokumentit', 'Koeajo', 'Turvapiiri', 'Öljy']);
  });

  it('C3: another order changes only the rows shown; the manual order comes back unchanged when it is removed', () => {
    const before = taskRows(all, 'tree', 'manual').map((r) => r.task.id);
    const sorted = taskRows(all, 'tree', 'due').map((r) => r.task.id);
    expect(sorted).not.toEqual(before);
    expect(taskRows(all, 'tree', 'manual').map((r) => r.task.id)).toEqual(before);
    expect(all.map((t) => t.rank)).toEqual(['c', 'b', 'a', 'c', 'b', 'a']);
  });
});

describe('one-click changes and the manual order', () => {
  it('status and priority cycle with one click; d toggles done', () => {
    expect(['todo', 'doing', 'done', 'waiting', 'dropped'].map((s) => nextStatus(s as Task['status']))).toEqual(['doing', 'done', 'todo', 'todo', 'todo']);
    expect([null, 1, 2, 3].map((p) => nextPriority(p as Task['priority']))).toEqual([1, 2, 3, null]);
    expect(toggledDone('done')).toBe('todo');
    expect(toggledDone('waiting')).toBe('done');
  });

  it('Alt+↑/↓ moves a task one place within its parent: the afterId of the move', () => {
    // Top level in manual order: Aakkoset, Koeajo, Öljy.
    expect(afterIdForStep(all, z, -1)).toBe(a.id);
    expect(afterIdForStep(all, parent, -1)).toBeNull();
    expect(afterIdForStep(all, a, -1)).toBeUndefined();
    expect(afterIdForStep(all, a, 1)).toBe(parent.id);
    expect(afterIdForStep(all, z, 1)).toBeUndefined();
    // Subtasks: Anturit, Turvapiiri, Dokumentit; a subtask moves among them only.
    const [turva, anturit, docs] = subs;
    if (!turva || !anturit || !docs) throw new Error('subs');
    expect(afterIdForStep(all, docs, -1)).toBe(anturit.id);
    expect(afterIdForStep(all, anturit, 1)).toBe(turva.id);
    expect(afterIdForStep(all, docs, 1)).toBeUndefined();
  });
});

describe('due date quick choices (spec § 6: today, tomorrow, Fri, Mon, +1 wk, none)', () => {
  it('from a Thursday, a Friday and a Sunday', () => {
    const thursday = calendarDate('2026-01-15');
    expect(['today', 'tomorrow', 'friday', 'monday', 'week', 'none'].map((c) => dueDateFor(c as 'today', thursday))).toEqual([
      '2026-01-15',
      '2026-01-16',
      '2026-01-16',
      '2026-01-19',
      '2026-01-22',
      null,
    ]);
    expect(dueDateFor('friday', calendarDate('2026-01-16'))).toBe('2026-01-16');
    expect(dueDateFor('monday', calendarDate('2026-01-19'))).toBe('2026-01-26');
    expect(dueDateFor('friday', calendarDate('2026-01-18'))).toBe('2026-01-23');
    expect(dueDateFor('monday', calendarDate('2026-01-18'))).toBe('2026-01-19');
    // Across a year end.
    expect(dueDateFor('week', calendarDate('2026-12-28'))).toBe('2027-01-04');
  });
});
