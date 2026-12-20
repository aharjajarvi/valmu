// The rules engine of spec § 7 (task T-021 C1, C2, C6; spec § 12.5 "Unit": "Next 5 ordering and
// reasons. Limits and staleness."). Table-driven: each rule switches on and off at its threshold.
// Every date rule is computed in the workspace time zone from the given instant, never in the
// process time zone: the tests run near midnight, across a daylight-saving change, and with the
// process in UTC, Helsinki and Los Angeles while the workspace is in another zone (trap T2).
import { underEveryProcessTimeZone, withProcessTimeZone } from '@valmu/testkit';
import { describe, expect, it } from 'vitest';
import {
  ageInDays,
  type AttentionSettings,
  calendarDate,
  containerSignals,
  DEFAULT_ATTENTION_SETTINGS,
  folderRollups,
  nextTasks,
  overPriorityOneLimit,
  priorityOneCount,
  type RuleContainer,
  type RuleFolder,
  type RuleSnapshot,
  type RuleTask,
  taskLists,
  workspaceToday,
} from '../src/index.ts';

const HKI = 'Europe/Helsinki';
const ME = 'P-me';
const OTHER = 'P-other';

const containers: RuleContainer[] = [
  { id: 'inbox', kind: 'inbox', name: null, folderId: null, status: null, reviewDate: null },
  { id: 'active', kind: 'project', name: 'Aktiivinen', folderId: 'F-lines', status: 'active', reviewDate: null },
  { id: 'next', kind: 'project', name: 'Seuraava', folderId: 'F-top', status: 'next', reviewDate: null },
  { id: 'done', kind: 'project', name: 'Valmis', folderId: null, status: 'done', reviewDate: null },
  { id: 'area', kind: 'area', name: 'Alue', folderId: 'F-top', status: null, reviewDate: null },
];
const folders: RuleFolder[] = [
  { id: 'F-top', parentFolderId: null },
  { id: 'F-lines', parentFolderId: 'F-top' },
  { id: 'F-empty', parentFolderId: null },
];

let n = 0;
function task(values: Partial<RuleTask> & { id?: string }): RuleTask {
  n += 1;
  return {
    id: values.id ?? `T${String(n).padStart(3, '0')}`,
    containerId: 'active',
    parentTaskId: null,
    status: 'todo',
    priority: null,
    dueDate: null,
    createdAt: '2026-01-01T10:00:00.000Z',
    waitingSince: null,
    ownerPersonId: ME,
    ...values,
  };
}

function snapshot(tasks: RuleTask[], settings: Partial<AttentionSettings> = {}, cs: RuleContainer[] = containers): RuleSnapshot {
  return { tasks, containers: cs, folders, mePersonId: ME, settings: { ...DEFAULT_ATTENTION_SETTINGS, ...settings } };
}

/** 09:00 UTC on 2026-01-15 is 11:00 in Helsinki: today is 2026-01-15. */
const NOW = new Date('2026-01-15T09:00:00.000Z');
const TODAY = workspaceToday(NOW, HKI);

