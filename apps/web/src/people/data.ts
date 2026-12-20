// Data of people and organizations in the client (task T-014; spec UC13). Reads go through
// TanStack Query with keys of the active workspace (`workspaceQueryKey`, T-033) and refetch on the
// change events of `person` and `organization` (and `task` for the task queries); writes go through
// `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type CreateOrganizationRequest,
  type CreatePersonRequest,
  type Organization,
  OrganizationResponse,
  PeopleResponse,
  type Person,
  PersonResponse,
  PersonTasksResponse,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities of these screens. */
export const PEOPLE_ENTITIES = ['person', 'organization'] as const;
const PEOPLE_AND_TASKS = ['person', 'organization', 'task'] as const;

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await apiFetch(path, init);
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = ApiErrorBody.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return json;
}

export interface PeopleData {
  /** Every person and organization, those in the trash included, for names. */
  personById: ReadonlyMap<string, Person>;
  organizationById: ReadonlyMap<string, Organization>;
  /** The live ones, by name. */
  people: Person[];
  organizations: Organization[];
  mePersonId: string | null;
}

/** The people and organizations of the active workspace. */
export function usePeople() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'people'),
    queryFn: async () => PeopleResponse.parse(await request('GET', workspacePath(workspaceId, '/people'))),
  });
  useLiveRefresh(PEOPLE_ENTITIES, () => void query.refetch());
  const data = useMemo<PeopleData | undefined>(() => {
    if (!query.data) return undefined;
    const { people, organizations, mePersonId } = query.data;
    return {
      personById: new Map(people.map((p) => [p.id, p])),
      organizationById: new Map(organizations.map((o) => [o.id, o])),
      people: people.filter((p) => p.deletedAt === null),
      organizations: organizations.filter((o) => o.deletedAt === null),
      mePersonId,
    };
  }, [query.data]);
  return { data, isError: query.isError };
}

/** The live tasks a person owns and those that wait on the person. */
export function usePersonTasks(personId: string) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'person-tasks', personId),
    queryFn: async () => PersonTasksResponse.parse(await request('GET', workspacePath(workspaceId, `/people/${encodeURIComponent(personId)}/tasks`))),
  });
  useLiveRefresh(PEOPLE_AND_TASKS, () => void query.refetch());
  return { data: query.data, isError: query.isError };
}

type Row = Pick<Person | Organization, 'id' | 'version'>;

export interface PeopleWrites {
  createPerson(body: CreatePersonRequest): Promise<Person>;
  updatePerson(person: Row, patch: Record<string, unknown>): Promise<Person>;
  removePerson(person: Row): Promise<Person>;
  createOrganization(body: CreateOrganizationRequest): Promise<Organization>;
  updateOrganization(organization: Row, patch: Record<string, unknown>): Promise<Organization>;
  removeOrganization(organization: Row): Promise<Organization>;
}

/** The writes of the people screens, against the active workspace. Each refetches the people and task queries after it. */
export function usePeopleWrites(): PeopleWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async <T>(parse: (json: unknown) => T, method: string, path: string, body?: unknown): Promise<T> => {
      try {
        return parse(await request(method, workspacePath(workspaceId, path), body));
      } finally {
        await Promise.all(
          ['people', 'person-tasks', 'task-query'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) })),
        );
      }
    },
    [workspaceId, client],
  );
  return useMemo(() => {
    const person = (json: unknown) => PersonResponse.parse(json).person;
    const organization = (json: unknown) => OrganizationResponse.parse(json).organization;
    return {
      createPerson: (body) => write(person, 'POST', '/people', body),
      updatePerson: (p, patch) => write(person, 'PATCH', `/people/${p.id}`, { expectedVersion: p.version, ...patch }),
      removePerson: (p) => write(person, 'DELETE', `/people/${p.id}`, { expectedVersion: p.version }),
      createOrganization: (body) => write(organization, 'POST', '/organizations', body),
      updateOrganization: (o, patch) => write(organization, 'PATCH', `/organizations/${o.id}`, { expectedVersion: o.version, ...patch }),
      removeOrganization: (o) => write(organization, 'DELETE', `/organizations/${o.id}`, { expectedVersion: o.version }),
    };
  }, [write]);
}
