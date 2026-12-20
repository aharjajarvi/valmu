// Custom fields and links over HTTP (task T-023 C1, C3, C4; spec UC33, § 12.5 "API / integration":
// every endpoint with valid and invalid input, optimistic locking, soft delete, audit log, workspace
// isolation; "Feature toggles": disabled → its routes answer "feature disabled", data unchanged).
// The seed (`SEED_CUSTOM_FIELDS`, `SEED_LINKS`) has in each workspace: `Tavi-kortti` (tasks and
// projects, URL template), `Tuvo` (tasks), `Tilausnumero` (projects, areas, notes, meetings), an
// archived field and one in the trash; three links of Covec-linja (a URL, a folder and a file of the
// file root `onedrive`, which is the folder `onedrive` of the data directory and does not exist) and
// one in the trash. Only the first workspace has the feature `custom-fields` on.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  type ApiErrorBody,
  type CustomField,
  CustomFieldResponse,
  CustomFieldsResponse,
  CustomFieldValuesResponse,
  type FeatureKey,
  ResourceLinkResponse,
  ResourceLinksResponse,
  RestoreResponse,
  SearchResponse,
  SetCustomFieldValueResponse,
  TrashListResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  isErrorLine,
  type IsolatedInstance,
  readLogFiles,
  SEED_ATTACHMENTS,
  SEED_CUSTOM_FIELDS,
  SEED_ITEMS,
  SEED_LINKS,
  SEED_TASKS,
  startIsolatedInstance,
  WORKSPACE_NAMES,
} from '@valmu/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/index.ts';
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

const P = '/custom-fields';