describe('C1: Next 5 for a fixed snapshot and clock: the tasks in order, each with its reason', () => {
  const tasks = [
    task({ id: 'p2-young', priority: 2, createdAt: '2026-01-10T10:00:00.000Z' }),
    task({ id: 'p2-old', priority: 2, createdAt: '2025-11-01T10:00:00.000Z' }),
    task({ id: 'p1-active', priority: 1 }),
    task({ id: 'due-in-7', dueDate: '2026-01-22' }),
    task({ id: 'due-in-8', dueDate: '2026-01-23' }),
    task({ id: 'due-today', dueDate: '2026-01-15', priority: 3 }),
    task({ id: 'overdue-1', dueDate: '2026-01-14' }),
    task({ id: 'overdue-5', dueDate: '2026-01-10', status: 'doing' }),
    task({ id: 'waiting-20', status: 'waiting', waitingSince: '2025-12-26T08:00:00.000Z' }),
    task({ id: 'waiting-14', status: 'waiting', waitingSince: '2026-01-01T08:00:00.000Z' }),
  ];
  const ids = (limit?: number) => nextTasks(snapshot(tasks), TODAY, HKI, limit).map((x) => [x.task.id, x.reason]);

  it('takes overdue, then due within 7 days, then priority 1, then waiting to nudge, then the oldest priority 2', () => {
    expect(ids(10)).toEqual([
      ['overdue-5', { kind: 'overdue', days: 5 }],
      ['overdue-1', { kind: 'overdue', days: 1 }],
      ['due-today', { kind: 'due-soon', days: 0 }],
      ['due-in-7', { kind: 'due-soon', days: 7 }],
      ['p1-active', { kind: 'priority-1' }],
      ['waiting-20', { kind: 'waiting-nudge', days: 20 }],
      ['p2-old', { kind: 'oldest-priority-2', days: 75 }],
      ['p2-young', { kind: 'oldest-priority-2', days: 5 }],
    ]);
  });

  it('returns five by default', () => {
    expect(ids().map(([id]) => id)).toEqual(['overdue-5', 'overdue-1', 'due-today', 'due-in-7', 'p1-active']);
  });

  it('is the same whatever the process time zone', () => {
    const results = underEveryProcessTimeZone(() => JSON.stringify(ids(10)));
    expect(new Set(Object.values(results)).size).toBe(1);
  });
});

describe('Next 5: each tier switches on and off at its threshold', () => {
  const cases: { rule: string; on: Partial<RuleTask>; off: Partial<RuleTask>; settings?: Partial<AttentionSettings> }[] = [
    { rule: 'overdue: due yesterday, not today', on: { dueDate: '2026-01-14' }, off: { dueDate: '2026-01-23' } },
    { rule: 'due soon: due in 7 days, not in 8', on: { dueDate: '2026-01-22' }, off: { dueDate: '2026-01-23' } },
    { rule: 'due soon follows the setting: due in 3 days with dueSoonDays 3, not in 4', on: { dueDate: '2026-01-18' }, off: { dueDate: '2026-01-19' }, settings: { dueSoonDays: 3 } },
    { rule: 'priority 1 in an active project, not in a project with the status next', on: { priority: 1 }, off: { priority: 1, containerId: 'next' } },
    { rule: 'priority 1 in an area, not in the Inbox', on: { priority: 1, containerId: 'area' }, off: { priority: 1, containerId: 'inbox' } },
    {
      rule: 'waiting to nudge: 15 days, not 14',
      on: { status: 'waiting', waitingSince: '2025-12-31T10:00:00.000Z' },
      off: { status: 'waiting', waitingSince: '2026-01-01T10:00:00.000Z' },
    },
    {
      rule: 'waiting to nudge follows the setting: 4 days with waitingNudgeDays 3, not 3',
      on: { status: 'waiting', waitingSince: '2026-01-11T10:00:00.000Z' },
      off: { status: 'waiting', waitingSince: '2026-01-12T10:00:00.000Z' },
      settings: { waitingNudgeDays: 3 },
    },
    { rule: 'priority 2, not priority 3', on: { priority: 2 }, off: { priority: 3 } },
    { rule: 'owned by me, not by another person', on: { priority: 2 }, off: { priority: 2, ownerPersonId: OTHER } },
    { rule: 'owned by nobody counts as mine', on: { priority: 2, ownerPersonId: null }, off: { priority: 2, ownerPersonId: OTHER } },
    { rule: 'in a project that is not done', on: { dueDate: '2026-01-14' }, off: { dueDate: '2026-01-14', containerId: 'done' } },
    { rule: 'to do or doing, not done', on: { dueDate: '2026-01-14', status: 'doing' }, off: { dueDate: '2026-01-14', status: 'done' } },
    { rule: 'a waiting task only in its own tier: an overdue waiting task is not "overdue"', on: { dueDate: '2026-01-14' }, off: { dueDate: '2026-01-14', status: 'waiting', waitingSince: '2026-01-14T10:00:00.000Z' } },
  ];
  for (const c of cases) {
    it(c.rule, () => {
      expect(nextTasks(snapshot([task({ id: 'x', ...c.on })], c.settings), TODAY, HKI).map((x) => x.task.id)).toEqual(['x']);
      expect(nextTasks(snapshot([task({ id: 'x', ...c.off })], c.settings), TODAY, HKI)).toEqual([]);
    });
  }

  it('a parent with open subtasks is left out (UC25); its open subtask is taken', () => {
    const parent = task({ id: 'parent', dueDate: '2026-01-14' });
    const sub = task({ id: 'sub', parentTaskId: 'parent', dueDate: '2026-01-14' });
    expect(nextTasks(snapshot([parent, sub]), TODAY, HKI).map((x) => x.task.id)).toEqual(['sub']);
    expect(nextTasks(snapshot([parent, { ...sub, status: 'done' }]), TODAY, HKI).map((x) => x.task.id)).toEqual(['parent']);
  });

  it('within a tier: earlier due first, then priority, then creation, then ID', () => {
    const tasks = [
      task({ id: 'b', dueDate: '2026-01-12', priority: null }),
      task({ id: 'a', dueDate: '2026-01-12', priority: null }),
      task({ id: 'p1', dueDate: '2026-01-12', priority: 1, createdAt: '2026-01-14T10:00:00.000Z' }),
      task({ id: 'early', dueDate: '2026-01-11' }),
    ];
    expect(nextTasks(snapshot(tasks), TODAY, HKI).map((x) => x.task.id)).toEqual(['early', 'p1', 'a', 'b']);
  });
});

