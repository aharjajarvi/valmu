// The workspace API of the client (task T-033): the calls of T-007's HTTP contract
// (packages/schema/src/workspace-api.ts) and the query keys.
//
// Query keys: an instance-level query (`me`, the workspace list, the feature list) has a fixed
// key. A query of one workspace's data has a key that STARTS WITH THE WORKSPACE ID, built with
// `workspaceQueryKey(id, ...)`, so that after a switch no cached data of the other workspace can be
// shown (C2). Every feature task builds its keys that way.
import type { QueryKey } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type CreateWorkspaceRequest,
  FeatureRowsResponse,
  FeaturesResponse,
  MeResponse,
  type UpdateWorkspaceRequest,
  WorkspaceListResponse,
  WorkspaceResponse,
  type WorkspaceSummary,
} from '@valmu/schema';
import { apiFetch } from '../api.ts';

/** A refused API request: the HTTP status and the error body of the API, when it had one. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiErrorBody | null,
  ) {
    super(`API request answered ${status}${body ? ` ${body.error}` : ''}`);
    this.name = 'ApiRequestError';
  }
}

async function request<T>(schema: { parse(value: unknown): T }, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  const res = await apiFetch(path, { ...init, headers });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok) {
    const body = ApiErrorBody.safeParse(parsed);
    throw new ApiRequestError(res.status, body.success ? body.data : null);
  }
  return schema.parse(parsed);
}

/** The entity of the change events of workspaces and their settings (T-007). */
export const WORKSPACE_ENTITY = 'workspace';

export const QUERY_KEYS = {
  me: ['me'] as const,
  workspaces: ['workspaces'] as const,
  features: ['features'] as const,
};

/** Key of a query of one workspace's data: `['w', workspaceId, ...parts]`. */
export function workspaceQueryKey(workspaceId: string, ...parts: readonly unknown[]): QueryKey {
  return ['w', workspaceId, ...parts];
}

/** `/api/w/<id><path>`: the URL of a workspace-scoped route. */
export function workspacePath(workspaceId: string, path: string): string {
  return `/api/w/${encodeURIComponent(workspaceId)}${path}`;
}

export const fetchMe = () => request(MeResponse, '/api/me');
export const fetchFeatures = () => request(FeaturesResponse, '/api/features');
export const fetchWorkspaces = async (): Promise<WorkspaceSummary[]> => (await request(WorkspaceListResponse, '/api/workspaces')).workspaces;
export const fetchWorkspace = async (id: string): Promise<WorkspaceSummary> =>
  (await request(WorkspaceResponse, workspacePath(id, '/settings'))).workspace;
export const fetchFeatureRows = async (id: string) => (await request(FeatureRowsResponse, workspacePath(id, '/feature-rows'))).rows;

export const createWorkspace = async (body: CreateWorkspaceRequest): Promise<WorkspaceSummary> =>
  (await request(WorkspaceResponse, '/api/workspaces', { method: 'POST', body: JSON.stringify(body) })).workspace;

export const updateWorkspace = async (id: string, body: UpdateWorkspaceRequest): Promise<WorkspaceSummary> =>
  (await request(WorkspaceResponse, workspacePath(id, '/settings'), { method: 'PATCH', body: JSON.stringify(body) })).workspace;

export const reorderWorkspaces = async (ids: readonly string[]): Promise<WorkspaceSummary[]> =>
  (await request(WorkspaceListResponse, '/api/workspaces/order', { method: 'PUT', body: JSON.stringify({ ids }) })).workspaces;
