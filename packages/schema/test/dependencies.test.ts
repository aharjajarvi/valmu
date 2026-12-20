// The rules of task dependencies (task T-022 C1, C2; spec § 7 "Next 5: … Tasks blocked by an open
// dependency are excluded", "Unblock: when a blocker is done, the blocked task gets a 'now unblocked'
// badge and is surfaced in Next"): the state of a task, the cycle check, the cycle finder of the
// invariant, and where blocked and unblocked tasks land in Next 5.
import { describe, expect, it } from 'vitest';
import {
  calendarDate,
  closesCycle,
  DEFAULT_ATTENTION_SETTINGS,
  type DependencyTask,
  dependencyStates,
  nextTasks,
  type RuleTask,
  tasksOnCycles,
} from '../src/index.ts';

const t = (status: DependencyTask['status'], live = true): DependencyTask => ({ status, live });

describe('dependency states', () => {
  const table: { name: string; task: DependencyTask; blockers: DependencyTask[]; state: string | undefined }[] = [
    { name: 'an open blocker blocks', task: t('todo'), blockers: [t('todo')], state: 'blocked' },
    { name: 'a doing or waiting blocker blocks', task: t('todo'), blockers: [t('doing'), t('waiting')], state: 'blocked' },
    { name: 'one open blocker of two blocks', task: t('todo'), blockers: [t('done'), t('waiting')], state: 'blocked' },
    { name: 'a started task can be blocked', task: t('doing'), blockers: [t('todo')], state: 'blocked' },
    { name: 'every blocker done: now unblocked', task: t('todo'), blockers: [t('done'), t('done')], state: 'unblocked' },
    { name: 'done and dropped blockers: now unblocked', task: t('todo'), blockers: [t('done'), t('dropped')], state: 'unblocked' },
    { name: 'started after unblocking: no badge', task: t('doing'), blockers: [t('done')], state: undefined },
    { name: 'waiting after unblocking: no badge', task: t('waiting'), blockers: [t('done')], state: undefined },
    { name: 'a done task has no state', task: t('done'), blockers: [t('todo')], state: undefined },
    { name: 'a blocker in the trash does not count', task: t('todo'), blockers: [t('todo', false)], state: undefined },
    { name: 'a blocker in the trash beside a done one: now unblocked', task: t('todo'), blockers: [t('todo', false), t('done')], state: 'unblocked' },
    { name: 'a task in the trash has no state', task: t('todo', false), blockers: [t('todo')], state: undefined },
  ];
  for (const row of table) {
    it(row.name, () => {
      const tasks = new Map<string, DependencyTask>([['X', row.task], ...row.blockers.map((b, i): [string, DependencyTask] => [`B${i}`, b])]);
      const edges = row.blockers.map((_, i) => ({ taskId: 'X', blockerTaskId: `B${i}` }));
      expect(dependencyStates(edges, tasks).get('X')).toBe(row.state);
    });
  }
});

describe('cycles (T-022 C1)', () => {
  const edges = [
    { taskId: 'B', blockerTaskId: 'A' },
    { taskId: 'C', blockerTaskId: 'B' },
    { taskId: 'D', blockerTaskId: 'A' },
  ];
  it('refuses a direct cycle, an indirect one and a task blocking itself; allows a diamond and an unrelated edge', () => {
    expect(closesCycle(edges, 'A', 'B')).toBe(true);
    expect(closesCycle(edges, 'A', 'C')).toBe(true);
    expect(closesCycle(edges, 'E', 'E')).toBe(true);
    expect(closesCycle(edges, 'C', 'D')).toBe(false);
    expect(closesCycle(edges, 'E', 'C')).toBe(false);
  });
  it('the invariant finds the tasks of a cycle and leaves out the tasks only leading to or from it', () => {
    expect(tasksOnCycles(edges)).toEqual([]);
    expect(tasksOnCycles([...edges, { taskId: 'A', blockerTaskId: 'C' }, { taskId: 'E', blockerTaskId: 'C' }])).toEqual(['A', 'B', 'C']);
    expect(tasksOnCycles([{ taskId: 'Z', blockerTaskId: 'Z' }])).toEqual(['Z']);
  });
});

describe('Next 5 with dependencies (T-022 C2)', () => {
  const today = calendarDate('2026-01-15');
  const base: Omit<RuleTask, 'id'> = { containerId: 'P', parentTaskId: null, status: 'todo', priority: null, dueDate: null, createdAt: '2026-01-01T10:00:00.000Z', waitingSince: null, ownerPersonId: null };
  const task = (id: string, values: Partial<RuleTask> = {}): RuleTask => ({ id, ...base, ...values });
  const snapshot = (tasks: RuleTask[], dependencies?: Map<string, 'blocked' | 'unblocked'>) => ({
    tasks,
    containers: [{ id: 'P', kind: 'project' as const, name: 'P', folderId: null, status: 'active' as const, reviewDate: null }],
    folders: [],
    mePersonId: null,
    settings: DEFAULT_ATTENTION_SETTINGS,
    ...(dependencies ? { dependencies } : {}),
  });

  it('a blocked task is left out of every tier; now unblocked comes after priority 1 and before waiting and the oldest priority 2', () => {
    const tasks = [
      task('overdue-blocked', { dueDate: '2026-01-10' }),
      task('p1', { priority: 1 }),
      task('unblocked'),
      task('p2', { priority: 2 }),
      task('waiting', { status: 'waiting', waitingSince: '2025-12-01T10:00:00.000Z' }),
      task('unblocked-due', { dueDate: '2026-01-16' }),
    ];
    const deps = new Map<string, 'blocked' | 'unblocked'>([
      ['overdue-blocked', 'blocked'],
      ['unblocked', 'unblocked'],
      ['unblocked-due', 'unblocked'],
    ]);
    expect(nextTasks(snapshot(tasks, deps), today, 'Europe/Helsinki').map((n) => [n.task.id, n.reason.kind])).toEqual([
      ['unblocked-due', 'due-soon'],
      ['p1', 'priority-1'],
      ['unblocked', 'now-unblocked'],
      ['waiting', 'waiting-nudge'],
      ['p2', 'oldest-priority-2'],
    ]);
    // Without dependency states (the feature off) the overdue task is first and no task is "now unblocked".
    expect(nextTasks(snapshot(tasks), today, 'Europe/Helsinki').map((n) => n.reason.kind)).toEqual(['overdue', 'due-soon', 'priority-1', 'waiting-nudge', 'oldest-priority-2']);
  });
});
