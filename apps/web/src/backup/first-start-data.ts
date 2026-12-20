// The restore on the first-start screen in the client (task T-039). The state of a run is kept by the
// server (`GET /api/backup/first-start`), so a reload or a restart goes on from the step it reached.
//
// The passphrase is passed to each call as an argument and sent in a JSON body only: never in a URL,
// never in React state or the query cache, never in browser storage, never logged.
import { useQuery } from '@tanstack/react-query';
import {
  ATTACHMENT_OBJECT_NAME,
  BACKUP_FILE_NAME,
  FIRST_START_ENTITY,
  FIRST_START_RESTORE_PATH,
  FIRST_START_UPLOAD_PATH,
  FirstStartEndResponse,
  FirstStartRestartResponse,
  FirstStartRestoreState,
  UPLOAD_FILE_NAME_HEADER,
} from '@valmu/schema';
import { useLiveRefresh } from '../live-refresh.ts';
import { request } from './data.ts';

export const FIRST_START_RESTORE_KEY = ['first-start-restore'] as const;

const post = (body?: unknown): RequestInit => ({ method: 'POST', body: JSON.stringify(body ?? {}) });

export const firstStartRestoreApi = {
  state: () => request(FirstStartRestoreState, FIRST_START_RESTORE_PATH),
  folder: (dir: string) => request(FirstStartRestoreState, `${FIRST_START_RESTORE_PATH}/folder`, post({ dir })),
  upload: (file: File) =>
    request(FirstStartRestoreState, FIRST_START_UPLOAD_PATH, {
      method: 'POST',
      body: file,
      headers: { 'content-type': 'application/octet-stream', [UPLOAD_FILE_NAME_HEADER]: encodeURIComponent(file.name) },
    }),
  instance: (passphrase: string) => request(FirstStartRestoreState, `${FIRST_START_RESTORE_PATH}/instance`, post({ passphrase })),
  restart: () => request(FirstStartRestartResponse, `${FIRST_START_RESTORE_PATH}/restart`, post()),
  key: (passphrase: string) => request(FirstStartRestoreState, `${FIRST_START_RESTORE_PATH}/key`, post({ passphrase })),
  workspace: (workspaceId: string, passphrase: string) => request(FirstStartRestoreState, `${FIRST_START_RESTORE_PATH}/workspace`, post({ workspaceId, passphrase })),
  end: () => request(FirstStartEndResponse, `${FIRST_START_RESTORE_PATH}/end`, post()),
};

export function useFirstStartRestore() {
  const query = useQuery({ queryKey: FIRST_START_RESTORE_KEY, queryFn: firstStartRestoreApi.state });
  useLiveRefresh([FIRST_START_ENTITY], () => void query.refetch());
  return query;
}

/**
 * The files of a chosen folder or file list that a restore needs: the newest backup of each
 * database (by the time in its name) and every attachment file; others are left out.
 */
export function filesToUpload(files: readonly File[]): File[] {
  const newest = new Map<string, { file: File; key: string }>();
  const objects = new Map<string, File>();
  for (const file of files) {
    const m = BACKUP_FILE_NAME.exec(file.name);
    if (m) {
      const key = `${m[2]}-${(m[3] ?? '1').padStart(6, '0')}`;
      const before = newest.get(m[1] ?? '');
      if (!before || key > before.key) newest.set(m[1] ?? '', { file, key });
    } else if (ATTACHMENT_OBJECT_NAME.test(file.name)) {
      objects.set(file.name, file);
    }
  }
  return [...[...newest.values()].map((n) => n.file), ...objects.values()];
}

/** Waits until the server answers again after its restart, with the stored step past the restart; false after `timeoutMs`. */
export async function waitForRestart(timeoutMs = 60_000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  // The server closes about 150 ms after it answered the restart request.
  await new Promise((r) => setTimeout(r, 800));
  while (Date.now() < end) {
    try {
      const state = await firstStartRestoreApi.state();
      if (state.run?.phase !== 'instance-staged') return true;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}