describe('trap T2: "due today" in the workspace time zone near midnight, with the process in another zone', () => {
  const tasks = [task({ id: 'due-15', dueDate: '2026-01-15' })];
  const reason = (instant: string, zone: string) => nextTasks(snapshot(tasks), workspaceToday(new Date(instant), zone), zone)[0]?.reason;
  const cases = [
    // 23:59:59.999 in Helsinki on the 15th; the process (server) in UTC already reads 21:59 the same day.
    { instant: '2026-01-15T21:59:59.999Z', zone: HKI, expected: { kind: 'due-soon', days: 0 } },
    // 00:00 in Helsinki on the 16th; still the 15th in UTC and Los Angeles.
    { instant: '2026-01-15T22:00:00.000Z', zone: HKI, expected: { kind: 'overdue', days: 1 } },
    // The same instant for a workspace in Los Angeles: 14:00 on the 15th.
    { instant: '2026-01-15T22:00:00.000Z', zone: 'America/Los_Angeles', expected: { kind: 'due-soon', days: 0 } },
    // 00:00 in Los Angeles on the 16th is 08:00 UTC.
    { instant: '2026-01-16T08:00:00.000Z', zone: 'America/Los_Angeles', expected: { kind: 'overdue', days: 1 } },
    { instant: '2026-01-16T07:59:59.999Z', zone: 'America/Los_Angeles', expected: { kind: 'due-soon', days: 0 } },
  ];
  for (const c of cases) {
    it(`${c.instant} in ${c.zone}: ${c.expected.kind}`, () => {
      const results = underEveryProcessTimeZone(() => reason(c.instant, c.zone));
      for (const r of Object.values(results)) expect(r).toEqual(c.expected);
    });
  }

  it('with the server in UTC, a Helsinki workspace at 00:30 local time has moved to the next day', () => {
    withProcessTimeZone('UTC', () => {
      expect(workspaceToday(new Date('2026-01-15T22:30:00.000Z'), HKI)).toBe('2026-01-16');
      expect(taskLists(snapshot(tasks), workspaceToday(new Date('2026-01-15T22:30:00.000Z'), HKI), HKI).overdue.map((t) => t.id)).toEqual(['due-15']);
    });
  });
});

