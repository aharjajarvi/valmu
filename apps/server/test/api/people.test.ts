// People and organizations over HTTP (task T-014 C1, C3, C4; spec UC13, § 5 `Organization ─<
// Person`, `Task.owner_person_id`, `WaitingOn`: "the task owner is unchanged. 'My tasks' = owner is
// me and not waiting; 'Waiting on others' = status waiting"; § 12.5 "API / integration": every
// endpoint with valid and invalid input, optimistic locking, soft delete, audit log, workspace
// isolation). The instance is seeded: SEED_PEOPLE, SEED_ORGANIZATIONS and SEED_TASKS.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type ApiErrorBody,
  MeResponse,
  OrganizationResponse,
  PeopleResponse,
  type Person,
  PersonResponse,
  PersonTasksResponse,
  type Task,
  TaskListResponse,
  TaskResponse,
  TreeResponse,
  WorkspaceListResponse,
  WorkspaceResponse,
} from '@valmu/schema';
import {
  DEFAULT_TEST_CLOCK,
  dumpDatabaseFile,
  isErrorLine,
  type IsolatedInstance,
  openEventStream,
  SEED_ORGANIZATIONS,
  SEED_PEOPLE,
  SEED_TASKS,
  seedDataDirectory,
  startIsolatedInstance,
} from '@valmu/testkit';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { call } from './helpers/json.ts';

const instances: IsolatedInstance[] = [];
const temps: string[] = [];

afterEach(async () => {
  for (const i of instances.splice(0)) {
    expect(i.log.filter(isErrorLine), 'server error lines').toEqual([]);
    await i.stop();
  }
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function start(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<IsolatedInstance> {
  const instance = await startIsolatedInstance({ workspaces: 2, ...options });
  instances.push(instance);
  return instance;
}

async function stop(instance: IsolatedInstance): Promise<void> {
  await instance.stop();
  instances.splice(instances.indexOf(instance), 1);
}

interface Ctx {
  instance: IsolatedInstance;
  w: string;
  other: string;
}

async function setup(options: Parameters<typeof startIsolatedInstance>[0] = {}): Promise<Ctx> {
  const instance = await start(options);
  const list = WorkspaceListResponse.parse((await call(instance, 'GET', '/api/workspaces')).body).workspaces;
  const [w, other] = list.map((x) => x.id);
  if (!w || !other) throw new Error('workspaces');
  return { instance, w, other };
}

async function people(ctx: Ctx, w = ctx.w): Promise<PeopleResponse> {
  const res = await call(ctx.instance, 'GET', `/api/w/${w}/people`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return PeopleResponse.parse(res.body);
}

async function personNamed(ctx: Ctx, name: string, w = ctx.w): Promise<Person> {
  const found = (await people(ctx, w)).people.find((p) => p.name === name);
  if (!found) throw new Error(`no person ${name}`);
  return found;
}

async function organizationId(ctx: Ctx, name: string): Promise<string> {
  const found = (await people(ctx)).organizations.find((o) => o.name === name);
  if (!found) throw new Error(`no organization ${name}`);
  return found.id;
}

async function createPerson(ctx: Ctx, body: Record<string, unknown>): Promise<Person> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/people`, body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return PersonResponse.parse(res.body).person;
}

async function task(ctx: Ctx, title: string): Promise<Task> {
  const tree = TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body);
  for (const containerId of [tree.inbox.id, ...tree.items.map((i) => i.id)]) {
    const { tasks } = TaskListResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tasks?containerId=${containerId}`)).body);
    const found = tasks.find((t) => t.title === title);
    if (found) return found;
  }
  throw new Error(`no task ${title}`);
}

