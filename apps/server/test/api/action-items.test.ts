// "Action items to tasks" over HTTP (task T-041 C1, C2; spec UC31): one open line, or every one, of a
// note or meeting becomes a task of its project (the Inbox when there is none) with `source_ref`, and the
// line gets a link to it. Trap T1: the second "all at once" could make nothing for another reason, so a
// new open line is added before it and exactly one new task is expected. After every test the
// invariants are checked (`task-source`, `entity-links`, `link-rows`), so the link rows follow the text.
import {
  ActionItemsToTasksResponse,
  type ApiErrorBody,
  InvariantCheckResponse,
  MeetingDetailResponse,
  MeetingResponse,
  NoteResponse,
  parseWrites,
  TaskListResponse,
  TaskResponse,
  TreeResponse,
  TurnIntoProjectResponse,
  WorkspaceListResponse,
  WRITES_HEADER,
  type WriteRef,
} from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, SEED_ITEMS, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(InvariantCheckResponse.parse((await call(i, 'POST', '/api/invariants/check')).body).violations).toEqual([]);
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
});

async function setup() {
  const instance = await startIsolatedInstance({ workspaces: 1 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0])?.id;
  const send = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown; writes: WriteRef[] }> => {
    const res = await instance.api(`/api/w/${w}${path}`, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    });
    return { status: res.status, body: await res.json(), writes: parseWrites(res.headers.get(WRITES_HEADER)) };
  };
  const ok = async (method: string, path: string, body?: unknown, status = 200) => {
    const res = await send(method, path, body);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBe(status);
    return res;
  };
  const refused = async (path: string, body: unknown) => {
    const res = await send('POST', path, body);
    return [res.status, (res.body as ApiErrorBody).error];
  };
  const tree = TreeResponse.parse((await ok('GET', '/tree')).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed items missing');
  return {
    send,
    ok,
    refused,
    covec,
    inbox: tree.inbox.id,
    me: ((await ok('GET', '/people')).body as { mePersonId: string }).mePersonId,
    note: async (id: string) => NoteResponse.parse((await ok('GET', `/notes/${id}`)).body).note,
    newNote: async (body: Record<string, unknown>) => NoteResponse.parse((await ok('POST', '/notes', { type: 'note', ...body }, 201)).body).note,
    task: async (id: string) => TaskResponse.parse((await ok('GET', `/tasks/${id}`)).body).task,
    /** The live tasks of a container made from the item `sourceRef`, in manual order. */
    made: async (containerId: string, sourceRef: string) =>
      TaskListResponse.parse((await ok('GET', `/tasks?containerId=${containerId}`)).body).tasks.filter((t) => t.sourceRef === sourceRef),
    convert: async (body: Record<string, unknown>) => {
      const res = await ok('POST', '/action-items-to-tasks', body);
      return { ...ActionItemsToTasksResponse.parse(res.body), writes: res.writes };
    },
  };
}

const PATH = '/action-items-to-tasks';

describe('one action item to a task (C1)', () => {
  it('the task is in the linked project, last, owned by "me", with source_ref the note; only its line changes, and one undo takes both back', async () => {
    const s = await setup();
    const bodyMd = 'Alku  \n\n- [ ] Tilaa **osat** "Ö" 🦺  \n- [ ] Soita\n\n<b>raaka</b>\n';
    const n = await s.newNote({ containerId: s.covec, bodyMd });
    const res = await s.convert({ entity: 'note', id: n.id, expectedVersion: n.version, line: 2 });
    const [item] = res.items;
    expect(res.items).toEqual([{ line: 2, taskId: item?.taskId, title: 'Tilaa osat "Ö" 🦺', created: true }]);
    const after = await s.note(n.id);
    expect(after.bodyMd).toBe(`Alku  \n\n- [ ] Tilaa **osat** "Ö" 🦺 [[task:${item?.taskId}|Tilaa osat "Ö" 🦺]]  \n- [ ] Soita\n\n<b>raaka</b>\n`);
    expect([res.version, res.bodyMd]).toEqual([after.version, after.bodyMd]);
    expect(await s.task(item?.taskId ?? '')).toMatchObject({ containerId: s.covec, sourceRef: n.id, ownerPersonId: s.me, status: 'todo', title: 'Tilaa osat "Ö" 🦺' });
    const all = TaskListResponse.parse((await s.ok('GET', `/tasks?containerId=${s.covec}`)).body).tasks.filter((t) => t.parentTaskId === null);
    expect(all.at(-1)?.id).toBe(item?.taskId);

    await s.ok('POST', '/history/undo', { writes: res.writes });
    expect((await s.note(n.id)).bodyMd).toBe(bodyMd);
    expect((await s.task(item?.taskId ?? '')).deletedAt).not.toBeNull();
  });

  it('without a project the task goes to the Inbox, from a note and from a meeting; the owner can be given or left out', async () => {
    const s = await setup();
    const n = await s.newNote({ bodyMd: '- [ ] Muistiosta' });
    const a = await s.convert({ entity: 'note', id: n.id, expectedVersion: n.version, line: 0, ownerPersonId: null });
    expect(await s.task(a.items[0]?.taskId ?? '')).toMatchObject({ containerId: s.inbox, sourceRef: n.id, ownerPersonId: null });
    const m = MeetingResponse.parse((await s.ok('POST', '/meetings/meetings', { title: 'Palaveri', date: '2026-01-14' }, 201)).body).meeting;
    const m2 = MeetingResponse.parse((await s.ok('PATCH', `/meetings/meetings/${m.id}`, { expectedVersion: m.version, bodyMd: '- [ ] Kokouksesta' })).body).meeting;
    const b = await s.convert({ entity: 'meeting', id: m.id, expectedVersion: m2.version, line: 0, ownerPersonId: s.me });
    expect(await s.task(b.items[0]?.taskId ?? '')).toMatchObject({ containerId: s.inbox, sourceRef: m.id, ownerPersonId: s.me });
    expect(MeetingDetailResponse.parse((await s.ok('GET', `/meetings/meetings/${m.id}`)).body).meeting.bodyMd).toBe(`- [ ] Kokouksesta [[task:${b.items[0]?.taskId}|Kokouksesta]]`);
  });

  it('refuses an outdated version, a line that is not open, and an item in the trash, and makes no task', async () => {
    const s = await setup();
    const n = await s.newNote({ containerId: s.covec, bodyMd: '- [ ] a\nteksti' });
    const moved = NoteResponse.parse((await s.ok('PATCH', `/notes/${n.id}`, { expectedVersion: n.version, bodyMd: '- [ ] uusi\n- [ ] a\nteksti' })).body).note;
    // Line 0 is another item now.
    expect(await s.refused(PATH, { entity: 'note', id: n.id, expectedVersion: n.version, line: 0 })).toEqual([409, 'version-conflict']);
    expect(await s.refused(PATH, { entity: 'note', id: n.id, expectedVersion: n.version })).toEqual([409, 'version-conflict']);
    expect(await s.refused(PATH, { entity: 'note', id: n.id, expectedVersion: moved.version, line: 2 })).toEqual([400, 'invalid-input']);
    expect(await s.refused(PATH, { entity: 'meeting', id: n.id, expectedVersion: moved.version })).toEqual([404, 'not-found']);
    await s.ok('DELETE', `/notes/${n.id}`, { expectedVersion: moved.version });
    expect(await s.refused(PATH, { entity: 'note', id: n.id, expectedVersion: moved.version + 1 })).toEqual([409, 'deleted']);
    expect(await s.made(s.covec, n.id)).toEqual([]);
  });
});