describe('daylight saving: ages are whole calendar days in the workspace zone', () => {
  // Helsinki moves from +2 to +3 at 01:00 UTC on 2026-03-29. From 23:30 local on the 15th to 00:30
  // local on the 30th is 15 calendar days but exactly 14 × 24 hours.
  const since = '2026-03-15T21:30:00.000Z';
  const now = new Date('2026-03-29T21:30:00.000Z');

  it('a waiting task is 15 days old across the spring change, so it is nudged after 14', () => {
    const today = workspaceToday(now, HKI);
    expect(today).toBe('2026-03-30');
    expect(ageInDays(since, today, HKI)).toBe(15);
    const results = underEveryProcessTimeZone(() =>
      nextTasks(snapshot([task({ id: 'w', status: 'waiting', waitingSince: since })]), today, HKI).map((x) => x.reason),
    );
    for (const r of Object.values(results)) expect(r).toEqual([{ kind: 'waiting-nudge', days: 15 }]);
  });

  it('the autumn change (2026-10-25) does not add a day', () => {
    // 12:00 local on the 24th (+3) to 12:00 local on the 26th (+2): two days.
    expect(ageInDays('2026-10-24T09:00:00.000Z', workspaceToday(new Date('2026-10-26T10:00:00.000Z'), HKI), HKI)).toBe(2);
  });
});

describe('staleness (spec § 7): a to-do task older than 30 days without a due date', () => {
  const cases: { rule: string; on: Partial<RuleTask>; off: Partial<RuleTask>; settings?: Partial<AttentionSettings> }[] = [
    { rule: '31 days old, not 30', on: { createdAt: '2025-12-15T10:00:00.000Z' }, off: { createdAt: '2025-12-16T10:00:00.000Z' } },
    { rule: 'without a due date, not with one', on: { createdAt: '2025-11-01T10:00:00.000Z' }, off: { createdAt: '2025-11-01T10:00:00.000Z', dueDate: '2026-03-01' } },
    { rule: 'to do, not doing', on: { createdAt: '2025-11-01T10:00:00.000Z' }, off: { createdAt: '2025-11-01T10:00:00.000Z', status: 'doing' } },
    { rule: 'follows the setting: 11 days with staleDays 10, not 10', on: { createdAt: '2026-01-04T10:00:00.000Z' }, off: { createdAt: '2026-01-05T10:00:00.000Z' }, settings: { staleDays: 10 } },
  ];
  for (const c of cases) {
    it(c.rule, () => {
      expect(taskLists(snapshot([task({ id: 'x', ...c.on })], c.settings), TODAY, HKI).stale.map((t) => t.id)).toEqual(['x']);
      expect(taskLists(snapshot([task({ id: 'x', ...c.off })], c.settings), TODAY, HKI).stale).toEqual([]);
    });
  }
});

describe('the lists behind the counters', () => {
  it('overdue, due today, due soon, waiting, Inbox and my tasks, each in its order', () => {
    const tasks = [
      task({ id: 'od', dueDate: '2026-01-10', ownerPersonId: OTHER }),
      task({ id: 'od-wait', dueDate: '2026-01-12', status: 'waiting', waitingSince: '2026-01-05T10:00:00.000Z' }),
      task({ id: 'today', dueDate: '2026-01-15' }),
      task({ id: 'soon', dueDate: '2026-01-20', status: 'doing' }),
      task({ id: 'later', dueDate: '2026-02-20' }),
      task({ id: 'in-inbox', containerId: 'inbox', createdAt: '2026-01-14T10:00:00.000Z' }),
      task({ id: 'in-inbox-old', containerId: 'inbox', createdAt: '2026-01-02T10:00:00.000Z', status: 'waiting', waitingSince: '2026-01-02T10:00:00.000Z' }),
      task({ id: 'done', dueDate: '2026-01-10', status: 'done' }),
    ];
    const lists = taskLists(snapshot(tasks), TODAY, HKI);
    const ids = (l: RuleTask[]) => l.map((t) => t.id);
    expect(ids(lists.overdue)).toEqual(['od', 'od-wait']);
    expect(ids(lists.dueToday)).toEqual(['today']);
    expect(ids(lists.dueSoon)).toEqual(['today', 'soon']);
    expect(ids(lists.waiting)).toEqual(['in-inbox-old', 'od-wait']);
    expect(ids(lists.inbox)).toEqual(['in-inbox-old', 'in-inbox']);
    expect(ids(lists.mine)).toEqual(['today', 'soon', 'later', 'in-inbox']);
  });
});

