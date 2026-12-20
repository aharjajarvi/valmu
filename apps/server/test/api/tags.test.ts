// Tags over HTTP (task T-019 C5, C6; spec UC24, § 12.5 "Tags, subtasks, ordering": "Merge two tags
// keeps every link once"; "API / integration": every endpoint with valid and invalid input,
// optimistic locking, soft delete, audit log, workspace isolation). Also `%tag` in capture (the row
// of T-012 that D-037 left to T-019). The seed (`SEED_TAGS`) has, in each workspace: `kiire` on two
// tasks and a project, `turvallisuus` on two tasks (and removed from a third), `odottaa budjettia ä`
// on nothing, and `vanha tunniste` in the trash with its link.
import path from 'node:path';
import {
  type ApiErrorBody,
  CaptureResponse,
  type CaptureFields,
  ItemTagsResponse,
  type Tag,
  TagResponse,
  TagsResponse,
  type Task,
  TaskResponse,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
} from '@valmu/schema';
import { isErrorLine, type IsolatedInstance, openEventStream, SEED_ITEMS, SEED_TAGS, SEED_TASKS, startIsolatedInstance, WORKSPACE_NAMES } from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
import { call } from './helpers/json.ts';

const NOW = '2026-01-15T09:00:00.000Z';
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
  dir: string;
  inbox: string;
  covec: string;
}

async function setup(): Promise<Ctx> {
  const instance = await startIsolatedInstance({ workspaces: 2 });
  instances.push(instance);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const w = list.find((x) => x.settings?.name === WORKSPACE_NAMES[0]);
  const other = list.find((x) => x.settings?.name !== WORKSPACE_NAMES[0]);
  if (!w || !other) throw new Error('seed: workspaces');
  const tree = TreeResponse.parse((await call(instance, 'GET', `/api/w/${w.id}/tree`)).body);
  const covec = tree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
  if (!covec) throw new Error('seed: covec');
  return { instance, w: w.id, other: other.id, dir: w.dir, inbox: tree.inbox.id, covec };
}

async function ok<T>(ctx: Ctx, method: string, p: string, body: unknown, schema: { parse(v: unknown): T }, status = 200): Promise<T> {
  const r = await call(ctx.instance, method, `/api/w/${ctx.w}${p}`, body);
  expect(r.status, `${method} ${p}: ${JSON.stringify(r.body)}`).toBe(status);
  return schema.parse(r.body);
}

async function refused(ctx: Ctx, method: string, p: string, body?: unknown, workspace = ctx.w): Promise<[number, string]> {
  const r = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  return [r.status, r.body.error];
}

const tags = (ctx: Ctx) => ok(ctx, 'GET', '/tags', undefined, TagsResponse);

async function tagNamed(ctx: Ctx, name: string): Promise<Tag> {
  const found = (await tags(ctx)).tags.find((t) => t.name === name);
  if (!found) throw new Error(`no tag ${name}`);
  return found;
}

async function taskTitled(ctx: Ctx, title: string): Promise<Task> {
  const db = openDatabase(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readOnly: true });
  try {
    const id = db.prepare('SELECT id FROM task WHERE title = ?').pluck().get(title) as string;
    return (await ok(ctx, 'GET', `/tasks/${id}`, undefined, TaskResponse)).task;
  } finally {
    db.close();
  }
}

