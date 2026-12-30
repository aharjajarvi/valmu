// Backups & status in the client (task T-029; spec § 6 "Backups & status"). The instance status has a
// fixed query key; a workspace's backups have a key of that workspace (`workspaceQueryKey`, T-033).
// Both refetch on the change events `backup` and `workspace` (live refresh, spec § 3.3).
//
// A passphrase lives only in its field while that is open: it is sent in a JSON body,
// never in a URL, never written to browser storage and never logged.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  BACKUP_ENTITY,
  BACKUP_UPLOAD_PATH,
  BackupFileResponse,
  type BackupRestoreRequest,
  BackupRestoreResponse,
  type ChangeKeyRequest,
  CheckPassphraseResponse,
  ExportResponse,
  InstanceBackupStatus,
  INVARIANT_CHECK_PATH,
  InvariantCheckResponse,
  KeyChangeResponse,
  type KeyStorage,
  type ResetKeyRequest,
  SetUpKeyResponse,
  type UpdateBackupSettingsRequest,
  UploadResponse,
  WorkspaceBackupsResponse,
} from '@valmu/schema';
import { useCallback } from 'react';
import { apiFetch } from '../api.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { ApiRequestError, workspacePath, workspaceQueryKey } from '../workspace/api.ts';

export const STATUS_KEY = ['backup-status'] as const;

export async function request<T>(schema: { parse(v: unknown): T }, path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === 'string') headers.set('content-type', 'application/json');
  const res = await apiFetch(path, { ...init, headers });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const body = ApiErrorBody.safeParse(json);
    throw new ApiRequestError(res.status, body.success ? body.data : null);
  }
  return schema.parse(json);
}

const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

export function useInstanceStatus() {
  const query = useQuery({ queryKey: STATUS_KEY, queryFn: () => request(InstanceBackupStatus, '/api/backup/status') });
  useLiveRefresh([BACKUP_ENTITY, 'workspace'], () => void query.refetch());
  return query;
}

/** `enabled`: false for a user who is not the workspace's owner (the server refuses them). */
export function useWorkspaceBackups(workspaceId: string, enabled = true) {
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'backups'),
    queryFn: () => request(WorkspaceBackupsResponse, workspacePath(workspaceId, '/backups')),
    enabled,
  });
  useLiveRefresh([BACKUP_ENTITY, 'workspace'], () => {
    if (enabled) void query.refetch();
  });
  return query;
}

/** The calls of the screen; each refreshes both queries when it is done. */
export function useBackupActions(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useCallback(async () => {
    await Promise.all([client.invalidateQueries({ queryKey: STATUS_KEY }), client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, 'backups') })]);
  }, [client, workspaceId]);
  const after = useCallback(
    async <T>(p: Promise<T>): Promise<T> => {
      try {
        return await p;
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  return {
    setUpKey: (own?: string) => after(request(SetUpKeyResponse, '/api/backup/key', post(own === undefined ? {} : { passphrase: own }))),
    confirmKey: (change?: string) => after(request(KeyChangeResponse, '/api/backup/key/confirm', post(change === undefined ? {} : { change }))),
    unlock: (passphrase: string, remember: boolean) => after(request({ parse: (v) => v }, '/api/backup/key/unlock', post({ passphrase, ...(remember ? { remember } : {}) }))),
    checkPassphrase: (passphrase: string) => request(CheckPassphraseResponse, '/api/backup/key/check', post({ passphrase })),
    changeKey: (body: ChangeKeyRequest) => after(request(KeyChangeResponse, '/api/backup/key/change', post(body))),
    resetKey: (body: ResetKeyRequest) => after(request(KeyChangeResponse, '/api/backup/key/reset', post(body))),
    applyPassphraseFile: () => after(request(KeyChangeResponse, '/api/backup/key/use-file', post())),
    setKeyStorage: (storage: KeyStorage) => after(request({ parse: (v) => v }, '/api/backup/key/storage', post({ storage }))),
    retryKeystore: () => after(request({ parse: (v) => v }, '/api/backup/key/retry', post())),
    backUp: (scope: string) => after(request(BackupFileResponse, '/api/backup/run', post({ scope }))),
    exportNow: () => after(request(ExportResponse, '/api/backup/export', post({ workspaceId }))),
    restore: (body: BackupRestoreRequest) => after(request(BackupRestoreResponse, '/api/backup/restore', post(body))),
    saveSettings: (body: UpdateBackupSettingsRequest) =>
      after(request({ parse: (v) => v }, workspacePath(workspaceId, '/backup-settings'), { method: 'PATCH', body: JSON.stringify(body) })),
    checkInvariants: () => after(request(InvariantCheckResponse, INVARIANT_CHECK_PATH, post())),
    upload: (file: Blob) => request(UploadResponse, BACKUP_UPLOAD_PATH, { method: 'POST', body: file, headers: { 'content-type': 'application/octet-stream' } }),
  };
}

/** Saves a backup file to the user's computer: the encrypted file as it is in the target. */
export async function downloadBackup(path: string, name: string): Promise<void> {
  const res = await apiFetch(path);
  if (!res.ok) {
    const body = ApiErrorBody.safeParse(await res.json().catch(() => null));
    throw new ApiRequestError(res.status, body.success ? body.data : null);
  }
  const url = URL.createObjectURL(new Blob([await res.blob()], { type: 'application/octet-stream' }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
