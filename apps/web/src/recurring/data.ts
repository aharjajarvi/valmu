// Data of recurring task templates in the client (task T-022; spec UC11). They are the optional
// feature `recurring-tasks`: every query is off while the feature is off in the active workspace, so
// no request reaches a route that answers `feature-disabled`, and the section is gone (spec § 3.1).
// Reads refetch on the change events of `recurring_template`; writes refetch the templates and the
// task lists at once (a write creates the occurrences due within the lead days).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type CreateRecurringTemplateRequest,
  type RecurringTemplate,
  RecurringTemplateResponse,
  RecurringTemplatesResponse,
  type UpdateRecurringTemplateRequest,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

const BASE = '/recurring-tasks';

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

export function useRecurringEnabled(): boolean {
  return useActiveWorkspace().settings.features.includes('recurring-tasks');
}

/** The live templates of a project or area; undefined while loading, empty while the feature is off. */
export function useTemplates(containerId: string): { templates: RecurringTemplate[] | undefined; enabled: boolean } {
  const workspaceId = useActiveWorkspaceId();
  const on = useRecurringEnabled();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'recurring-templates', containerId),
    queryFn: async () => RecurringTemplatesResponse.parse(await request('GET', workspacePath(workspaceId, `${BASE}/templates?containerId=${encodeURIComponent(containerId)}`))).templates,
    enabled: on,
  });
  useLiveRefresh(['recurring_template'], () => {
    if (on) void query.refetch();
  });
  return { templates: on ? query.data : [], enabled: on };
}

export type TemplateFields = Omit<CreateRecurringTemplateRequest, 'containerId'>;

export interface TemplateWrites {
  create(containerId: string, fields: TemplateFields): Promise<RecurringTemplate>;
  update(template: Pick<RecurringTemplate, 'id' | 'version'>, patch: Omit<UpdateRecurringTemplateRequest, 'expectedVersion'>): Promise<RecurringTemplate>;
  remove(template: Pick<RecurringTemplate, 'id' | 'version'>): Promise<RecurringTemplate>;
}

export function useTemplateWrites(): TemplateWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body: unknown): Promise<RecurringTemplate> => {
      try {
        return RecurringTemplateResponse.parse(await request(method, workspacePath(workspaceId, `${BASE}${path}`), body)).template;
      } finally {
        await Promise.all(['recurring-templates', 'tasks', 'task'].map((key) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, key) })));
      }
    },
    [workspaceId, client],
  );
  return useMemo(
    () => ({
      create: (containerId, fields) => write('POST', '/templates', { containerId, ...fields }),
      update: (t, patch) => write('PATCH', `/templates/${t.id}`, { expectedVersion: t.version, ...patch }),
      remove: (t) => write('DELETE', `/templates/${t.id}`, { expectedVersion: t.version }),
    }),
    [write],
  );
}