/** Reads the workspace file: the rows of a query. */
function rows<T>(ctx: Ctx, sql: string, ...params: unknown[]): T[] {
  const db = openDatabase(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

const tagIdsOf = async (ctx: Ctx, entityId: string) =>
  (await tags(ctx)).links
    .filter((l) => l.entityId === entityId)
    .map((l) => l.tagId)
    .sort();

describe('tags (T-019, spec UC24)', () => {
  it('lists the live tags with their uses, and the live links of live tags to live items', async () => {
    const ctx = await setup();
    const { tags: list, links } = await tags(ctx);
    expect(list.map((t) => t.name).sort()).toEqual([SEED_TAGS.budget, SEED_TAGS.urgent, SEED_TAGS.safety].sort());
    const urgent = list.find((t) => t.name === SEED_TAGS.urgent);
    expect(urgent).toMatchObject({ colour: '#b42318', uses: 3 });
    expect(list.find((t) => t.name === SEED_TAGS.safety)?.uses).toBe(2);
    // Five live links: the removed one and the one of the tag in the trash are not listed.
    expect(links.length).toBe(5);
    expect(links.filter((l) => l.entity === 'container').map((l) => l.entityId)).toEqual([ctx.covec]);
    const call_ = await taskTitled(ctx, SEED_TASKS.call);
    expect(await tagIdsOf(ctx, call_.id)).toEqual([urgent?.id]);
    // A task in the trash keeps its links; they are not listed while it is there.
    const install = await taskTitled(ctx, SEED_TASKS.install);
    expect((await tagIdsOf(ctx, install.id)).length).toBe(2);
  });

  it('creates, renames and recolours a tag; a name a live tag has, ignoring case, is refused; every write has its history', async () => {
    const ctx = await setup();
    const stream = await openEventStream(ctx.instance);
    try {
      const created = await ok(ctx, 'POST', '/tags', { name: '  Ääni "Ö" 🔊 ' }, TagResponse, 201).then((r) => r.tag);
      expect(created).toMatchObject({ name: 'Ääni "Ö" 🔊', colour: '#566070', uses: 0, version: 1 });
      expect(await stream.next((e) => e.entity === 'tag' && e.ids.includes(created.id))).toMatchObject({ op: 'create', workspaceId: ctx.w });
      expect(await refused(ctx, 'POST', '/tags', { name: 'KIIRE' })).toEqual([409, 'tag-name-taken']);
      expect(await refused(ctx, 'POST', '/tags', { name: 'äÄNI "ö" 🔊' })).toEqual([409, 'tag-name-taken']);
      // The name of a tag in the trash is free.
      await ok(ctx, 'POST', '/tags', { name: SEED_TAGS.trashed.toUpperCase(), colour: '#1D5FD6' }, TagResponse, 201);
      for (const body of [{ name: '' }, { name: 'x'.repeat(81) }, { name: 'a\nb' }, { name: 'ok', colour: 'red' }, { name: 'ok', extra: 1 }]) {
        expect(await refused(ctx, 'POST', '/tags', body), JSON.stringify(body)).toEqual([400, 'invalid-input']);
      }
      const renamed = await ok(ctx, 'PATCH', `/tags/${created.id}`, { expectedVersion: 1, name: 'Ääni' }, TagResponse).then((r) => r.tag);
      const recoloured = await ok(ctx, 'PATCH', `/tags/${created.id}`, { expectedVersion: renamed.version, colour: '#0A6E7C' }, TagResponse).then((r) => r.tag);
      expect(recoloured).toMatchObject({ name: 'Ääni', colour: '#0a6e7c', version: 3 });
      expect(await refused(ctx, 'PATCH', `/tags/${created.id}`, { expectedVersion: 1, name: 'Toinen' })).toEqual([409, 'version-conflict']);
      expect(await refused(ctx, 'PATCH', `/tags/${created.id}`, { expectedVersion: 3, name: 'turvallisuus' })).toEqual([409, 'tag-name-taken']);
      // Its own name in another case is allowed.
      await ok(ctx, 'PATCH', `/tags/${created.id}`, { expectedVersion: 3, name: 'ÄÄNI' }, TagResponse);
      const history = rows<{ summary_code: string }>(ctx, "SELECT summary_code FROM audit_log WHERE entity = 'tag' AND entity_id = ? ORDER BY version_no", created.id);
      expect(history.map((h) => h.summary_code)).toEqual(['create', 'update:name', 'update:colour', 'update:name']);
    } finally {
      stream.close();
    }
  });

  it('tags and untags a task, a note and a project; both are idempotent; untagging and tagging again restores the one link row', async () => {
    const ctx = await setup();
    const budget = await tagNamed(ctx, SEED_TAGS.budget);
    const order = await taskTitled(ctx, SEED_TASKS.order);
    const link = { tagId: budget.id, entity: 'task', entityId: order.id };
    expect((await ok(ctx, 'POST', '/tag-links', link, ItemTagsResponse)).tagIds).toEqual([budget.id]);
    await ok(ctx, 'POST', '/tag-links', link, ItemTagsResponse);
    const [first] = rows<{ id: string }>(ctx, 'SELECT id FROM tag_link WHERE tag_id = ? AND entity_id = ?', budget.id, order.id);
    expect((await ok(ctx, 'DELETE', '/tag-links', link, ItemTagsResponse)).tagIds).toEqual([]);
    await ok(ctx, 'DELETE', '/tag-links', link, ItemTagsResponse);
    await ok(ctx, 'POST', '/tag-links', link, ItemTagsResponse);
    const after = rows<{ id: string; version: number }>(ctx, 'SELECT id, version FROM tag_link WHERE tag_id = ? AND entity_id = ?', budget.id, order.id);
    expect(after).toEqual([{ id: first?.id, version: 3 }]);
    const history = rows<{ action: string }>(ctx, "SELECT action FROM audit_log WHERE entity = 'tag_link' AND entity_id = ? ORDER BY version_no", first?.id);
    expect(history.map((h) => h.action)).toEqual(['create', 'delete', 'restore']);
    // A project and a note can be tagged; the Inbox, a missing task and a task in the trash cannot.
    await ok(ctx, 'POST', '/tag-links', { tagId: budget.id, entity: 'container', entityId: ctx.covec }, ItemTagsResponse);
    const [note] = rows<{ id: string }>(ctx, "SELECT id FROM note WHERE type = 'log' AND deleted_at IS NULL LIMIT 1");
    await ok(ctx, 'POST', '/tag-links', { tagId: budget.id, entity: 'note', entityId: note?.id }, ItemTagsResponse);
    expect((await tagNamed(ctx, SEED_TAGS.budget)).uses).toBe(3);
    expect(await refused(ctx, 'POST', '/tag-links', { tagId: budget.id, entity: 'container', entityId: ctx.inbox })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'POST', '/tag-links', { tagId: budget.id, entity: 'task', entityId: '01KF0E44M0T000000000000ZZZ' })).toEqual([404, 'not-found']);
    const trashed = rows<{ id: string }>(ctx, 'SELECT id FROM task WHERE title = ?', SEED_TASKS.trashed)[0]?.id;
    expect(await refused(ctx, 'POST', '/tag-links', { tagId: budget.id, entity: 'task', entityId: trashed })).toEqual([409, 'deleted']);
    // A tag in the trash cannot be put on anything.
    const old = rows<{ id: string }>(ctx, 'SELECT id FROM tag WHERE name = ?', SEED_TAGS.trashed)[0]?.id;
    expect(await refused(ctx, 'POST', '/tag-links', { tagId: old, entity: 'task', entityId: order.id })).toEqual([409, 'deleted']);
    expect(await refused(ctx, 'POST', '/tag-links', { tagId: budget.id, entity: 'person', entityId: order.id })).toEqual([400, 'invalid-input']);
  });

  it('C5: merging two tags keeps every link once and leaves one tag; the merged tag is in the trash and the invariants hold', async () => {
    const ctx = await setup();
    const urgent = await tagNamed(ctx, SEED_TAGS.urgent);
    const safety = await tagNamed(ctx, SEED_TAGS.safety);
    const install = await taskTitled(ctx, SEED_TASKS.install);
    const waiting = await taskTitled(ctx, SEED_TASKS.waiting);
    const call_ = await taskTitled(ctx, SEED_TASKS.call);
    // `safety` was removed from `call` (its link is in the trash); the merge restores that one row instead of making a second.
    expect(await refused(ctx, 'POST', `/tags/${urgent.id}/merge`, { expectedVersion: urgent.version + 1, intoId: safety.id })).toEqual([409, 'version-conflict']);
    expect(await refused(ctx, 'POST', `/tags/${urgent.id}/merge`, { expectedVersion: urgent.version, intoId: urgent.id })).toEqual([400, 'invalid-input']);
    const merged = await ok(ctx, 'POST', `/tags/${urgent.id}/merge`, { expectedVersion: urgent.version, intoId: safety.id }, TagResponse).then((r) => r.tag);
    expect(merged).toMatchObject({ id: safety.id, uses: 4 });
    const after = await tags(ctx);
    expect(after.tags.map((t) => t.name)).not.toContain(SEED_TAGS.urgent);
    for (const id of [install.id, waiting.id, call_.id, ctx.covec]) expect(await tagIdsOf(ctx, id), id).toEqual([safety.id]);
    // Every link once: no item has two live links of one tag (the UNIQUE index) and none is left on the merged tag.
    expect(rows(ctx, 'SELECT 1 FROM tag_link WHERE tag_id = ? AND deleted_at IS NULL', urgent.id)).toEqual([]);
    expect(rows<{ n: number }>(ctx, 'SELECT count(*) AS n FROM tag_link WHERE tag_id = ? AND deleted_at IS NULL', safety.id)[0]?.n).toBe(4);
    const trash = await ok(ctx, 'GET', '/trash?type=tag', undefined, TrashListResponse);
    expect(trash.items.map((i) => i.title).sort()).toEqual([SEED_TAGS.urgent, SEED_TAGS.trashed].sort());
    const health = await ctx.instance.api('/api/health').then((r) => r.json() as Promise<{ invariants: { ok: boolean } }>);
    expect(health.invariants.ok).toBe(true);
  });

  it('deleting a tag removes the label, not the items: its links go to the trash with it and come back with its restore; a taken name blocks the restore', async () => {
    const ctx = await setup();
    const urgent = await tagNamed(ctx, SEED_TAGS.urgent);
    const install = await taskTitled(ctx, SEED_TASKS.install);
    const deleted = await ok(ctx, 'DELETE', `/tags/${urgent.id}`, { expectedVersion: urgent.version }, TagResponse).then((r) => r.tag);
    expect((await tags(ctx)).links.filter((l) => l.tagId === urgent.id)).toEqual([]);
    // Its three links went to the trash with it, each naming the tag as the cause.
    const liveLinks = () => rows<{ n: number }>(ctx, 'SELECT count(*) AS n FROM tag_link WHERE tag_id = ? AND deleted_at IS NULL', urgent.id)[0]?.n;
    expect(liveLinks()).toBe(0);
    expect(
      rows<{ summary_code: string }>(
        ctx,
        `SELECT a.summary_code FROM audit_log a JOIN tag_link l ON l.id = a.entity_id WHERE l.tag_id = ? AND a.version_no = (SELECT max(version_no) FROM audit_log b WHERE b.entity_id = a.entity_id)`,
        urgent.id,
      ).map((r) => r.summary_code),
    ).toEqual([`delete:with:tag:${urgent.id}`, `delete:with:tag:${urgent.id}`, `delete:with:tag:${urgent.id}`]);
    // The items stay.
    expect((await ok(ctx, 'GET', `/tasks/${install.id}`, undefined, TaskResponse)).task.deletedAt).toBeNull();
    const trash = await ok(ctx, 'GET', '/trash', undefined, TrashListResponse);
    const item = trash.items.find((i) => i.entity === 'tag' && i.id === urgent.id);
    expect(item).toMatchObject({ type: 'tag', title: SEED_TAGS.urgent, deletedWith: null });
    // Its links are never listed on their own.
    expect(trash.items.some((i) => i.entity === 'tag_link')).toBe(false);
    // A new tag takes the name; the restore is refused until it is renamed.
    const twin = await ok(ctx, 'POST', '/tags', { name: SEED_TAGS.urgent }, TagResponse, 201).then((r) => r.tag);
    expect(await refused(ctx, 'POST', `/trash/tag/${urgent.id}/restore`, { expectedVersion: deleted.version })).toEqual([409, 'tag-name-taken']);
    await ok(ctx, 'PATCH', `/tags/${twin.id}`, { expectedVersion: 1, name: 'kiire 2' }, TagResponse);
    await ok(ctx, 'POST', `/trash/tag/${urgent.id}/restore`, { expectedVersion: deleted.version }, { parse: (v: unknown) => v });
    expect((await tagNamed(ctx, SEED_TAGS.urgent)).uses).toBe(3);
    // The link removed before the delete (none for urgent) and the tag in the trash's own link stay where they are.
    expect((await tags(ctx)).links.filter((l) => l.tagId === urgent.id).length).toBe(3);
    expect(liveLinks()).toBe(3);
  });

  it('isolation: a tag of one workspace cannot be read, changed or put on an item of another', async () => {
    const ctx = await setup();
    const urgent = await tagNamed(ctx, SEED_TAGS.urgent);
    const otherTags = TagsResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/tags`)).body);
    expect(otherTags.tags.map((t) => t.id)).not.toContain(urgent.id);
    expect(await refused(ctx, 'PATCH', `/tags/${urgent.id}`, { expectedVersion: urgent.version, name: 'x' }, ctx.other)).toEqual([404, 'not-found']);
    const order = await taskTitled(ctx, SEED_TASKS.order);
    expect(await refused(ctx, 'POST', '/tag-links', { tagId: urgent.id, entity: 'task', entityId: order.id }, ctx.other)).toEqual([404, 'not-found']);
  });
});

describe('`%tag` in capture (T-019 O3; T-012, D-037)', () => {
  const capture = (ctx: Ctx, text: string, expect: CaptureFields, choices = {}) =>
    call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/capture`, { now: NOW, defaultContainerId: null, lines: [{ text, choices, expect }] });
  const fields = (ctx: Ctx, title: string, tagIds: string[]): CaptureFields => ({
    containerId: ctx.inbox,
    title,
    priority: null,
    dueDate: null,
    owner: null,
    waitingOn: null,
    siteId: null,
    tagIds,
  });

  it('a `%` token sets an existing tag by its whole name or a unique prefix; an unknown one adds nothing and stays in the title', async () => {
    const ctx = await setup();
    const urgent = await tagNamed(ctx, SEED_TAGS.urgent);
    const safety = await tagNamed(ctx, SEED_TAGS.safety);
    const r = await capture(ctx, 'Tarkista kaide %KIIRE %turva %kiire', fields(ctx, 'Tarkista kaide', [urgent.id, safety.id]));
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [task] = CaptureResponse.parse(r.body).tasks;
    expect(await tagIdsOf(ctx, task?.id ?? '')).toEqual([urgent.id, safety.id].sort());
    // An unknown `%xyz` keeps its text and adds no tag; nothing is created for it.
    const before = (await tags(ctx)).tags.length;
    const unknown = await capture(ctx, 'Toinen %xyz', fields(ctx, 'Toinen %xyz', []));
    expect(unknown.status, JSON.stringify(unknown.body)).toBe(201);
    expect((await tags(ctx)).tags.length).toBe(before);
    // The server refuses chips that named a tag the line does not resolve to.
    expect((await capture(ctx, 'Kolmas %xyz', fields(ctx, 'Kolmas', [urgent.id]))).body.error).toBe('capture-changed');
  });

  it('an ambiguous `%` prefix blocks the line until a tag is chosen for it', async () => {
    const ctx = await setup();
    const a = await ok(ctx, 'POST', '/tags', { name: 'kiireellinen' }, TagResponse, 201).then((x) => x.tag);
    // `kiire` is a whole name, so `%kiire` is that tag; `%kiir` matches both.
    const blocked = await capture(ctx, 'Tee %kiir', fields(ctx, 'Tee', []));
    expect([blocked.status, blocked.body.error]).toEqual([409, 'capture-unresolved']);
    const chosen = await capture(ctx, 'Tee %kiir', fields(ctx, 'Tee', [a.id]), { tags: { kiir: a.id } });
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(201);
    // The whole name wins over a longer name with that prefix: `%kiire` is `kiire`, not ambiguous.
    const urgent = await tagNamed(ctx, SEED_TAGS.urgent);
    const whole = await capture(ctx, 'Tee taas %kiire', fields(ctx, 'Tee taas', [urgent.id]));
    expect(whole.status, JSON.stringify(whole.body)).toBe(201);
  });
});