async function ok<T>(ctx: Ctx, method: string, p: string, body: unknown, schema: { parse(v: unknown): T }, status = 200, workspace = ctx.w): Promise<T> {
  const r = await call(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  expect(r.status, `${method} ${p}: ${JSON.stringify(r.body)}`).toBe(status);
  return schema.parse(r.body);
}

async function refused(ctx: Ctx, method: string, p: string, body?: unknown, workspace = ctx.w): Promise<[number, string]> {
  const r = await call<ApiErrorBody>(ctx.instance, method, `/api/w/${workspace}${p}`, body);
  return [r.status, r.body.error];
}

const fields = async (ctx: Ctx) => (await ok(ctx, 'GET', `${P}/fields`, undefined, CustomFieldsResponse)).fields;

async function fieldNamed(ctx: Ctx, name: string): Promise<CustomField> {
  const found = (await fields(ctx)).find((f) => f.name === name);
  if (!found) throw new Error(`no field ${name}`);
  return found;
}

function rows<T>(ctx: Ctx, sql: string, ...params: unknown[]): T[] {
  const db = openDatabase(path.join(ctx.instance.dataDir, ctx.dir, 'data.db'), { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}

const idOf = (ctx: Ctx, sql: string, ...params: unknown[]): string => (rows<{ id: string }>(ctx, sql, ...params)[0]?.id ?? '') as string;
const taskId = (ctx: Ctx, title: string) => idOf(ctx, 'SELECT id FROM task WHERE title = ?', title);

const values = async (ctx: Ctx, entity: string, id?: string) =>
  (await ok(ctx, 'GET', `${P}/values?entity=${entity}${id ? `&id=${id}` : ''}`, undefined, CustomFieldValuesResponse)).values;

const put = (ctx: Ctx, body: { fieldId: string; entity: string; entityId: string; value: string; expectedVersion: number | null }) =>
  ok(ctx, 'PUT', `${P}/values`, body, SetCustomFieldValueResponse);

async function setFeatures(ctx: Ctx, workspaceId: string, features: FeatureKey[]) {
  const current = WorkspaceResponse.parse((await call(ctx.instance, 'GET', `/api/w/${workspaceId}/settings`)).body).workspace.settings;
  const res = await call(ctx.instance, 'PATCH', `/api/w/${workspaceId}/settings`, { expectedVersion: current?.version, features });
  expect(res.status).toBe(200);
}

describe('C1: a field appears on the item types it is defined for, and on no other', () => {
  it('a field for tasks takes a value on a task and refuses a project; changing its types hides and shows the values; the archived field takes no new value', async () => {
    const ctx = await setup();
    const created = (await ok(ctx, 'POST', `${P}/fields`, { name: ' Työlupa "Ö" ', appliesTo: ['task'] }, CustomFieldResponse, 201)).field;
    expect(created).toMatchObject({ name: 'Työlupa "Ö"', appliesTo: ['task'], urlTemplate: null, archivedAt: null, uses: 0, version: 1 });
    const install = taskId(ctx, SEED_TASKS.install);
    const v = (await put(ctx, { fieldId: created.id, entity: 'task', entityId: install, value: ' TL-12 ', expectedVersion: null })).value;
    expect(v).toMatchObject({ fieldId: created.id, entity: 'task', entityId: install, value: 'TL-12', version: 1 });
    expect((await values(ctx, 'task', install)).map((x) => x.value)).toContain('TL-12');
    // Not on projects: the server refuses it, and the project's values do not have it.
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: created.id, entity: 'container', entityId: ctx.covec, value: 'x', expectedVersion: null })).toEqual([409, 'custom-field-not-applicable']);
    expect((await values(ctx, 'container', ctx.covec)).map((x) => x.fieldId)).not.toContain(created.id);
    // The Inbox is no item a field appears on.
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: created.id, entity: 'container', entityId: ctx.inbox, value: 'x', expectedVersion: null })).toEqual([409, 'custom-field-not-applicable']);
    // The project's own fields are there: Tavi-kortti and Tilausnumero.
    const tavi = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi);
    const order = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.order);
    expect((await values(ctx, 'container', ctx.covec)).map((x) => [x.fieldId, x.value]).sort()).toEqual(
      [
        [tavi.id, SEED_CUSTOM_FIELDS.taviCovec],
        [order.id, SEED_CUSTOM_FIELDS.orderCovec],
      ].sort(),
    );

    // The field moves to projects only: the task keeps its value but does not show it; back, and it shows again.
    const moved = (await ok(ctx, 'PATCH', `${P}/fields/${created.id}`, { expectedVersion: 1, appliesTo: ['project'] }, CustomFieldResponse)).field;
    expect(moved.uses).toBe(0);
    expect((await values(ctx, 'task', install)).map((x) => x.fieldId)).not.toContain(created.id);
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: created.id, entity: 'task', entityId: install, value: 'TL-13', expectedVersion: 1 })).toEqual([409, 'custom-field-not-applicable']);
    await ok(ctx, 'PATCH', `${P}/fields/${created.id}`, { expectedVersion: moved.version, appliesTo: ['task', 'project'] }, CustomFieldResponse);
    expect((await values(ctx, 'task', install)).find((x) => x.fieldId === created.id)?.value).toBe('TL-12');
    expect((await fieldNamed(ctx, 'Työlupa "Ö"')).appliesTo).toEqual(['project', 'task']);

    // Every live task's values at once (the grid): the seeded values of tasks, and this one.
    const all = await values(ctx, 'task');
    expect(all.map((x) => x.value).sort()).toEqual(['TL-12', SEED_CUSTOM_FIELDS.taviInstall, SEED_CUSTOM_FIELDS.tuvoCall, SEED_CUSTOM_FIELDS.archivedValue].sort());

    // An archived field keeps and shows its values; a new value is refused, clearing is not.
    const archived = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.archived);
    expect(archived.archivedAt).not.toBeNull();
    const kept = (await values(ctx, 'task', install)).find((x) => x.fieldId === archived.id);
    expect(kept?.value).toBe(SEED_CUSTOM_FIELDS.archivedValue);
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: archived.id, entity: 'task', entityId: install, value: 'EV-8', expectedVersion: kept?.version })).toEqual([409, 'custom-field-not-applicable']);
    expect((await put(ctx, { fieldId: archived.id, entity: 'task', entityId: install, value: '', expectedVersion: kept?.version ?? null })).value).toBeNull();
  });

  it('a value: version check, clear to the trash, set again restores its row; each write has its audit row', async () => {
    const ctx = await setup();
    const tuvo = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tuvo);
    const install = taskId(ctx, SEED_TASKS.install);
    // The seeded cleared value is in the trash: a new value restores that row.
    const trashedId = idOf(ctx, 'SELECT id FROM custom_field_value WHERE field_id = ? AND entity_id = ?', tuvo.id, install);
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'TY-2', expectedVersion: 3 })).toEqual([409, 'version-conflict']);
    const back = (await put(ctx, { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'TY-2', expectedVersion: null })).value;
    expect(back?.id).toBe(trashedId);
    expect(back?.value).toBe('TY-2');
    // Another tab read no value: refused, with the current value.
    const stale = await call<ApiErrorBody>(ctx.instance, 'PUT', `/api/w/${ctx.w}${P}/values`, { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'TY-3', expectedVersion: null });
    expect([stale.status, stale.body.error, (stale.body.current as { value: string }).value]).toEqual([409, 'version-conflict', 'TY-2']);
    const changed = (await put(ctx, { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'TY-3', expectedVersion: back?.version ?? 0 })).value;
    expect(changed?.version).toBe((back?.version ?? 0) + 1);
    expect((await put(ctx, { fieldId: tuvo.id, entity: 'task', entityId: install, value: '   ', expectedVersion: changed?.version ?? 0 })).value).toBeNull();
    const audit = rows<{ action: string; changes_json: string }>(ctx, "SELECT action, changes_json FROM audit_log WHERE entity = 'custom_field_value' AND entity_id = ? ORDER BY version_no", trashedId);
    expect(audit.map((a) => a.action)).toEqual(['create', 'delete', 'restore', 'update', 'update', 'delete']);
    // Bad input.
    for (const body of [
      { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'x'.repeat(1001), expectedVersion: null },
      { fieldId: tuvo.id, entity: 'person', entityId: install, value: 'x', expectedVersion: null },
      { fieldId: 'ei-id', entity: 'task', entityId: install, value: 'x', expectedVersion: null },
      { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'x' },
      { fieldId: tuvo.id, entity: 'task', entityId: install, value: 'rivi\u0001', expectedVersion: null },
    ]) {
      expect(await refused(ctx, 'PUT', `${P}/values`, body), JSON.stringify(body)).toEqual([400, 'invalid-input']);
    }
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: tuvo.id, entity: 'task', entityId: ctx.covec, value: 'x', expectedVersion: null })).toEqual([404, 'not-found']);
    const trashedTask = taskId(ctx, SEED_TASKS.trashed);
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: tuvo.id, entity: 'task', entityId: trashedTask, value: 'x', expectedVersion: null })).toEqual([409, 'deleted']);
    expect(await refused(ctx, 'GET', `${P}/values?entity=note`)).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'GET', `${P}/values?entity=person&id=${install}`)).toEqual([400, 'invalid-input']);
  });

  it('Settings: create, a name taken ignoring case, rename, URL template, reorder, archive, delete with the values, restore', async () => {
    const ctx = await setup();
    expect(await refused(ctx, 'POST', `${P}/fields`, { name: 'tavi-KORTTI', appliesTo: ['task'] })).toEqual([409, 'custom-field-name-taken']);
    for (const body of [
      { name: '', appliesTo: ['task'] },
      { name: 'x', appliesTo: [] },
      { name: 'x', appliesTo: ['task', 'task'] },
      { name: 'x', appliesTo: ['person'] },
      { name: 'x', appliesTo: ['task'], urlTemplate: 'https://a.example/' },
      { name: 'x', appliesTo: ['task'], urlTemplate: 'javascript:{value}' },
      { name: 'x', appliesTo: ['task'], extra: 1 },
    ]) {
      expect(await refused(ctx, 'POST', `${P}/fields`, body), JSON.stringify(body)).toEqual([400, 'invalid-input']);
    }
    const f = (await ok(ctx, 'POST', `${P}/fields`, { name: 'IT-pyyntö', appliesTo: ['meeting', 'area'], urlTemplate: 'https://it.example/pyynto?id={value}' }, CustomFieldResponse, 201)).field;
    expect(f.appliesTo).toEqual(['area', 'meeting']);
    expect((await fields(ctx)).map((x) => x.name)).toEqual([SEED_CUSTOM_FIELDS.tavi, SEED_CUSTOM_FIELDS.tuvo, SEED_CUSTOM_FIELDS.order, SEED_CUSTOM_FIELDS.archived, 'IT-pyyntö']);
    // Move first, then after Tuvo.
    const first = (await ok(ctx, 'POST', `${P}/fields/${f.id}/move`, { expectedVersion: 1, afterId: null }, CustomFieldResponse)).field;
    expect((await fields(ctx))[0]?.id).toBe(f.id);
    const tuvo = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tuvo);
    const second = (await ok(ctx, 'POST', `${P}/fields/${f.id}/move`, { expectedVersion: first.version, afterId: tuvo.id }, CustomFieldResponse)).field;
    expect((await fields(ctx)).map((x) => x.name)).toEqual([SEED_CUSTOM_FIELDS.tavi, SEED_CUSTOM_FIELDS.tuvo, 'IT-pyyntö', SEED_CUSTOM_FIELDS.order, SEED_CUSTOM_FIELDS.archived]);
    expect(await refused(ctx, 'PATCH', `${P}/fields/${f.id}`, { expectedVersion: 1, name: 'x' })).toEqual([409, 'version-conflict']);
    expect(await refused(ctx, 'PATCH', `${P}/fields/${f.id}`, { expectedVersion: second.version, name: 'TUVO' })).toEqual([409, 'custom-field-name-taken']);
    const renamed = (await ok(ctx, 'PATCH', `${P}/fields/${f.id}`, { expectedVersion: second.version, name: 'Huoltopyyntö', urlTemplate: null, archived: true }, CustomFieldResponse)).field;
    expect(renamed).toMatchObject({ name: 'Huoltopyyntö', urlTemplate: null });
    expect(renamed.archivedAt).not.toBeNull();
    const unarchived = (await ok(ctx, 'PATCH', `${P}/fields/${f.id}`, { expectedVersion: renamed.version, archived: false }, CustomFieldResponse)).field;
    expect(unarchived.archivedAt).toBeNull();

    // Delete Tavi-kortti: its two live values go along, and come back with its restore.
    const tavi = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi);
    expect(tavi.uses).toBe(2);
    const deleted = (await ok(ctx, 'DELETE', `${P}/fields/${tavi.id}`, { expectedVersion: tavi.version }, CustomFieldResponse)).field;
    expect((await fields(ctx)).map((x) => x.id)).not.toContain(tavi.id);
    expect((await values(ctx, 'container', ctx.covec)).map((x) => x.fieldId)).not.toContain(tavi.id);
    expect(rows(ctx, 'SELECT id FROM custom_field_value WHERE field_id = ? AND deleted_at IS NULL', tavi.id)).toEqual([]);
    const trash = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=custom-field`)).body).items;
    expect(trash.map((i) => i.title).sort()).toEqual([SEED_CUSTOM_FIELDS.tavi, SEED_CUSTOM_FIELDS.trashed].sort());
    // A new field took its name meanwhile: the restore is refused until it is renamed.
    const clash = (await ok(ctx, 'POST', `${P}/fields`, { name: SEED_CUSTOM_FIELDS.tavi, appliesTo: ['task'] }, CustomFieldResponse, 201)).field;
    const restore = () => call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/custom_field/${tavi.id}/restore`, { expectedVersion: deleted.version });
    expect(((await restore()).body as ApiErrorBody).error).toBe('custom-field-name-taken');
    await ok(ctx, 'PATCH', `${P}/fields/${clash.id}`, { expectedVersion: clash.version, name: 'Tavi 2' }, CustomFieldResponse);
    const restored = RestoreResponse.parse((await restore()).body).restored;
    expect(restored.map((r) => r.entity)).toEqual(['custom_field', 'custom_field_value', 'custom_field_value']);
    expect((await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi)).uses).toBe(2);
    expect(await refused(ctx, 'DELETE', `${P}/fields/${tavi.id}`, { expectedVersion: 1 })).toEqual([409, 'version-conflict']);
    const health = await call<{ invariants: { ok: boolean } }>(ctx.instance, 'POST', '/api/invariants/check');
    expect(health.status).toBe(200);
    expect((await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body.invariants.ok).toBe(true);
  });

  it('the feature off: every route answers feature-disabled, and nothing is lost; another workspace never sees these rows', async () => {
    const ctx = await setup();
    const tavi = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi);
    const before = rows(ctx, 'SELECT * FROM custom_field_value ORDER BY id');
    // The "switch off" question counts the live fields (4), values (7) and links (4).
    const counts = (await call<{ rows: Record<string, number> }>(ctx.instance, 'GET', `/api/w/${ctx.w}/feature-rows`)).body;
    expect(counts.rows['custom-fields']).toBe(15);
    await setFeatures(ctx, ctx.w, []);
    for (const [method, p, body] of [
      ['GET', `${P}/fields`, undefined],
      ['POST', `${P}/fields`, { name: 'x', appliesTo: ['task'] }],
      ['GET', `${P}/values?entity=task`, undefined],
      ['PUT', `${P}/values`, { fieldId: tavi.id, entity: 'container', entityId: ctx.covec, value: 'x', expectedVersion: null }],
      ['GET', `${P}/links?owner=container:${ctx.covec}`, undefined],
      ['POST', `${P}/links/${tavi.id}/open`, {}],
    ] as const) {
      expect(await refused(ctx, method, p, body), `${method} ${p}`).toEqual([403, 'feature-disabled']);
    }
    expect(rows(ctx, 'SELECT * FROM custom_field_value ORDER BY id')).toEqual(before);
    // The other workspace has the feature off; on, it has its own seeded fields and none of this one's IDs.
    await setFeatures(ctx, ctx.other, ['custom-fields']);
    const theirs = (await ok(ctx, 'GET', `${P}/fields`, undefined, CustomFieldsResponse, 200, ctx.other)).fields;
    expect(theirs.map((x) => x.id)).not.toContain(tavi.id);
    expect(await refused(ctx, 'PATCH', `${P}/fields/${tavi.id}`, { expectedVersion: 1, name: 'x' }, ctx.other)).toEqual([404, 'not-found']);
    expect(await refused(ctx, 'PUT', `${P}/values`, { fieldId: tavi.id, entity: 'container', entityId: ctx.covec, value: 'x', expectedVersion: null }, ctx.other)).toEqual([404, 'not-found']);
  });
});