async function inbox(ctx: Ctx): Promise<string> {
  return TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/tree`)).body).inbox.id;
}

async function createTask(ctx: Ctx, body: Record<string, unknown>): Promise<Task> {
  const res = await call(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, { containerId: await inbox(ctx), ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return TaskResponse.parse(res.body).task;
}

async function patchTask(ctx: Ctx, t: Task, body: Record<string, unknown>): Promise<Task> {
  const res = await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/tasks/${t.id}`, { expectedVersion: t.version, ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TaskResponse.parse(res.body).task;
}

async function query(ctx: Ctx, name: 'my-tasks' | 'waiting-tasks'): Promise<Task[]> {
  const res = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/${name}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return TaskListResponse.parse(res.body).tasks;
}

const file = (ctx: Ctx, w = ctx.w) => path.join(ctx.instance.dataDir, w, 'data.db');
const titles = (tasks: Task[]) => tasks.map((t) => t.title);

/** The audit-log rows of one item, oldest first. */
function history(ctx: Ctx, id: string): { action: string; changes: Record<string, { old: unknown; new: unknown }> }[] {
  const db = new Database(file(ctx), { readonly: true });
  try {
    return (db.prepare('SELECT action, changes_json FROM audit_log WHERE entity_id = ? ORDER BY version_no').all(id) as { action: string; changes_json: string }[]).map(
      (r) => ({ action: r.action, changes: JSON.parse(r.changes_json) as Record<string, { old: unknown; new: unknown }> }),
    );
  } finally {
    db.close();
  }
}

describe('C1: a person is created with and without an organization', () => {
  it('creates a person in an organization and one without; both are listed, stored, audit-logged and announced', async () => {
    const ctx = await setup();
    const events = await openEventStream(ctx.instance);
    try {
      const supplier = await organizationId(ctx, SEED_ORGANIZATIONS.supplier);
      const withOrg = await createPerson(ctx, {
        name: '  Uusi "Ö" Henkilö 🧰  ',
        organizationId: supplier,
        role: 'Huoltomies',
        phone: '+358 50 111 2222',
        email: 'uusi@example.com',
        notes: 'Rivi 1\nRivi 2',
      });
      expect(withOrg).toMatchObject({
        name: 'Uusi "Ö" Henkilö 🧰',
        organizationId: supplier,
        role: 'Huoltomies',
        phone: '+358 50 111 2222',
        email: 'uusi@example.com',
        notes: 'Rivi 1\nRivi 2',
        userId: null,
        version: 1,
        deletedAt: null,
      });
      const event = await events.next((e) => e.entity === 'person');
      expect(event).toMatchObject({ entity: 'person', ids: [withOrg.id], op: 'create', workspaceId: ctx.w });

      const alone = await createPerson(ctx, { name: 'Yksin', role: '', phone: '', email: '', notes: '   ' });
      expect(alone).toMatchObject({ name: 'Yksin', organizationId: null, role: null, phone: null, email: null, notes: null });

      const list = await people(ctx);
      expect(list.people.map((p) => p.name)).toEqual(expect.arrayContaining([withOrg.name, 'Yksin', SEED_PEOPLE.me, SEED_PEOPLE.trashed]));
      // Every person is listed, those in the trash too (a task may still name one), sorted by name.
      const names = list.people.map((p) => p.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'fi')));
      expect(list.people.find((p) => p.name === SEED_PEOPLE.trashed)?.deletedAt).not.toBeNull();
      expect(list.organizations.find((o) => o.name === SEED_ORGANIZATIONS.trashed)?.deletedAt).not.toBeNull();

      expect(history(ctx, withOrg.id)).toEqual([
        {
          action: 'create',
          changes: expect.objectContaining({ name: { old: null, new: withOrg.name }, organization_id: { old: null, new: supplier } }),
        },
      ]);
      const get = await call(ctx.instance, 'GET', `/api/w/${ctx.w}/people/${alone.id}`);
      expect(PersonResponse.parse(get.body).person).toEqual(alone);
    } finally {
      events.close();
    }
  });

  it('refuses invalid input, an unknown organization and one in the trash, and writes nothing', async () => {
    const ctx = await setup();
    const before = dumpDatabaseFile(file(ctx));
    const trashedOrg = await organizationId(ctx, SEED_ORGANIZATIONS.trashed);
    const cases: [Record<string, unknown>, number, ApiErrorBody['error']][] = [
      [{}, 400, 'invalid-input'],
      [{ name: '   ' }, 400, 'invalid-input'],
      [{ name: 'x'.repeat(201) }, 400, 'invalid-input'],
      [{ name: 'Rivi\nrivi' }, 400, 'invalid-input'],
      [{ name: 'A', email: 'ei-osoite' }, 400, 'invalid-input'],
      [{ name: 'A', phone: '1'.repeat(51) }, 400, 'invalid-input'],
      [{ name: 'A', userId: 'U1' }, 400, 'invalid-input'],
      [{ name: 'A', organizationId: 'not-an-id' }, 400, 'invalid-input'],
      [{ name: 'A', organizationId: '01KF0E44M0ZZZZZZZZZZZZZZZZ' }, 404, 'not-found'],
      [{ name: 'A', organizationId: trashedOrg }, 409, 'deleted'],
    ];
    for (const [body, status, error] of cases) {
      const res = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/people`, body);
      expect([JSON.stringify(body), res.status, res.body.error]).toEqual([JSON.stringify(body), status, error]);
    }
    const orgCases: [Record<string, unknown>, number][] = [
      [{ name: '' }, 400],
      [{ name: 'A', kind: 'customer' }, 400],
      [{ name: 'A', extra: 1 }, 400],
    ];
    for (const [body, status] of orgCases) expect((await call(ctx.instance, 'POST', `/api/w/${ctx.w}/organizations`, body)).status).toBe(status);
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);
  });

  it('edits a person and an organization with optimistic locking; a stale version is refused with the current row', async () => {
    const ctx = await setup();
    const person = await personNamed(ctx, SEED_PEOPLE.loner);
    const contractor = await organizationId(ctx, SEED_ORGANIZATIONS.contractor);
    const res = await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/people/${person.id}`, { expectedVersion: person.version, organizationId: contractor, notes: '', role: 'Työnjohtaja' });
    const updated = PersonResponse.parse(res.body).person;
    expect(updated).toMatchObject({ organizationId: contractor, notes: null, role: 'Työnjohtaja', version: person.version + 1 });
    const stale = await call<ApiErrorBody>(ctx.instance, 'PATCH', `/api/w/${ctx.w}/people/${person.id}`, { expectedVersion: person.version, name: 'Vanha' });
    expect([stale.status, stale.body.error]).toEqual([409, 'version-conflict']);
    expect(stale.body.current).toMatchObject({ id: person.id, version: updated.version });
    expect((await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/people/${person.id}`, { expectedVersion: updated.version })).status).toBe(400);

    const org = (await people(ctx)).organizations.find((o) => o.name === SEED_ORGANIZATIONS.team);
    if (!org) throw new Error('team');
    const renamed = await call(ctx.instance, 'PATCH', `/api/w/${ctx.w}/organizations/${org.id}`, { expectedVersion: org.version, name: 'IT-tiimi', kind: null });
    expect(OrganizationResponse.parse(renamed.body).organization).toMatchObject({ name: 'IT-tiimi', kind: null, version: org.version + 1 });
  });

  it('moves a person and an organization to the trash; the person of a user is refused (person-is-user); the people keep their organization', async () => {
    const ctx = await setup();
    const list = await people(ctx);
    const me = list.people.find((p) => p.id === list.mePersonId);
    expect(me).toMatchObject({ name: SEED_PEOPLE.me, deletedAt: null });
    if (!me) throw new Error('me');
    const refused = await call<ApiErrorBody>(ctx.instance, 'DELETE', `/api/w/${ctx.w}/people/${me.id}`, { expectedVersion: me.version });
    expect([refused.status, refused.body.error]).toEqual([409, 'person-is-user']);
    const colleague = await personNamed(ctx, SEED_PEOPLE.colleague);
    expect((await call<ApiErrorBody>(ctx.instance, 'DELETE', `/api/w/${ctx.w}/people/${colleague.id}`, { expectedVersion: colleague.version })).body.error).toBe('person-is-user');

    const loner = await personNamed(ctx, SEED_PEOPLE.loner);
    const deleted = await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/people/${loner.id}`, { expectedVersion: loner.version });
    expect(PersonResponse.parse(deleted.body).person.deletedAt).not.toBeNull();
    expect(history(ctx, loner.id).at(-1)?.action).toBe('delete');

    const supplierId = await organizationId(ctx, SEED_ORGANIZATIONS.supplier);
    const supplier = (await people(ctx)).organizations.find((o) => o.id === supplierId);
    if (!supplier) throw new Error('supplier');
    const gone = await call(ctx.instance, 'DELETE', `/api/w/${ctx.w}/organizations/${supplier.id}`, { expectedVersion: supplier.version });
    expect(OrganizationResponse.parse(gone.body).organization.deletedAt).not.toBeNull();
    expect((await personNamed(ctx, SEED_PEOPLE.supplierContact)).organizationId).toBe(supplier.id);
    // A person cannot be put into an organization in the trash.
    const alone = await personNamed(ctx, SEED_PEOPLE.contractorContact);
    const into = await call<ApiErrorBody>(ctx.instance, 'PATCH', `/api/w/${ctx.w}/people/${alone.id}`, { expectedVersion: alone.version, organizationId: supplier.id });
    expect([into.status, into.body.error]).toEqual([409, 'deleted']);
  });

  it('workspace isolation: a person or organization of one workspace is not found in another, also as a task owner or waiting target', async () => {
    const ctx = await setup();
    const mine = await personNamed(ctx, SEED_PEOPLE.supplierContact);
    const theirs = await personNamed(ctx, SEED_PEOPLE.supplierContact, ctx.other);
    expect(theirs.id).not.toBe(mine.id);
    expect((await call(ctx.instance, 'GET', `/api/w/${ctx.other}/people/${mine.id}`)).status).toBe(404);
    expect((await call(ctx.instance, 'PATCH', `/api/w/${ctx.other}/people/${mine.id}`, { expectedVersion: 1, name: 'X' })).status).toBe(404);
    const containerId = await inbox(ctx);
    for (const body of [{ ownerPersonId: theirs.id }, { waitingOn: { personId: theirs.id } }]) {
      const res = await call<ApiErrorBody>(ctx.instance, 'POST', `/api/w/${ctx.w}/tasks`, { containerId, title: 'Väärä tila', ...body });
      expect([res.status, res.body.error]).toEqual([404, 'not-found']);
    }
  });
});

