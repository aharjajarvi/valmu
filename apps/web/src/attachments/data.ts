// Attachments in the client (task T-016; spec § 3, § 3.2, UC2). Reads go through TanStack Query with
// keys of the active workspace (`workspaceQueryKey`, T-033) and refetch on the change events of
// `attachment` and `file_root` (live refresh, spec § 3.3). A file's bytes are fetched with the token
// header (`apiFetch`) and shown through a `blob:` URL: an `<img>` cannot send the header, and the
// token is never put into a URL.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  type Attachment,
  type AttachmentOwner,
  AttachmentResponse,
  FILE_NAME_HEADER,
  FILE_ROOT_ENTITY,
  FileListResponse,
  FileRootListResponse,
} from '@valmu/schema';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities of the Files tab: attachments, file roots, and the items that own them. */
export const FILE_ENTITIES = ['attachment', FILE_ROOT_ENTITY, 'note', 'task', 'meeting', 'container'] as const;

async function failure(res: Response): Promise<ApiFailure> {
  const json: unknown = await res.json().catch(() => undefined);
  const parsed = ApiErrorBody.safeParse(json);
  return new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
}

async function request(method: string, path: string, body?: unknown): Promise<unknown> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { 'content-type': 'application/json' };
  }
  const res = await apiFetch(path, init);
  if (!res.ok) throw await failure(res);
  return res.json();
}

/** Uploads one file as a copy (spec § 3: "pasted images, dropped files"); the server names, types and stores it. */
export async function uploadFile(workspaceId: string, owner: AttachmentOwner, file: Blob, name: string): Promise<Attachment> {
  const res = await apiFetch(workspacePath(workspaceId, `/attachments?owner=${owner.entity}:${owner.id}`), {
    method: 'POST',
    headers: { [FILE_NAME_HEADER]: encodeURIComponent(name), 'content-type': 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) throw await failure(res);
  return AttachmentResponse.parse(await res.json()).attachment;
}

/** The bytes of an attachment; `download` asks for `Content-Disposition: attachment`. */
async function fetchContent(workspaceId: string, id: string, download: boolean): Promise<Blob> {
  const res = await apiFetch(workspacePath(workspaceId, `/attachments/${encodeURIComponent(id)}/content${download ? '?download=1' : ''}`));
  if (!res.ok) throw await failure(res);
  return res.blob();
}

/** Saves an attachment to the user's computer under its name. */
export async function downloadAttachment(workspaceId: string, attachment: Pick<Attachment, 'id' | 'filename'>): Promise<void> {
  const blob = await fetchContent(workspaceId, attachment.id, true);
  // A download only: the blob's type is not used, so nothing of the file is shown as a page.
  const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = attachment.filename;
    a.rel = 'noopener';
    document.body.append(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** One attachment of the active workspace (also one in the trash). */
export function useAttachment(id: string | null) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'attachment', id),
    queryFn: async () => AttachmentResponse.parse(await request('GET', workspacePath(workspaceId, `/attachments/${encodeURIComponent(id ?? '')}`))).attachment,
    enabled: id !== null,
    retry: false,
  });
  useLiveRefresh(['attachment', FILE_ROOT_ENTITY], () => {
    if (id !== null) void query.refetch();
  });
  return { attachment: query.data, isError: query.isError };
}

/**
 * A `blob:` URL of an inline image, for an `<img>`; undefined while loading or when the file is not
 * an inline image or cannot be read. The URL is revoked when the component goes away.
 */
export function useAttachmentImageUrl(attachment: Attachment | undefined): { url: string | undefined; failed: boolean } {
  const workspaceId = useActiveWorkspaceId();
  const usable = attachment?.inline === true && attachment.state === 'ok';
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'attachment-content', attachment?.id ?? null, attachment?.version ?? 0),
    queryFn: async () => fetchContent(workspaceId, attachment?.id ?? '', false),
    enabled: usable,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const [url, setUrl] = useState<string | undefined>(undefined);
  const blob = query.data;
  const mime = attachment?.mime;
  useEffect(() => {
    if (!blob || !mime) {
      setUrl(undefined);
      return;
    }
    // Only the types of `INLINE_IMAGE_TYPES` reach here (`attachment.inline`).
    const next = URL.createObjectURL(new Blob([blob], { type: mime }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob, mime]);
  return { url: usable ? url : undefined, failed: query.isError };
}

/** The Files tab: the attachments of a project or area and of its notes, log entries, tasks and meetings. */
export function useFiles(containerId: string) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'files', containerId),
    queryFn: async () => FileListResponse.parse(await request('GET', workspacePath(workspaceId, `/attachments?containerId=${encodeURIComponent(containerId)}`))).files,
  });
  useLiveRefresh(FILE_ENTITIES, () => void query.refetch());
  return { files: query.data, isError: query.isError };
}

/** The file roots of the active workspace on this machine. */
export function useFileRoots() {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'file-roots'),
    queryFn: async () => FileRootListResponse.parse(await request('GET', workspacePath(workspaceId, '/file-roots'))).roots,
  });
  useLiveRefresh([FILE_ROOT_ENTITY], () => void query.refetch());
  return { roots: query.data, isError: query.isError };
}

export interface AttachmentWrites {
  upload(owner: AttachmentOwner, file: File): Promise<Attachment>;
  reference(owner: AttachmentOwner, root: string, path: string): Promise<Attachment>;
  remove(attachment: Pick<Attachment, 'id' | 'version'>): Promise<Attachment>;
  open(attachment: Pick<Attachment, 'id'>): Promise<void>;
  download(attachment: Pick<Attachment, 'id' | 'filename'>): Promise<void>;
  setRoot(name: string, path: string): Promise<void>;
  removeRoot(name: string): Promise<void>;
}

export function useAttachmentWrites(): AttachmentWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const refresh = useCallback(
    () => Promise.all(['files', 'attachment', 'file-roots'].map((part) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, part) }))),
    [client, workspaceId],
  );
  const after = useCallback(
    async <T,>(work: Promise<T>): Promise<T> => {
      try {
        return await work;
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  return useMemo(
    () => ({
      upload: (owner, file) => after(uploadFile(workspaceId, owner, file, file.name)),
      reference: async (owner, root, path) =>
        after(request('POST', workspacePath(workspaceId, '/attachments/reference'), { owner, root, path }).then((r) => AttachmentResponse.parse(r).attachment)),
      remove: (attachment) =>
        after(
          request('DELETE', workspacePath(workspaceId, `/attachments/${attachment.id}`), { expectedVersion: attachment.version }).then(
            (r) => AttachmentResponse.parse(r).attachment,
          ),
        ),
      open: async (attachment) => {
        await request('POST', workspacePath(workspaceId, `/attachments/${attachment.id}/open`), {});
      },
      download: (attachment) => downloadAttachment(workspaceId, attachment),
      setRoot: async (name, path) => {
        await after(request('PUT', workspacePath(workspaceId, `/file-roots/${encodeURIComponent(name)}`), { path }));
      },
      removeRoot: async (name) => {
        await after(request('DELETE', workspacePath(workspaceId, `/file-roots/${encodeURIComponent(name)}`)));
      },
    }),
    [after, workspaceId],
  );
}