describe('links of projects, areas, notes and meetings (UC33)', () => {
  it('create, list in order, change, move, delete and restore; bad targets are refused', async () => {
    const ctx = await setup();
    const owner = `container:${ctx.covec}`;
    const list = async () => (await ok(ctx, 'GET', `${P}/links?owner=${owner}`, undefined, ResourceLinksResponse)).links;
    expect((await list()).map((l) => [l.label, l.kind, l.state])).toEqual([
      [SEED_LINKS.teams, 'url', null],
      [SEED_LINKS.folder, 'folder', 'missing'],
      [SEED_LINKS.file, 'file', 'missing'],
    ]);
    const repo = (
      await ok(ctx, 'POST', `${P}/links`, { owner: { entity: 'container', id: ctx.covec }, label: ' Repo åäö ', target: { kind: 'url', url: 'https://git.example/covec?x=1&y=ä' } }, ResourceLinkResponse, 201)
    ).link;
    expect(repo).toMatchObject({ label: 'Repo åäö', kind: 'url', url: 'https://git.example/covec?x=1&y=ä', fileRoot: null, path: null, state: null });
    const win = (
      await ok(ctx, 'POST', `${P}/links`, { owner: { entity: 'container', id: ctx.covec }, label: 'Kaaviot', target: { kind: 'folder', root: 'onedrive', path: 'Projektit\\Kaaviot' } }, ResourceLinkResponse, 201)
    ).link;
    expect([win.fileRoot, win.path]).toEqual(['onedrive', 'Projektit/Kaaviot']);
    for (const target of [
      { kind: 'url', url: 'javascript:alert(1)' },
      { kind: 'url', url: 'file:///C:/Windows' },
      { kind: 'url', url: 'https://' },
      { kind: 'file', root: 'onedrive', path: '../salaiset.txt' },
      { kind: 'file', root: 'onedrive', path: 'C:\\Windows\\win.ini' },
      { kind: 'file', root: 'onedrive', path: '/etc/passwd' },
      { kind: 'file', root: 'One Drive', path: 'a.txt' },
      { kind: 'folder', url: 'https://a.example/' },
    ]) {
      expect(await refused(ctx, 'POST', `${P}/links`, { owner: { entity: 'container', id: ctx.covec }, label: 'x', target }), JSON.stringify(target)).toEqual([400, 'invalid-input']);
    }
    expect(await refused(ctx, 'POST', `${P}/links`, { owner: { entity: 'container', id: ctx.inbox }, label: 'x', target: { kind: 'url', url: 'https://a.example/' } })).toEqual([404, 'not-found']);
    expect(await refused(ctx, 'POST', `${P}/links`, { owner: { entity: 'task', id: ctx.covec }, label: 'x', target: { kind: 'url', url: 'https://a.example/' } })).toEqual([400, 'invalid-input']);
    expect(await refused(ctx, 'GET', `${P}/links?owner=task:${ctx.covec}`)).toEqual([400, 'invalid-input']);
    const moved = (await ok(ctx, 'POST', `${P}/links/${win.id}/move`, { expectedVersion: 1, afterId: null }, ResourceLinkResponse)).link;
    const changed = (
      await ok(ctx, 'PATCH', `${P}/links/${repo.id}`, { expectedVersion: 1, label: 'Repo', target: { kind: 'file', root: 'onedrive', path: 'Repo/README.md' } }, ResourceLinkResponse)
    ).link;
    expect(changed).toMatchObject({ label: 'Repo', kind: 'file', url: null, fileRoot: 'onedrive', path: 'Repo/README.md', state: 'missing' });
    expect((await list()).map((l) => l.label)).toEqual(['Kaaviot', SEED_LINKS.teams, SEED_LINKS.folder, SEED_LINKS.file, 'Repo']);
    expect(await refused(ctx, 'PATCH', `${P}/links/${repo.id}`, { expectedVersion: 1, label: 'x' })).toEqual([409, 'version-conflict']);
    const gone = (await ok(ctx, 'DELETE', `${P}/links/${win.id}`, { expectedVersion: moved.version }, ResourceLinkResponse)).link;
    expect(gone.deletedAt).not.toBeNull();
    const trash = TrashListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/trash?type=link`)).body).items;
    expect(trash.map((i) => [i.title, i.origin?.title])).toEqual(
      expect.arrayContaining([
        ['Kaaviot', SEED_ITEMS.covec],
        [SEED_LINKS.trashed, SEED_ITEMS.covec],
      ]),
    );
    expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/resource_link/${win.id}/restore`, { expectedVersion: gone.version })).status).toBe(200);
    expect((await list()).map((l) => l.label)).toContain('Kaaviot');
    // A note and a meeting have links too.
    const log = idOf(ctx, "SELECT id FROM note WHERE type = 'log' AND deleted_at IS NULL ORDER BY date DESC LIMIT 1");
    expect((await ok(ctx, 'GET', `${P}/links?owner=note:${log}`, undefined, ResourceLinksResponse)).links.map((l) => l.label)).toEqual([SEED_LINKS.logUrl]);
    const meeting = idOf(ctx, 'SELECT id FROM meeting WHERE deleted_at IS NULL ORDER BY date DESC LIMIT 1');
    await ok(ctx, 'POST', `${P}/links`, { owner: { entity: 'meeting', id: meeting }, label: 'Esitys', target: { kind: 'url', url: 'https://slides.example/1' } }, ResourceLinkResponse, 201);
    expect((await ok(ctx, 'GET', `${P}/links?owner=meeting:${meeting}`, undefined, ResourceLinksResponse)).links.map((l) => l.label)).toEqual(['Esitys']);
  });

  it('C3: a file link resolves after the path of its file root changes on this machine', async () => {
    const ctx = await setup();
    const data = ctx.instance.dataDir;
    const covec = (await ok(ctx, 'GET', `${P}/links?owner=container:${ctx.covec}`, undefined, ResourceLinksResponse)).links;
    const file = covec.find((l) => l.label === SEED_LINKS.file);
    const folder = covec.find((l) => l.label === SEED_LINKS.folder);
    if (!file || !folder) throw new Error('seed: links');
    // The root `onedrive` is the folder `onedrive` of the data directory; the seed does not create it.
    const first = path.join(data, SEED_ATTACHMENTS.root);
    mkdirSync(path.join(first, 'Projektit', 'Covec'), { recursive: true });
    writeFileSync(path.join(first, ...SEED_LINKS.filePath.split('/')), 'avoimet');
    const state = async (id: string) => (await ok(ctx, 'GET', `${P}/links?owner=container:${ctx.covec}`, undefined, ResourceLinksResponse)).links.find((l) => l.id === id)?.state;
    expect([await state(file.id), await state(folder.id)]).toEqual(['ok', 'ok']);
    const open = (id: string) => call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}${P}/links/${id}/open`, {});
    expect((await open(file.id)).status).toBe(200);
    // The OneDrive folder moves: the link is missing until the root's path on this machine is changed.
    const moved = path.join(data, 'OneDrive - Uusi åäö');
    renameSync(first, moved);
    expect([await state(file.id), await state(folder.id)]).toEqual(['missing', 'missing']);
    const missing = await open(file.id);
    expect([missing.status, missing.body.error]).toEqual([409, 'file-missing']);
    expect((await call(ctx.instance, 'PUT', `/api/w/${ctx.w}/file-roots/${SEED_ATTACHMENTS.root}`, { path: moved })).status).toBe(200);
    expect([await state(file.id), await state(folder.id)]).toEqual(['ok', 'ok']);
    expect((await open(file.id)).status).toBe(200);
    expect((await open(folder.id)).status).toBe(200);
    // The stored link did not change: the same root name and relative path.
    expect(rows(ctx, 'SELECT file_root, path, version FROM resource_link WHERE id = ?', file.id)).toEqual([{ file_root: 'onedrive', path: SEED_LINKS.filePath, version: 1 }]);
    const opened = ctx.instance.log.filter((l) => l.text.includes('"open file"')).map((l) => JSON.parse(l.text) as Record<string, unknown>);
    expect(opened.map((l) => [l['opener'], l['link']])).toEqual([
      ['log', file.id],
      ['log', file.id],
      ['log', folder.id],
    ]);
  });

  it('C4: the route that opens a file takes the ID of a stored link only, never a path from the request (trap T1)', async () => {
    const ctx = await setup();
    const data = ctx.instance.dataDir;
    const root = path.join(data, SEED_ATTACHMENTS.root);
    mkdirSync(path.join(root, 'Projektit', 'Covec'), { recursive: true });
    writeFileSync(path.join(root, ...SEED_LINKS.filePath.split('/')), 'avoimet');
    writeFileSync(path.join(root, 'ohjelma.exe'), 'MZ ohjelma');
    // A file outside every root, which the attempts below name.
    const secret = path.join(data, 'salainen tiedosto.txt');
    writeFileSync(secret, 'salainen');
    const links = (await ok(ctx, 'GET', `${P}/links?owner=container:${ctx.covec}`, undefined, ResourceLinksResponse)).links;
    const file = links.find((l) => l.label === SEED_LINKS.file);
    const url = links.find((l) => l.label === SEED_LINKS.teams);
    if (!file || !url) throw new Error('seed: links');
    const base = `/api/w/${ctx.w}${P}/links`;
    const attempt = async (p: string, body?: unknown): Promise<[number, string]> => {
      const r = await call<ApiErrorBody>(ctx.instance, 'POST', p, body);
      return [r.status, r.body.error];
    };
    // A path in the body, beside a valid ID or alone.
    expect(await attempt(`${base}/${file.id}/open`, { path: secret })).toEqual([400, 'invalid-input']);
    expect(await attempt(`${base}/${file.id}/open`, { root: 'onedrive', path: '../salainen tiedosto.txt' })).toEqual([400, 'invalid-input']);
    expect(await attempt(`${base}/${file.id}/open`, 'salainen tiedosto.txt')).toEqual([400, 'invalid-input']);
    // A path in the query string.
    expect(await attempt(`${base}/${file.id}/open?path=${encodeURIComponent(secret)}`, {})).toEqual([400, 'invalid-input']);
    // A path in place of the ID.
    expect(await attempt(`${base}/${encodeURIComponent(secret)}/open`, {})).toEqual([400, 'invalid-input']);
    expect(await attempt(`${base}/${encodeURIComponent('..\\..\\salainen tiedosto.txt')}/open`, {})).toEqual([400, 'invalid-input']);
    // An ID that is no link: a field's ID, and an attachment's.
    const tavi = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi);
    expect(await attempt(`${base}/${tavi.id}/open`, {})).toEqual([404, 'not-found']);
    // The ID of a link of another workspace (its own file root points at the same folder).
    await setFeatures(ctx, ctx.other, ['custom-fields']);
    const otherTree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/tree`)).body);
    const otherCovec = otherTree.items.find((i) => i.name === SEED_ITEMS.covec)?.id;
    const theirs = (await ok(ctx, 'GET', `${P}/links?owner=container:${otherCovec}`, undefined, ResourceLinksResponse, 200, ctx.other)).links.find((l) => l.label === SEED_LINKS.file);
    if (!theirs) throw new Error('seed: other workspace link');
    expect(theirs.id).not.toBe(file.id);
    expect(await attempt(`${base}/${theirs.id}/open`, {})).toEqual([404, 'not-found']);
    // A URL link is opened by the browser; a program is never opened.
    expect(await attempt(`${base}/${url.id}/open`, {})).toEqual([400, 'invalid-input']);
    const program = (
      await ok(ctx, 'POST', `${P}/links`, { owner: { entity: 'container', id: ctx.covec }, label: 'Ohjelma', target: { kind: 'file', root: 'onedrive', path: 'ohjelma.exe' } }, ResourceLinkResponse, 201)
    ).link;
    expect(await attempt(`${base}/${program.id}/open`, {})).toEqual([409, 'file-not-openable']);
    // Nothing was opened by any of these; the stored link opens, without a body and with `{}`.
    const opened = () => ctx.instance.log.filter((l) => l.text.includes('"open file"')).map((l) => JSON.parse(l.text) as Record<string, unknown>);
    expect(opened()).toEqual([]);
    expect(await attempt(`${base}/${file.id}/open`)).toEqual([200, undefined as unknown as string]);
    expect(await attempt(`${base}/${file.id}/open`, {})).toEqual([200, undefined as unknown as string]);
    expect(opened().map((l) => [l['opener'], l['link']])).toEqual([
      ['log', file.id],
      ['log', file.id],
    ]);
    // No log line names the user's files or folders: the open lines name the link ID only. (A request
    // line holds the URL path the client sent, which here is the attempt itself.)
    const notRequest = (l: string) => !l.includes('"msg":"request"');
    const text = [...ctx.instance.log.map((l) => l.text), ...Object.values(readLogFiles(data)).flatMap((f) => f.split('\n'))].filter(notRequest).join('\n');
    for (const s of ['salainen', 'avoimet', 'Projektit', root]) expect(text, s).not.toContain(s);
  });
});