describe('the priority-1 limit (spec § 7 "Limits: 3 priority-1 tasks per project")', () => {
  const p1 = (k: number, status: RuleTask['status'] = 'todo') => Array.from({ length: k }, (_, i) => task({ id: `p1-${i}`, priority: 1, status }));

  it('the fourth open priority-1 task is over the limit, the third is not', () => {
    expect(overPriorityOneLimit(priorityOneCount(p1(3), 'active'), DEFAULT_ATTENTION_SETTINGS)).toBe(false);
    expect(overPriorityOneLimit(priorityOneCount(p1(4), 'active'), DEFAULT_ATTENTION_SETTINGS)).toBe(true);
  });

  it('done tasks and tasks of other containers do not count; the limit is a setting', () => {
    expect(priorityOneCount([...p1(3), task({ priority: 1, status: 'done' }), task({ priority: 1, containerId: 'area' })], 'active')).toBe(3);
    expect(overPriorityOneLimit(2, { priorityOneLimit: 1 })).toBe(true);
    expect(overPriorityOneLimit(2, { priorityOneLimit: 2 })).toBe(false);
  });

  it('is reported on the project, without changing its level', () => {
    const signal = containerSignals(snapshot(p1(4)), TODAY, HKI).find((s) => s.containerId === 'active');
    expect(signal).toMatchObject({ level: 'quiet', priorityOne: 4, overLimit: true });
  });
});

describe('C2: each attention rule switches the level on and off at its threshold', () => {
  const level = (tasks: RuleTask[], cs: RuleContainer[] = containers, settings: Partial<AttentionSettings> = {}, id = 'active') =>
    containerSignals(snapshot(tasks, settings, cs), TODAY, HKI).find((s) => s.containerId === id);
  const withReview = (reviewDate: string) => containers.map((c) => (c.id === 'active' ? { ...c, reviewDate } : c));
  const cases: { rule: string; on: () => ReturnType<typeof level>; off: () => ReturnType<typeof level>; level: string; reason: unknown }[] = [
    {
      rule: 'red: an overdue task (due yesterday, not today)',
      on: () => level([task({ dueDate: '2026-01-14' })]),
      off: () => level([task({ dueDate: '2026-01-16' })]),
      level: 'red',
      reason: { kind: 'overdue', count: 1 },
    },
    {
      rule: 'amber: a task due today (not tomorrow)',
      on: () => level([task({ dueDate: '2026-01-15' })]),
      off: () => level([task({ dueDate: '2026-01-16' })]),
      level: 'amber',
      reason: { kind: 'due-today', count: 1 },
    },
    {
      rule: 'amber: a waiting task older than 14 days (15, not 14)',
      on: () => level([task({ status: 'waiting', waitingSince: '2025-12-31T10:00:00.000Z' })]),
      off: () => level([task({ status: 'waiting', waitingSince: '2026-01-01T10:00:00.000Z' })]),
      level: 'amber',
      reason: { kind: 'waiting-nudge', count: 1, days: 15 },
    },
    {
      rule: 'amber: the waiting age follows the setting (8 days with 7, not with 8)',
      on: () => level([task({ status: 'waiting', waitingSince: '2026-01-07T10:00:00.000Z' })], containers, { waitingNudgeDays: 7 }),
      off: () => level([task({ status: 'waiting', waitingSince: '2026-01-07T10:00:00.000Z' })], containers, { waitingNudgeDays: 8 }),
      level: 'amber',
      reason: { kind: 'waiting-nudge', count: 1, days: 8 },
    },
    {
      rule: 'amber: a review date before today (yesterday, not today)',
      on: () => level([task({})], withReview('2026-01-14')),
      off: () => level([task({})], withReview('2026-01-15')),
      level: 'amber',
      reason: { kind: 'review-passed', date: '2026-01-14' },
    },
    {
      rule: 'amber: an active project with no open task (a done task only, not a to-do one)',
      on: () => level([task({ status: 'done' })]),
      off: () => level([task({})]),
      level: 'amber',
      reason: { kind: 'no-next-step' },
    },
  ];
  for (const c of cases) {
    it(c.rule, () => {
      expect(c.on()).toMatchObject({ level: c.level, reasons: [c.reason] });
      expect(c.off()).toMatchObject({ level: 'quiet', reasons: [] });
    });
  }

  it('"no next step" is for active projects only: not for a project with the status next, nor an area', () => {
    expect(level([], containers, {}, 'next')).toMatchObject({ level: 'quiet' });
    expect(level([], containers, {}, 'area')).toMatchObject({ level: 'quiet' });
  });

  it('a project that is done is quiet even with an overdue task; the Inbox has no signal', () => {
    const signals = containerSignals(snapshot([task({ containerId: 'done', dueDate: '2026-01-01' })]), TODAY, HKI);
    expect(signals.find((s) => s.containerId === 'done')).toMatchObject({ level: 'quiet', overdue: 1, reasons: [] });
    expect(signals.find((s) => s.containerId === 'inbox')).toBeUndefined();
  });

  it('every reason is listed, most severe first, and red wins', () => {
    const s = level([task({ dueDate: '2026-01-14' }), task({ dueDate: '2026-01-15' }), task({ status: 'waiting', waitingSince: '2025-12-01T10:00:00.000Z' })], withReview('2026-01-01'));
    expect(s?.level).toBe('red');
    expect(s?.reasons.map((r) => r.kind)).toEqual(['overdue', 'due-today', 'waiting-nudge', 'review-passed']);
  });

  it('ranks by level, then the number of overdue tasks, then the nearest due date, then name', () => {
    const cs: RuleContainer[] = [
      ...containers,
      { id: 'b-amber', kind: 'project', name: 'Bravo', folderId: null, status: 'next', reviewDate: null },
      { id: 'a-amber', kind: 'project', name: 'Alfa', folderId: null, status: 'next', reviewDate: null },
      { id: 'red-2', kind: 'project', name: 'Ö-projekti', folderId: null, status: 'waiting', reviewDate: null },
    ];
    const tasks = [
      task({ containerId: 'active', dueDate: '2026-01-14' }),
      task({ containerId: 'red-2', dueDate: '2026-01-13' }),
      task({ containerId: 'red-2', dueDate: '2026-01-14' }),
      task({ containerId: 'b-amber', dueDate: '2026-01-15' }),
      task({ containerId: 'a-amber', dueDate: '2026-01-15' }),
      task({ containerId: 'area', dueDate: '2026-02-01' }),
      task({ containerId: 'next', dueDate: '2026-01-20' }),
    ];
    const order = containerSignals(snapshot(tasks, {}, cs), TODAY, HKI).map((s) => `${s.containerId}:${s.level}`);
    expect(order).toEqual(['red-2:red', 'active:red', 'a-amber:amber', 'b-amber:amber', 'next:quiet', 'area:quiet', 'done:quiet']);
  });
});

