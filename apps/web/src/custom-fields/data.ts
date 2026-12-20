// Data of custom fields and links in the client (task T-023; spec UC33). They are the optional
// feature `custom-fields`: every query is off while the feature is off in the active workspace, so no
// request reaches a route that answers `feature-disabled`, and every field, value, link, grid column
// and filter is gone (spec § 3.1). Reads go through TanStack Query with keys of the active workspace
// (`workspaceQueryKey`, T-033) and refetch on the change events of their tables and of the items they
// are on; writes go through `apiFetch` and then refetch at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type MessageKey, msg } from '@valmu/i18n';
import {
  ApiErrorBody,
  type CustomField,
  type CustomFieldEntity,
  CustomFieldResponse,
  CustomFieldsResponse,
  type CustomFieldType,
  type CustomFieldValue,
  CustomFieldValuesResponse,
  type ResourceLink,
  type ResourceLinkOwner,
  ResourceLinkResponse,
  ResourceLinksResponse,
  type ResourceLinkTarget,
  SetCustomFieldValueResponse,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';

/** The change-event entities that change what these queries answer: an item in the trash hides its values. */
export const CUSTOM_FIELD_ENTITIES = ['custom_field', 'custom_field_value', 'task', 'note', 'container', 'meeting'] as const;
export const LINK_ENTITIES = ['resource_link', 'file_root'] as const;

const BASE = '/custom-fields';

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

/** Whether the feature `custom-fields` is on in the active workspace. */
export function useCustomFieldsEnabled(): boolean {
  return useActiveWorkspace().settings.features.includes('custom-fields');
}

const NO_FIELDS: CustomField[] = [];
const NO_VALUES: CustomFieldValue[] = [];
const NO_LINKS: ResourceLink[] = [];

/** Every live field of the active workspace (archived ones too), in manual order; none while the feature is off. */
export function useCustomFields(): { fields: CustomField[] | undefined; enabled: boolean } {
  const workspaceId = useActiveWorkspaceId();
  const on = useCustomFieldsEnabled();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'custom-fields'),
    queryFn: async () => CustomFieldsResponse.parse(await request('GET', workspacePath(workspaceId, `${BASE}/fields`))).fields,
    enabled: on,
  });
  useLiveRefresh(['custom_field', 'custom_field_value'], () => {
    if (on) void query.refetch();
  });
  return { fields: on ? query.data : NO_FIELDS, enabled: on };
}

/** The values one item shows (`id` given), or every live task's (the grid). */
export function useCustomFieldValues(entity: CustomFieldEntity, id: string | null, enabled = true): CustomFieldValue[] | undefined {
  const workspaceId = useActiveWorkspaceId();
  const on = useCustomFieldsEnabled() && enabled;
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'custom-field-values', entity, id ?? '*'),
    queryFn: async () =>
      CustomFieldValuesResponse.parse(await request('GET', workspacePath(workspaceId, `${BASE}/values?entity=${entity}${id ? `&id=${encodeURIComponent(id)}` : ''}`))).values,
    enabled: on,
  });
  useLiveRefresh(CUSTOM_FIELD_ENTITIES, () => {
    if (on) void query.refetch();
  });
  return on ? query.data : NO_VALUES;
}

export interface FieldWrites {
  create(body: { name: string; appliesTo: CustomFieldType[]; urlTemplate?: string | null }): Promise<CustomField>;
  update(field: Pick<CustomField, 'id' | 'version'>, patch: { name?: string; appliesTo?: CustomFieldType[]; urlTemplate?: string | null; archived?: boolean }): Promise<CustomField>;
  move(field: Pick<CustomField, 'id' | 'version'>, afterId: string | null): Promise<CustomField>;
  remove(field: Pick<CustomField, 'id' | 'version'>): Promise<CustomField>;
  /** Sets (empty text clears) the value of a field on an item; `current` is the live value read, or null. */
  setValue(fieldId: string, entity: CustomFieldEntity, entityId: string, value: string, current: Pick<CustomFieldValue, 'version'> | null): Promise<CustomFieldValue | null>;
}

