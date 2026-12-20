// People and organizations (task T-014; spec UC13, § 5), and the task queries that name people:
// "my tasks" and "waiting on others" (spec § 5 `WaitingOn`). Every route is workspace-scoped
// (`/api/w/:workspaceId/…`, T-007) and core: no feature toggle (spec § 3.1 lists people and
// organizations as always on). Every write goes through the write path (T-006) with the request's
// `writeContext`, so it has its audit-log row, its version check and its change event (entities
// `person` and `organization`). The contract is packages/schema/src/people-api.ts.
import {
  CreateOrganizationRequest,
  CreatePersonRequest,
  DeletePeopleRowRequest,
  type Organization,
  type OrganizationResponse,
  type PeopleResponse,
  type Person,
  type PersonResponse,
  type PersonTasksResponse,
  type TaskListResponse,
  UpdateOrganizationRequest,
  UpdatePersonRequest,
} from '@valmu/schema';
import type { Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, deleteEntity, type EntityRow, getEntity, organizationEntity, personEntity, taskEntity, updateEntity, writeBatch } from '../entities/index.ts';
import { toTask } from '../tasks/routes.ts';
import { WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import { mePersonId, requireLiveOrganization } from './waiting.ts';

type PersonRow = EntityRow<typeof personEntity.table>;
type OrganizationRow = EntityRow<typeof organizationEntity.table>;
type TaskRow = EntityRow<typeof taskEntity.table>;

const P = WORKSPACE_ROUTE_PREFIX;

export function toPerson(row: PersonRow): Person {
  return {
    id: row.id,
    name: row.name,
    organizationId: row.organizationId ?? null,
    role: row.role ?? null,
    phone: row.phone ?? null,
    email: row.email ?? null,
    notes: row.notes ?? null,
    userId: row.userId ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

export function toOrganization(row: OrganizationRow): Organization {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind ?? null,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt ?? null,
  };
}

/** By name in Finnish order, then by ID, so the order is always the same. */
function byName<T extends { name: string; id: string }>(a: T, b: T): number {
  return a.name.localeCompare(b.name, 'fi') || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

function readRows<T>(ids: string[], read: (id: string) => T | undefined): T[] {
  return ids.flatMap((id) => {
    const row = read(id);
    return row ? [row] : [];
  });
}

function tasksWhere(db: Db, where: string, order: string, ...params: unknown[]): TaskRow[] {
  const ids = db.prepare(`SELECT id FROM task WHERE deleted_at IS NULL AND ${where} ORDER BY ${order}`).pluck().all(...params) as string[];
  return readRows(ids, (id) => getEntity(db, taskEntity, id));
}

/** Open tasks first, then by due date (none last), priority (none last), creation and ID. */
const BY_DUE = "status IN ('done', 'dropped'), due_date IS NULL, due_date, priority IS NULL, priority, created_at, id";
/** The task that has waited longest first. */
const LONGEST_WAITING = 'waiting_since, id';

function requirePerson(db: Db, id: string): PersonRow {
  const row = getEntity(db, personEntity, id);
  if (!row) throw new ApiError('not-found', 'no such person in this workspace');
  return row;
}

function requireOrganization(db: Db, id: string): OrganizationRow {
  const row = getEntity(db, organizationEntity, id);
  if (!row) throw new ApiError('not-found', 'no such organization in this workspace');
  return row;
}

/** The organization a person is put into: it exists and is live; unchanged values are not checked. */
function organizationFor(db: Db, id: string | null | undefined, current?: string | null): string | null | undefined {
  if (id === undefined || id === null || id === current) return id;
  return requireLiveOrganization(db, id);
}

/** The object without its undefined values: an absent field of a patch is "unchanged". */
function withoutUndefined<T extends object>(o: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

export function registerPeopleRoutes(app: Hono): void {
  // --- people and organizations ---------------------------------------------------------------
  app.get(`${P}/people`, (c) => {
    const db = c.get('workspace').db;
    const personIds = db.prepare('SELECT id FROM person').pluck().all() as string[];
    const organizationIds = db.prepare('SELECT id FROM organization').pluck().all() as string[];
    const body: PeopleResponse = {
      people: readRows(personIds, (id) => getEntity(db, personEntity, id))
        .map(toPerson)
        .sort(byName),
      organizations: readRows(organizationIds, (id) => getEntity(db, organizationEntity, id))
        .map(toOrganization)
        .sort(byName),
      mePersonId: mePersonId(db, c.get('user').id),
    };
    return c.json(body);
  });

  app.get(`${P}/people/:personId`, (c) => {
    const body: PersonResponse = { person: toPerson(requirePerson(c.get('workspace').db, c.req.param('personId'))) };
    return c.json(body);
  });

  app.post(`${P}/people`, async (c) => {
    const request = await parseBody(c, CreatePersonRequest);
    const db = c.get('workspace').db;
    const organizationId = organizationFor(db, request.organizationId) ?? null;
    const ctx = writeContext(c);
    const row = writeBatch(ctx, () =>
      createEntity(ctx, personEntity, {
        name: request.name,
        organizationId,
        role: request.role ?? null,
        phone: request.phone ?? null,
        email: request.email ?? null,
        notes: request.notes ?? null,
        userId: null,
      }),
    ).row;
    const body: PersonResponse = { person: toPerson(row) };
    return c.json(body, 201);
  });

  app.patch(`${P}/people/:personId`, async (c) => {
    const { expectedVersion, ...patch } = await parseBody(c, UpdatePersonRequest);
    const db = c.get('workspace').db;
    const row = requirePerson(db, c.req.param('personId'));
    const ctx = writeContext(c);
    const updated = writeBatch(ctx, () =>
      updateEntity(ctx, personEntity, row.id, withoutUndefined({ ...patch, organizationId: organizationFor(db, patch.organizationId, row.organizationId ?? null) }), {
        expectedVersion,
        merge: false,
      }),
    ).row;
    const body: PersonResponse = { person: toPerson(updated) };
    return c.json(body);
  });

  app.delete(`${P}/people/:personId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeletePeopleRowRequest);
    const db = c.get('workspace').db;
    const row = requirePerson(db, c.req.param('personId'));
    // "Me" (spec § 5) is the person of a user; "my tasks" needs it.
    if (row.userId) throw new ApiError('person-is-user', 'the person of a user cannot be moved to the trash');
    const ctx = writeContext(c);
    const deleted = writeBatch(ctx, () => deleteEntity(ctx, personEntity, row.id, { expectedVersion })).row;
    const body: PersonResponse = { person: toPerson(deleted) };
    return c.json(body);
  });

  app.get(`${P}/people/:personId/tasks`, (c) => {
    const db = c.get('workspace').db;
    const person = requirePerson(db, c.req.param('personId'));
    const body: PersonTasksResponse = {
      owned: tasksWhere(db, 'owner_person_id = ?', BY_DUE, person.id).map(toTask),
      waitingOn: tasksWhere(db, 'waiting_person_id = ?', LONGEST_WAITING, person.id).map(toTask),
    };
    return c.json(body);
  });

  app.get(`${P}/organizations/:organizationId`, (c) => {
    const body: OrganizationResponse = { organization: toOrganization(requireOrganization(c.get('workspace').db, c.req.param('organizationId'))) };
    return c.json(body);
  });

  app.post(`${P}/organizations`, async (c) => {
    const request = await parseBody(c, CreateOrganizationRequest);
    const ctx = writeContext(c);
    const row = writeBatch(ctx, () => createEntity(ctx, organizationEntity, { name: request.name, kind: request.kind ?? null })).row;
    const body: OrganizationResponse = { organization: toOrganization(row) };
    return c.json(body, 201);
  });

  app.patch(`${P}/organizations/:organizationId`, async (c) => {
    const { expectedVersion, ...patch } = await parseBody(c, UpdateOrganizationRequest);
    const db = c.get('workspace').db;
    const row = requireOrganization(db, c.req.param('organizationId'));
    const ctx = writeContext(c);
    const updated = writeBatch(ctx, () => updateEntity(ctx, organizationEntity, row.id, withoutUndefined(patch), { expectedVersion, merge: false })).row;
    const body: OrganizationResponse = { organization: toOrganization(updated) };
    return c.json(body);
  });

  // An organization in the trash keeps its people and the tasks that wait on it; a restore (T-026) brings it back.
  app.delete(`${P}/organizations/:organizationId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeletePeopleRowRequest);
    const db = c.get('workspace').db;
    const row = requireOrganization(db, c.req.param('organizationId'));
    const ctx = writeContext(c);
    const deleted = writeBatch(ctx, () => deleteEntity(ctx, organizationEntity, row.id, { expectedVersion })).row;
    const body: OrganizationResponse = { organization: toOrganization(deleted) };
    return c.json(body);
  });

  // --- task queries (spec § 5: "My tasks" = owner is me and not waiting; "Waiting on others" = status waiting) ---
  app.get(`${P}/my-tasks`, (c) => {
    const db = c.get('workspace').db;
    const me = mePersonId(db, c.get('user').id);
    const tasks = me === null ? [] : tasksWhere(db, "owner_person_id = ? AND status IN ('todo', 'doing')", BY_DUE, me);
    const body: TaskListResponse = { tasks: tasks.map(toTask) };
    return c.json(body);
  });

  app.get(`${P}/waiting-tasks`, (c) => {
    const body: TaskListResponse = { tasks: tasksWhere(c.get('workspace').db, "status = 'waiting'", LONGEST_WAITING).map(toTask) };
    return c.json(body);
  });
}
