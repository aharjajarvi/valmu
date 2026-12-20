// Data of notes, log entries and journal pages in the client (task T-015). Reads go through
// TanStack Query with keys of the active workspace (`workspaceQueryKey`, T-033) and refetch on the
// change events of `note` and `link` (live refresh, spec § 3.3); writes go through `apiFetch` and
// then refetch the note queries at once.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiErrorBody,
  BacklinksResponse,
  JournalResponse,
  type Note,
  NoteListResponse,
  NoteResponse,
} from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The change-event entities the note screens show. */
export const NOTE_ENTITIES = ['note', 'link'] as const;
/** The journal lists completed tasks too. */
const JOURNAL_ENTITIES = ['note', 'link', 'task'] as const;

export { ApiFailure };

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

/** The live notes of a container: `notes` (notes and reference notes) or `log` (log entries), newest first. */
export function useNotes(containerId: string, kind: 'notes' | 'log') {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'notes', containerId, kind),
    queryFn: async () =>
      NoteListResponse.parse(
        await request('GET', workspacePath(workspaceId, `/notes?containerId=${encodeURIComponent(containerId)}${kind === 'log' ? '&type=log' : ''}`)),
      ).notes,
  });
  useLiveRefresh(NOTE_ENTITIES, () => void query.refetch());
  return { notes: query.data, isError: query.isError };
}

/** One note of the active workspace (also one in the trash); nothing while `noteId` is null. */
export function useNote(noteId: string | null) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'note', noteId),
    queryFn: async () => NoteResponse.parse(await request('GET', workspacePath(workspaceId, `/notes/${encodeURIComponent(noteId ?? '')}`))).note,
    enabled: noteId !== null,
  });
  useLiveRefresh(NOTE_ENTITIES, () => {
    if (noteId !== null) void query.refetch();
  });
  return { note: query.data, isError: query.isError };
}

/** The journal page of a date and the tasks completed on it (UC14). */
export function useJournal(date: string) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'journal', date),
    queryFn: async () => JournalResponse.parse(await request('GET', workspacePath(workspaceId, `/journal/${encodeURIComponent(date)}`))),
  });
  useLiveRefresh(JOURNAL_ENTITIES, () => void query.refetch());
  return { journal: query.data, isError: query.isError };
}

/** The live notes and tasks that link to an item (spec § 5 `Link`: back-links). */
export function useBacklinks(itemId: string) {
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'backlinks', itemId),
    queryFn: async () => BacklinksResponse.parse(await request('GET', workspacePath(workspaceId, `/backlinks/${encodeURIComponent(itemId)}`))).backlinks,
  });
  useLiveRefresh(['note', 'link', 'task'], () => void query.refetch());
  return query.data;
}

export interface CreateNoteBody {
  /** T-020: left out (or null), the note stands alone in `folderId` or at the top level. */
  containerId?: string | null;
  folderId?: string | null;
  type: 'note' | 'log' | 'reference';
  title?: string | null;
  date?: string | null;
  bodyMd?: string;
}

export interface NoteWrites {
  create(body: CreateNoteBody): Promise<Note>;
  /** `PATCH`: `merge` is the autosave rule of UC23. */
  update(note: Pick<Note, 'id' | 'version'>, patch: Record<string, unknown>, merge?: boolean): Promise<Note>;
  remove(note: Pick<Note, 'id' | 'version'>): Promise<Note>;
  /** `PUT journal/:date`: `version` null creates the page. */
  saveJournal(date: string, version: number | null, bodyMd: string, merge: boolean): Promise<Note>;
  fetchNote(noteId: string): Promise<Note>;
  fetchJournal(date: string): Promise<Note | null>;
}

export function useNoteWrites(): NoteWrites {
  const workspaceId = useActiveWorkspaceId();
  const client = useQueryClient();
  const write = useCallback(
    async (method: string, path: string, body: unknown): Promise<Note> => {
      try {
        const note = NoteResponse.parse(await request(method, workspacePath(workspaceId, path), body)).note;
        client.setQueryData(workspaceQueryKey(workspaceId, 'note', note.id), note);
        return note;
      } finally {
        await Promise.all(
          ['notes', 'journal', 'backlinks', 'entries'].map((part) => client.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId, part) })),
        );
      }
    },
    [workspaceId, client],
  );
  return useMemo(
    () => ({
      create: (body) => write('POST', '/notes', body),
      update: (note, patch, merge = false) => write('PATCH', `/notes/${note.id}`, { expectedVersion: note.version, merge, ...patch }),
      remove: (note) => write('DELETE', `/notes/${note.id}`, { expectedVersion: note.version }),
      saveJournal: (date, version, bodyMd, merge) => write('PUT', `/journal/${date}`, { expectedVersion: version, merge, bodyMd }),
      fetchNote: async (noteId) => NoteResponse.parse(await request('GET', workspacePath(workspaceId, `/notes/${encodeURIComponent(noteId)}`))).note,
      fetchJournal: async (date) => JournalResponse.parse(await request('GET', workspacePath(workspaceId, `/journal/${date}`))).note,
    }),
    [write, workspaceId],
  );
}