/** The writes of fields and values; each refetches the fields, the values and the grid after it. */
export function useFieldWrites(): FieldWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<unknown> => {
      try {
        return await request(method, workspacePath(workspaceId, `${BASE}${path}`), body);
      } finally {
        await Promise.all(['custom-fields', 'custom-field-values', 'views'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) })));
      }
    },
    [workspaceId, client],
  );
  return useMemo(() => {
    const field = async (p: Promise<unknown>) => CustomFieldResponse.parse(await p).field;
    return {
      create: (body) => field(write('POST', '/fields', body)),
      update: (f, patch) => field(write('PATCH', `/fields/${f.id}`, { expectedVersion: f.version, ...patch })),
      move: (f, afterId) => field(write('POST', `/fields/${f.id}/move`, { expectedVersion: f.version, afterId })),
      remove: (f) => field(write('DELETE', `/fields/${f.id}`, { expectedVersion: f.version })),
      setValue: async (fieldId, entity, entityId, value, current) =>
        SetCustomFieldValueResponse.parse(await write('PUT', '/values', { fieldId, entity, entityId, value, expectedVersion: current?.version ?? null })).value,
    };
  }, [write]);
}

/** The live links of one item, in order; none while the feature is off. */
export function useLinks(owner: ResourceLinkOwner): ResourceLink[] | undefined {
  const workspaceId = useActiveWorkspaceId();
  const on = useCustomFieldsEnabled();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'links', owner.entity, owner.id),
    queryFn: async () => ResourceLinksResponse.parse(await request('GET', workspacePath(workspaceId, `${BASE}/links?owner=${owner.entity}:${encodeURIComponent(owner.id)}`))).links,
    enabled: on,
  });
  useLiveRefresh(LINK_ENTITIES, () => {
    if (on) void query.refetch();
  });
  return on ? query.data : NO_LINKS;
}

export interface LinkWrites {
  create(owner: ResourceLinkOwner, label: string, target: ResourceLinkTarget): Promise<ResourceLink>;
  update(link: Pick<ResourceLink, 'id' | 'version'>, patch: { label?: string; target?: ResourceLinkTarget }): Promise<ResourceLink>;
  move(link: Pick<ResourceLink, 'id' | 'version'>, afterId: string | null): Promise<ResourceLink>;
  remove(link: Pick<ResourceLink, 'id' | 'version'>): Promise<ResourceLink>;
  /** Asks the server to open a file or folder link with the operating system (local mode). */
  open(link: Pick<ResourceLink, 'id'>): Promise<void>;
}

export function useLinkWrites(): LinkWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body?: unknown): Promise<unknown> => {
      try {
        return await request(method, workspacePath(workspaceId, `${BASE}${path}`), body);
      } finally {
        await client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'links') });
      }
    },
    [workspaceId, client],
  );
  return useMemo(() => {
    const link = async (p: Promise<unknown>) => ResourceLinkResponse.parse(await p).link;
    return {
      create: (owner, label, target) => link(write('POST', '/links', { owner, label, target })),
      update: (l, patch) => link(write('PATCH', `/links/${l.id}`, { expectedVersion: l.version, ...patch })),
      move: (l, afterId) => link(write('POST', `/links/${l.id}/move`, { expectedVersion: l.version, afterId })),
      remove: (l) => link(write('DELETE', `/links/${l.id}`, { expectedVersion: l.version })),
      open: async (l) => {
        await request('POST', workspacePath(workspaceId, `${BASE}/links/${l.id}/open`), {});
      },
    };
  }, [write, workspaceId]);
}

/** A refused write as a message key. */
export function customFieldErrorMessage(err: unknown): MessageKey {
  return err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('customFields.error.generic');
}
