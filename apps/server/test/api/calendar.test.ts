// The calendar query over HTTP (task T-030 C1; spec UC21, § 3.3 "Due dates … are plain calendar
// dates … They never shift", § 12.5 "Dates and money": the server time zone set to UTC, Helsinki
// and Los Angeles gives identical results). `GET /api/w/:id/calendar/tasks?from&to` lists the live
// tasks due in the range. The server runs in each process time zone with its clock near midnight
// UTC, and the tasks are due on daylight-saving days and around the change of the year.
import { execFileSync } from 'node:child_process';
import { type ApiErrorBody, CalendarTasksResponse, ItemWriteResponse, type Task, TaskResponse, TreeResponse, WorkspaceListResponse } from '@valmu/schema';
import { cleanEnv, isErrorLine, type IsolatedInstance, PROCESS_TIME_ZONES, SEED_ITEMS, SEED_TASKS, startIsolatedInstance } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  other: string;
  inbox: string;
  covec: string;
}

async function setup(options: { clock?: string; env?: Record<string, string> } = {}): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2, ...options });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const [w, other] = list.map((x) => x.id);
  if (!w || !other) throw new Error('workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed');
  return { instance, w, other, inbox: tree.inbox.id, covec };
}

async function create(ctx: Ctx, body: Record<string, unknown>, w = ctx.w): Promise<Task> {
  const res = await call(ctx.instance, 'POST', `/api/w/${w}/tasks`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return TaskResponse.parse(res.body).task;
}

async function calendar(ctx: Ctx, from: string, to: string, w = ctx.w): Promise<Task[]> {
  const res = await call(ctx.instance, 'GET', `/api/w/${w}/calendar/tasks?from=${from}&to=${to}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const body = CalendarTasksResponse.parse(res.body);
  expect([body.from, body.to]).toEqual([from, to]);
  return body.tasks;
}

const titles = (tasks: Task[]) => tasks.map((t) => t.title);

describe('C1: a task appears on its due date whatever the server time zone', () => {
  for (const { zone, winterOffset } of PROCESS_TIME_ZONES) {
    it(`with the server in ${zone}`, async () => {
      // The server process really runs in the zone: a child with the same environment reports its offset.
      const offset = execFileSync(process.execPath, ['-e', "process.stdout.write(String(-new Date('2026-01-15T12:00:00Z').getTimezoneOffset()))"], {
        env: cleanEnv({ TZ: zone }),
      }).toString();
      expect(Number(offset)).toBe(winterOffset);

      // 23:50 UTC: the 15th in UTC and Los Angeles, already the 16th in Helsinki.
      const ctx = await setup({ clock: '2026-01-15T23:50:00.000Z', env: { TZ: zone } });
      const spring = await create(ctx, { containerId: ctx.covec, title: 'Kevät DST', dueDate: '2026-03-29' });
      await create(ctx, { parentTaskId: spring.id, title: 'Alitehtävä DST', dueDate: '2026-03-29', priority: 1 });
      await create(ctx, { containerId: ctx.inbox, title: 'Syksy DST', dueDate: '2026-10-25' });
      await create(ctx, { containerId: ctx.inbox, title: 'Uudenvuodenaatto', dueDate: '2026-12-31' });
      await create(ctx, { containerId: ctx.inbox, title: 'Uusi vuosi', dueDate: '2027-01-01' });
      await create(ctx, { containerId: ctx.inbox, title: 'Ilman päivää' });
      // In the trash: not shown.
      const gone = await create(ctx, { containerId: ctx.inbox, title: 'Roskakorissa', dueDate: '2026-03-29' });
      expect((await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/tasks/${gone.id}`, { expectedVersion: gone.version })).status).toBe(200);
      // Another workspace: not shown (spec § 3.1 "nothing links across workspaces").
      const otherInbox = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/tree`)).body).inbox.id;
      await create(ctx, { containerId: otherInbox, title: 'Toinen työtila', dueDate: '2026-03-29' }, ctx.other);

      // The day itself, both ends included; the day before and after have none of them.
      expect(titles(await calendar(ctx, '2026-03-29', '2026-03-29'))).toEqual(['Alitehtävä DST', 'Kevät DST']);
      expect(titles(await calendar(ctx, '2026-03-28', '2026-03-28'))).toEqual([]);
      expect(titles(await calendar(ctx, '2026-03-30', '2026-03-30'))).toEqual([]);
      expect(titles(await calendar(ctx, '2026-10-25', '2026-10-25'))).toEqual(['Syksy DST']);
      // The week across the change of the year (week 53 of 2026).
      const yearEnd = await calendar(ctx, '2026-12-28', '2027-01-03');
      expect(yearEnd.map((t) => [t.title, t.dueDate])).toEqual([
        ['Uudenvuodenaatto', '2026-12-31'],
        ['Uusi vuosi', '2027-01-01'],
      ]);
      // The seed's tasks on their due dates (packages/testkit seed).
      const seeded = await calendar(ctx, '2026-01-01', '2026-02-28');
      expect(seeded.map((t) => [t.title, t.dueDate])).toEqual([
        [SEED_TASKS.call, '2026-01-16'],
        [SEED_TASKS.install, '2026-01-30'],
        [SEED_TASKS.trial, '2026-02-27'],
      ]);
      expect(titles(await calendar(ctx, '2026-03-29', '2026-03-29', ctx.other))).toEqual(['Toinen työtila']);
    });
  }
});

describe('the calendar query', () => {
  it('lists done and dropped tasks after the open ones of the day, by priority; a project in the trash takes its tasks along', async () => {
    const ctx = await setup();
    const due = '2026-05-04';
    const done = await create(ctx, { containerId: ctx.inbox, title: 'Valmis', dueDate: due, status: 'done', priority: 1 });
    await create(ctx, { containerId: ctx.inbox, title: 'Ei prioriteettia', dueDate: due });
    await create(ctx, { containerId: ctx.inbox, title: 'P2', dueDate: due, priority: 2 });
    await create(ctx, { containerId: ctx.inbox, title: 'Luovuttu', dueDate: due, status: 'dropped' });
    await create(ctx, { containerId: ctx.inbox, title: 'P1', dueDate: due, priority: 1 });
    expect(titles(await calendar(ctx, due, due))).toEqual(['P1', 'P2', 'Ei prioriteettia', 'Valmis', 'Luovuttu']);
    expect((await calendar(ctx, due, due)).find((t) => t.id === done.id)?.status).toBe('done');

    const project = ItemWriteResponse.parse((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/items`, { kind: 'project', name: 'Poistuva' })).body).item;
    await create(ctx, { containerId: project.id, title: 'Projektin tehtävä', dueDate: '2026-05-05' });
    expect(titles(await calendar(ctx, '2026-05-05', '2026-05-05'))).toEqual(['Projektin tehtävä']);
    expect((await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/items/${project.id}`, { expectedVersion: project.version })).status).toBe(200);
    expect(titles(await calendar(ctx, '2026-05-05', '2026-05-05'))).toEqual([]);
  });

  it('refuses a missing or invalid date, a reversed range and a range over 366 days; a non-member gets 403', async () => {
    const ctx = await setup();
    const refused = async (query: string, w = ctx.w) => {
      const res = await call<ApiErrorBody>(ctx.instance, 'GET', `/api/w/${w}/calendar/tasks${query}`);
      return [res.status, res.body.error];
    };
    for (const query of ['', '?from=2026-01-01', '?to=2026-01-01', '?from=2026-02-30&to=2026-03-01', '?from=2026-1-1&to=2026-01-02', '?from=2026-01-02&to=2026-01-01', '?from=2026-01-01&to=2027-01-02']) {
      expect(await refused(query), query).toEqual([400, 'invalid-input']);
    }
    // 366 days, both ends counted, is the longest range.
    expect(await calendar(ctx, '2026-01-01', '2027-01-01')).toHaveLength(3);
    expect(await refused('?from=2026-01-01&to=2026-01-31', '01KF0E44M0NSXCHWSRKSPACE00')).toEqual([403, 'not-a-member']);
  });
});