describe('every open action item to a task (C2)', () => {
  it('one task per open line in the order of the text; a second run makes a task only of the line added in between (T1)', async () => {
    const s = await setup();
    const n = await s.newNote({ containerId: s.covec, bodyMd: '- [ ] Yksi\n- [x] Tehty\n- [ ] Kaksi\n```\n- [ ] koodi\n```\n- [ ] Yksi' });
    const first = await s.convert({ entity: 'note', id: n.id, expectedVersion: n.version });
    expect(first.items.map((i) => [i.line, i.title, i.created])).toEqual([[0, 'Yksi', true], [2, 'Kaksi', true], [6, 'Yksi', true]]);
    expect((await s.made(s.covec, n.id)).map((t) => t.title)).toEqual(['Yksi', 'Kaksi', 'Yksi']);

    // Nothing open: nothing changes, not even the version.
    const nothing = await s.convert({ entity: 'note', id: n.id, expectedVersion: first.version });
    expect([nothing.items, nothing.version, nothing.writes]).toEqual([[], first.version, []]);

    // The new line has the title of a line turned before: it is still a task of its own.
    const added = NoteResponse.parse((await s.ok('PATCH', `/notes/${n.id}`, { expectedVersion: first.version, bodyMd: `${first.bodyMd}\n- [ ] Yksi` })).body).note;
    const second = await s.convert({ entity: 'note', id: n.id, expectedVersion: added.version });
    expect(second.items.map((i) => [i.line, i.created])).toEqual([[7, true]]);
    expect(await s.made(s.covec, n.id)).toHaveLength(4);
  });

  it('two requests at once from the same version make each task once', async () => {
    const s = await setup();
    const n = await s.newNote({ containerId: s.covec, bodyMd: '- [ ] a\n- [ ] b' });
    const body = { entity: 'note', id: n.id, expectedVersion: n.version };
    const answers = await Promise.all([s.send('POST', PATH, body), s.send('POST', PATH, body), s.send('POST', PATH, { ...body, line: 1 })]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
    const made = await s.made(s.covec, n.id);
    expect(new Set(made.map((t) => t.title)).size).toBe(made.length);
  });

  it('a line whose task exists is linked to it: after "turn into project", and after a conflict overwrote the link', async () => {
    const s = await setup();
    const n = await s.newNote({ title: 'Uusi linja', bodyMd: '- [ ] a\n- [ ] b' });
    const { project, taskIds } = TurnIntoProjectResponse.parse((await s.ok('POST', '/turn-into-project', { entity: 'note', id: n.id, expectedVersion: n.version }, 201)).body);
    const linked = await s.convert({ entity: 'note', id: n.id, expectedVersion: (await s.note(n.id)).version });
    expect(linked.items.map((i) => [i.taskId, i.created])).toEqual(taskIds.map((id) => [id, false]));
    expect(await s.made(project.id, n.id)).toHaveLength(2);
    // "Keep mine" of another tab stores the text without the links.
    const mine = NoteResponse.parse((await s.ok('PATCH', `/notes/${n.id}`, { expectedVersion: linked.version, bodyMd: '- [ ] a\n- [ ] b\n- [ ] c' })).body).note;
    const again = await s.convert({ entity: 'note', id: n.id, expectedVersion: mine.version });
    expect(again.items.map((i) => [i.title, i.created])).toEqual([['a', false], ['b', false], ['c', true]]);
    expect(await s.made(project.id, n.id)).toHaveLength(3);
  });
});