describe('roll-up of folders (UC30 "3 late", "2 flagged")', () => {
  it('a folder counts the flagged items and overdue tasks of its whole subtree', () => {
    const tasks = [task({ containerId: 'active', dueDate: '2026-01-10' }), task({ containerId: 'active', dueDate: '2026-01-11' }), task({ containerId: 'area', dueDate: '2026-01-15' })];
    const s = snapshot(tasks);
    const rollups = folderRollups(s.folders, s.containers, containerSignals(s, TODAY, HKI));
    expect(rollups).toEqual([
      { folderId: 'F-top', flagged: 2, late: 2 },
      { folderId: 'F-lines', flagged: 1, late: 2 },
      { folderId: 'F-empty', flagged: 0, late: 0 },
    ]);
  });

  it('a folder cycle (reported by the invariant folder-tree) does not loop', () => {
    const cyclic: RuleFolder[] = [
      { id: 'A', parentFolderId: 'B' },
      { id: 'B', parentFolderId: 'A' },
    ];
    expect(folderRollups(cyclic, [], [])).toEqual([
      { folderId: 'A', flagged: 0, late: 0 },
      { folderId: 'B', flagged: 0, late: 0 },
    ]);
  });
});

describe('dates', () => {
  it('ageInDays counts calendar days in the workspace zone', () => {
    // 23:30 UTC on the 14th is already the 15th in Helsinki: age 0 at 09:00 UTC on the 15th.
    expect(ageInDays('2026-01-14T23:30:00.000Z', TODAY, HKI)).toBe(0);
    expect(ageInDays('2026-01-14T23:30:00.000Z', calendarDate('2026-01-15'), 'UTC')).toBe(1);
  });
});