describe('the person of a user ("me", spec § 5)', () => {
  it('a new workspace gets the person of the user who creates it, named after the user, with its create row', async () => {
    const ctx = await setup();
    const me = MeResponse.parse((await call(ctx.instance, 'GET', '/api/me')).body).user;
    const created = await call(ctx.instance, 'POST', '/api/workspaces', { name: 'Uusi tila' });
    const w = WorkspaceResponse.parse(created.body).workspace.id;
    const list = await people(ctx, w);
    expect(list.people).toEqual([expect.objectContaining({ name: me.name, userId: me.id, version: 1 })]);
    expect(list.mePersonId).toBe(list.people[0]?.id);
    const t = await call(ctx.instance, 'POST', `/api/w/${w}/tasks`, { containerId: TreeResponse.parse((await call(ctx.instance, 'GET', `/api/w/${w}/tree`)).body).inbox.id, title: 'Eka' });
    expect(TaskResponse.parse(t.body).task.ownerPersonId).toBe(list.mePersonId);
  });

  it('a start gives the local user its person in a workspace that has none, through the write path', async () => {
    const ctx = await setup({
      beforeStart: (dataDir) => {
        // Damage: the owner's person of every workspace is gone, as in a file made before T-014's seed.
        for (const dir of readdirSync(dataDir, { withFileTypes: true })) {
          if (!dir.isDirectory()) continue;
          const db = new Database(path.join(dataDir, dir.name, 'data.db'));
          try {
            const id = db.prepare("SELECT id FROM person WHERE name = ? AND user_id IS NOT NULL").pluck().get(SEED_PEOPLE.me) as string;
            db.prepare('UPDATE task SET owner_person_id = NULL WHERE owner_person_id = ?').run(id);
            // T-017: and from the attendees of the seeded meetings and series (invariant `meeting-attendees`).
            db.prepare('UPDATE meeting SET attendee_ids_json = (SELECT json_group_array(value) FROM json_each(attendee_ids_json) WHERE value <> ?)').run(id);
            db.prepare('UPDATE meeting_series SET default_attendee_ids_json = (SELECT json_group_array(value) FROM json_each(default_attendee_ids_json) WHERE value <> ?)').run(id);
            db.prepare('DELETE FROM audit_log WHERE entity_id = ?').run(id);
            db.prepare('DELETE FROM person WHERE id = ?').run(id);
          } finally {
            db.close();
          }
        }
      },
    });
    const me = MeResponse.parse((await call(ctx.instance, 'GET', '/api/me')).body).user;
    const list = await people(ctx);
    const person = list.people.find((p) => p.userId === me.id);
    expect(person).toMatchObject({ name: me.name, version: 1 });
    expect(list.mePersonId).toBe(person?.id);
    expect(history(ctx, person?.id ?? '')).toEqual([expect.objectContaining({ action: 'create' })]);
    expect(ctx.instance.log.some((l) => l.text.includes('"msg":"person of the local user created"'))).toBe(true);
    const health = (await call<{ invariants: { ok: boolean } }>(ctx.instance, 'GET', '/api/health')).body;
    expect(health.invariants.ok).toBe(true);
  });

  it('registration maps the person of an unknown user to the local user, and unlinks a second one (no two people share a user)', async () => {
    const source = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
    temps.push(source);
    const seeded = seedDataDirectory(source, { seed: 7, clock: DEFAULT_TEST_CLOCK, workspaces: 1 });
    const w = seeded.workspaces[0];
    if (!w) throw new Error('seed');
    // Another seed has other user IDs: both linked people of the copied file name users unknown here.
    const ctx = await setup();
    const copy = (from: string, to: string) => {
      mkdirSync(to);
      for (const e of readdirSync(from, { withFileTypes: true })) {
        if (e.isDirectory()) copy(path.join(from, e.name), path.join(to, e.name));
        else copyFileSync(path.join(from, e.name), path.join(to, e.name));
      }
    };
    copy(path.join(source, w.dir), path.join(ctx.instance.dataDir, 'tuotu'));
    const registered = await call(ctx.instance, 'POST', '/api/workspaces/register', { dir: 'tuotu' });
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const me = MeResponse.parse((await call(ctx.instance, 'GET', '/api/me')).body).user;
    const list = await people(ctx, w.id);
    // The oldest linked person (the other seed's owner) is now the local user's; the second user's is unlinked.
    expect(list.people.filter((p) => p.userId !== null)).toEqual([expect.objectContaining({ name: SEED_PEOPLE.me, userId: me.id })]);
    expect(list.people.find((p) => p.name === SEED_PEOPLE.colleague)?.userId).toBeNull();
    expect(list.mePersonId).not.toBeNull();
  });
});