describe('search: custom field values are indexed (D-053, spec UC33 "searched")', () => {
  it('a value finds its item; a cleared value, a deleted field, an item in the trash and the feature off find nothing; an item is listed once', async () => {
    const ctx = await setup();
    const search = async (q: string, extra = '') => SearchResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/search?q=${encodeURIComponent(q)}${extra}`)).body).results;
    const project = await search(SEED_CUSTOM_FIELDS.taviCovec);
    expect(project.map((r) => [r.type, r.entity, r.id, r.title])).toEqual([['project', 'container', ctx.covec, SEED_ITEMS.covec]]);
    expect(project[0]?.snippet.some((s) => s.mark && s.text.includes('NK'))).toBe(true);
    expect((await search('PO-2026-002')).map((r) => r.type)).toEqual(['log']);
    expect((await search('PO-2026-003')).map((r) => r.type)).toEqual(['meeting']);
    const install = taskId(ctx, SEED_TASKS.install);
    expect((await search('4711')).map((r) => [r.type, r.id])).toEqual([['task', install]]);
    expect(await search('4711', '&types=project')).toEqual([]);
    // An item found by its title and by its value is listed once.
    const tavi = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi);
    const current = (await values(ctx, 'task', install)).find((v) => v.fieldId === tavi.id);
    await put(ctx, { fieldId: tavi.id, entity: 'task', entityId: install, value: 'Asennus 4711', expectedVersion: current?.version ?? null });
    expect((await search('asennus')).filter((r) => r.id === install)).toHaveLength(1);
    // The cleared value (seeded) and the value of the field in the trash are not found.
    expect(await search('TY-1')).toEqual([]);
    expect(await search('X-1')).toEqual([]);
    // A field in the trash: its values are not found; restored, they are.
    const deleted = (await ok(ctx, 'DELETE', `${P}/fields/${tavi.id}`, { expectedVersion: tavi.version }, CustomFieldResponse)).field;
    expect(await search(SEED_CUSTOM_FIELDS.taviCovec)).toEqual([]);
    await call(ctx.instance, 'POST', `/api/w/${ctx.w}/trash/custom_field/${tavi.id}/restore`, { expectedVersion: deleted.version });
    expect((await search(SEED_CUSTOM_FIELDS.taviCovec)).map((r) => r.id)).toEqual([ctx.covec]);
    // A type taken from the field hides the value from search too.
    const restored = await fieldNamed(ctx, SEED_CUSTOM_FIELDS.tavi);
    await ok(ctx, 'PATCH', `${P}/fields/${tavi.id}`, { expectedVersion: restored.version, appliesTo: ['task'] }, CustomFieldResponse);
    expect(await search(SEED_CUSTOM_FIELDS.taviCovec)).toEqual([]);
    // The value of a task in the trash is found only with the trash.
    const phone = taskId(ctx, SEED_TASKS.call);
    expect((await search('tuvo.example')).map((r) => r.id)).toEqual([phone]);
    const task = rows<{ version: number }>(ctx, 'SELECT version FROM task WHERE id = ?', phone)[0];
    expect((await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/tasks/${phone}`, { expectedVersion: task?.version })).status).toBe(200);
    expect(await search('tuvo.example')).toEqual([]);
    expect((await search('tuvo.example', '&trash=include')).map((r) => [r.id, r.deleted])).toEqual([[phone, true]]);
    await setFeatures(ctx, ctx.w, ['meetings']);
    expect(await search('tuvo.example', '&trash=include')).toEqual([]);
    expect(await search('PO-2026-003')).toEqual([]);
    await setFeatures(ctx, ctx.w, ['custom-fields']);
    // The meeting's value needs the feature `meetings` too.
    expect(await search('PO-2026-003')).toEqual([]);
    const health = await call(ctx.instance, 'POST', '/api/invariants/check');
    expect(health.status).toBe(200);
    expect((await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body.invariants.ok).toBe(true);
  });
});