describe('C3: setting a task to wait on a person keeps the owner of the task and records the date', () => {
  it('waitingOn a person makes the task waiting, keeps the owner, records the time; another status clears who and when', async () => {
    const ctx = await setup();
    const list = await people(ctx);
    const contact = await personNamed(ctx, SEED_PEOPLE.contractorContact);
    const t = await task(ctx, SEED_TASKS.order);
    expect(t).toMatchObject({ status: 'doing', ownerPersonId: list.mePersonId, waitingSince: null });

    const waiting = await patchTask(ctx, t, { waitingOn: { personId: contact.id } });
    expect(waiting).toMatchObject({
      status: 'waiting',
      ownerPersonId: list.mePersonId,
      waitingPersonId: contact.id,
      waitingOrganizationId: null,
      waitingSince: DEFAULT_TEST_CLOCK,
    });
    expect(history(ctx, t.id).at(-1)?.changes).toEqual({
      status: { old: 'doing', new: 'waiting' },
      waiting_person_id: { old: null, new: contact.id },
      waiting_since: { old: null, new: DEFAULT_TEST_CLOCK },
    });

    // Another one to wait on: the time it has waited is kept; an organization replaces the person.
    const contractor = await organizationId(ctx, SEED_ORGANIZATIONS.contractor);
    const org = await patchTask(ctx, waiting, { waitingOn: { organizationId: contractor } });
    expect(org).toMatchObject({ status: 'waiting', waitingPersonId: null, waitingOrganizationId: contractor, waitingSince: DEFAULT_TEST_CLOCK, ownerPersonId: list.mePersonId });
    // `null` clears who; the task still waits.
    const nobody = await patchTask(ctx, org, { waitingOn: null });
    expect(nobody).toMatchObject({ status: 'waiting', waitingPersonId: null, waitingOrganizationId: null, waitingSince: DEFAULT_TEST_CLOCK });
    // Back to doing: who and since are cleared.
    const back = await patchTask(ctx, await patchTask(ctx, nobody, { waitingOn: { personId: contact.id } }), { status: 'doing' });
    expect(back).toMatchObject({ status: 'doing', waitingPersonId: null, waitingSince: null, ownerPersonId: list.mePersonId });

    // The person's page lists the tasks that wait on the person and those the person owns.
    const again = await patchTask(ctx, back, { waitingOn: { personId: contact.id } });
    const linked = PersonTasksResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/people/${contact.id}/tasks`)).body);
    expect(titles(linked.waitingOn)).toEqual([SEED_TASKS.order]);
    expect(linked.owned).toEqual([]);
    const supplier = await personNamed(ctx, SEED_PEOPLE.supplierContact);
    const theirs = PersonTasksResponse.parse((await call(ctx.instance, 'GET', `/api/w/${ctx.w}/people/${supplier.id}/tasks`)).body);
    expect(titles(theirs.owned)).toEqual([SEED_TASKS.backups]);
    expect(titles(theirs.waitingOn)).toEqual([SEED_TASKS.waiting]);
    expect(again.status).toBe('waiting');
  });

  it('changing the owner leaves who the task waits on alone; a new task takes "me", or the owner and waiting-on it is given', async () => {
    const ctx = await setup();
    const list = await people(ctx);
    const supplier = await personNamed(ctx, SEED_PEOPLE.supplierContact);
    const contact = await personNamed(ctx, SEED_PEOPLE.contractorContact);
    const waiting = await task(ctx, SEED_TASKS.waiting);
    const owned = await patchTask(ctx, waiting, { ownerPersonId: contact.id });
    expect(owned).toMatchObject({ ownerPersonId: contact.id, status: 'waiting', waitingPersonId: supplier.id, waitingSince: waiting.waitingSince });
    expect(await patchTask(ctx, owned, { ownerPersonId: null })).toMatchObject({ ownerPersonId: null, waitingPersonId: supplier.id });

    expect(await createTask(ctx, { title: 'Oletus' })).toMatchObject({ ownerPersonId: list.mePersonId, status: 'todo', waitingSince: null });
    expect(await createTask(ctx, { title: 'Ei omistajaa', ownerPersonId: null })).toMatchObject({ ownerPersonId: null });
    expect(await createTask(ctx, { title: 'Odottaa heti', ownerPersonId: supplier.id, waitingOn: { personId: contact.id } })).toMatchObject({
      ownerPersonId: supplier.id,
      status: 'waiting',
      waitingPersonId: contact.id,
      waitingSince: DEFAULT_TEST_CLOCK,
    });
    expect(await createTask(ctx, { title: 'Odottaa ilman ketään', status: 'waiting' })).toMatchObject({ status: 'waiting', waitingPersonId: null, waitingSince: DEFAULT_TEST_CLOCK });
  });

  it('refuses a waiting target with another status, a person in the trash, and an unknown one; nothing is written', async () => {
    const ctx = await setup();
    const t = await task(ctx, SEED_TASKS.call);
    const trashed = await personNamed(ctx, SEED_PEOPLE.trashed);
    const contact = await personNamed(ctx, SEED_PEOPLE.contractorContact);
    const before = dumpDatabaseFile(file(ctx));
    const cases: [Record<string, unknown>, number, ApiErrorBody['error']][] = [
      [{ status: 'todo', waitingOn: { personId: contact.id } }, 400, 'invalid-input'],
      [{ waitingOn: { personId: contact.id, organizationId: contact.id } }, 400, 'invalid-input'],
      [{ waitingOn: { personId: trashed.id } }, 409, 'deleted'],
      [{ ownerPersonId: trashed.id }, 409, 'deleted'],
      [{ waitingOn: { organizationId: contact.id } }, 404, 'not-found'],
      [{ ownerPersonId: '01KF0E44M0ZZZZZZZZZZZZZZZZ' }, 404, 'not-found'],
    ];
    for (const [body, status, error] of cases) {
      const res = await call<ApiErrorBody>(ctx.instance, 'PATCH', `/api/w/${ctx.w}/tasks/${t.id}`, { expectedVersion: t.version, ...body });
      expect([JSON.stringify(body), res.status, res.body.error]).toEqual([JSON.stringify(body), status, error]);
    }
    expect(dumpDatabaseFile(file(ctx))).toEqual(before);
  });

  it('completing a parent with "complete" also completes a waiting subtask and clears its waiting-on', async () => {
    const ctx = await setup();
    const contact = await personNamed(ctx, SEED_PEOPLE.contractorContact);
    const parent = await task(ctx, SEED_TASKS.trial);
    const sub = await task(ctx, SEED_TASKS.trialSubtasks[1] ?? '');
    await patchTask(ctx, sub, { waitingOn: { personId: contact.id } });
    const done = await patchTask(ctx, await task(ctx, SEED_TASKS.trial), { status: 'done', openSubtasks: 'complete' });
    expect(done.status).toBe('done');
    expect(await task(ctx, SEED_TASKS.trialSubtasks[1] ?? '')).toMatchObject({ status: 'done', waitingPersonId: null, waitingSince: null });
    expect(parent.id).toBe(done.id);
  });
});

describe('C4: "my tasks" leaves out waiting tasks; "waiting on others" lists them, longest first', () => {
  it('my tasks are the open tasks owned by me that are not waiting; waiting on others is every waiting task by the time it has waited', async () => {
    // Three moments: the seed (DEFAULT_TEST_CLOCK), then two restarts with later clocks, on a data
    // directory of this test (an instance removes the directory it made itself when it stops).
    const seeded = mkdtempSync(path.join(os.tmpdir(), 'valmu-test-'));
    temps.push(seeded);
    seedDataDirectory(seeded, { seed: 1, clock: DEFAULT_TEST_CLOCK, workspaces: 2 });
    const first = await setup({ dataDir: seeded });
    const t0 = DEFAULT_TEST_CLOCK;
    const mine0 = await query(first, 'my-tasks');
    // Seeded and owned by me: the call, the order, the trial and its open subtasks, the install. Not:
    // the report (done), the waiting task, the backups (owned by someone else), the dropped and trashed ones.
    expect(titles(mine0).sort()).toEqual(
      [SEED_TASKS.call, SEED_TASKS.order, SEED_TASKS.trial, SEED_TASKS.trialSubtasks[1], SEED_TASKS.trialSubtasks[3], SEED_TASKS.install].sort(),
    );
    // By due date, none last.
    expect(titles(mine0).slice(0, 3)).toEqual([SEED_TASKS.call, SEED_TASKS.install, SEED_TASKS.trial]);
    expect(titles(await query(first, 'waiting-tasks'))).toEqual([SEED_TASKS.waiting]);
    const dataDir = first.instance.dataDir;
    const w = first.w;
    const other = first.other;
    // Trap T2: the task that waits first has the greater ID, so the ID order is not the waiting order.
    const [later, earlier] = [await task(first, SEED_TASKS.order), await task(first, SEED_TASKS.call)].sort((a, b) => (a.id < b.id ? -1 : 1));
    if (!later || !earlier) throw new Error('tasks');
    await stop(first.instance);

    // A day later: the task with the greater ID starts waiting, on a person.
    const t1 = '2026-01-16T09:00:00.000Z';
    const second: Ctx = { instance: await start({ dataDir, clock: t1 }), w, other };
    const contact = await personNamed(second, SEED_PEOPLE.contractorContact);
    const firstWaiting = await patchTask(second, earlier, { waitingOn: { personId: contact.id } });
    expect(firstWaiting.waitingSince).toBe(t1);
    const laterNow = await task(second, later.title);
    await stop(second.instance);

    // Two days later: the other one starts waiting, on an organization.
    const t2 = '2026-01-18T09:00:00.000Z';
    const third: Ctx = { instance: await start({ dataDir, clock: t2 }), w, other };
    const contractor = await organizationId(third, SEED_ORGANIZATIONS.contractor);
    await patchTask(third, laterNow, { waitingOn: { organizationId: contractor } });
    // Another one to wait on, later: the first keeps the time it started waiting (t1, not t2).
    const switched = await patchTask(third, await task(third, earlier.title), { waitingOn: { organizationId: contractor } });
    expect([switched.waitingOrganizationId, switched.waitingSince]).toEqual([contractor, t1]);
    const waiting = await query(third, 'waiting-tasks');
    expect(waiting.map((t) => [t.title, t.waitingSince])).toEqual([
      [SEED_TASKS.waiting, t0],
      [earlier.title, t1],
      [later.title, t2],
    ]);
    const mine = titles(await query(third, 'my-tasks'));
    expect(mine).not.toContain(SEED_TASKS.order);
    expect(mine).not.toContain(SEED_TASKS.call);
    expect(mine).toContain(SEED_TASKS.install);
    // Back to to do: it is "my task" again and no longer waiting.
    await patchTask(third, await task(third, later.title), { status: 'todo' });
    expect(titles(await query(third, 'my-tasks'))).toContain(later.title);
    expect(titles(await query(third, 'waiting-tasks'))).toEqual([SEED_TASKS.waiting, earlier.title]);
    // The other workspace's lists are its own.
    expect(titles(await query({ ...third, w: other }, 'waiting-tasks'))).toEqual([SEED_TASKS.waiting]);
  });
});
