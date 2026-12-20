// Link targets of the editor (task T-015; spec § 9 "links show as chips with the current title",
// "`[[` and `@` open the pickers"): the current title of every link in a text, and the search of
// the pickers. Both follow the active workspace (T-033) and refetch on the change events of every
// entity a link can point to.
import { useQuery } from '@tanstack/react-query';
import { msg } from '@valmu/i18n';
import { ApiErrorBody, type LinkTarget, LinkTargetsResponse, TASK_STATUSES, type TaskStatus } from '@valmu/schema';
import { extractEntityLinks } from '@valmu/schema/markdown';
import { useCallback, useMemo } from 'react';
import { STATUS_SYMBOLS, TASK_STATUS_LABELS } from '../tasks/fields.tsx';
import { apiFetch } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath, workspaceQueryKey } from '../workspace/api.ts';

/** The entities a link can point to, and the link rows themselves. */
export const LINK_ENTITIES = ['container', 'task', 'note', 'person', 'organization', 'link'] as const;

async function getJson(path: string): Promise<unknown> {
  const res = await apiFetch(path);
  const json: unknown = await res.json().catch(() => undefined);
  if (!res.ok) {
    const parsed = ApiErrorBody.safeParse(json);
    throw new ApiFailure(res.status, parsed.success ? parsed.data.error : 'unknown');
  }
  return json;
}

/** The name a target is shown by: its title, or for a note without one its type and date. */
export function useTargetName(): (target: Pick<LinkTarget, 'title' | 'noteType' | 'date'>) => string {
  const { t, formatCalendarDate } = useI18n();
  return (target) => {
    if (target.title) return target.title;
    const date = target.date ? formatCalendarDate(target.date) : '';
    if (target.noteType === 'log') return t('log.entryOf', { date });
    if (target.noteType === 'journal') return t('journal.pageOf', { date });
    return t('note.untitled');
  };
}

export type TitleState = { title: string; deleted: boolean; target: LinkTarget } | 'missing';

/** The current titles of the links in `markdown`, by target ID; `missing` for a link to nothing. */
export function useLinkTitles(markdown: string): { titles: ReadonlyMap<string, TitleState>; loaded: boolean } {
  const workspaceId = useActiveWorkspaceId();
  const name = useTargetName();
  const refs = useMemo(() => {
    try {
      return extractEntityLinks(markdown)
        .map((r) => `${r.type}:${r.id}`)
        .sort();
    } catch {
      return [];
    }
  }, [markdown]);
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'link-targets', refs.join(',')),
    queryFn: async () => LinkTargetsResponse.parse(await getJson(workspacePath(workspaceId, `/link-targets?refs=${encodeURIComponent(refs.join(','))}`))).targets,
    enabled: refs.length > 0,
    placeholderData: (previous) => previous,
  });
  useLiveRefresh(LINK_ENTITIES, () => {
    if (refs.length > 0) void query.refetch();
  });
  const titles = useMemo(() => {
    const map = new Map<string, TitleState>();
    const found = new Map((query.data ?? []).map((t) => [t.id, t]));
    for (const ref of refs) {
      const id = ref.slice(ref.indexOf(':') + 1);
      const target = found.get(id);
      if (target) map.set(id, { title: name(target), deleted: target.deleted, target });
      else if (query.isSuccess && !query.isPlaceholderData) map.set(id, 'missing');
    }
    return map;
  }, [refs, query.data, query.isSuccess, query.isPlaceholderData, name]);
  return { titles, loaded: refs.length === 0 || (query.isSuccess && !query.isPlaceholderData) };
}

/** Items for a picker: `[[` searches every type, `@` people only. */
export function useLinkSearch(kind: 'link' | 'person' | null, q: string) {
  const workspaceId = useActiveWorkspaceId();
  const types = kind === 'person' ? 'person' : '';
  const query = useQuery({
    queryKey: workspaceQueryKey(workspaceId, 'link-search', kind, q),
    queryFn: async () =>
      LinkTargetsResponse.parse(await getJson(workspacePath(workspaceId, `/link-search?q=${encodeURIComponent(q)}${types ? `&types=${types}` : ''}`)))
        .targets,
    enabled: kind !== null,
    placeholderData: (previous) => previous,
  });
  return query.data ?? [];
}

/**
 * T-017: a task's status as the symbol and the label that a link chip to the task shows (spec UC31
 * "the line in the note then shows the task's live status"); the symbols of the task list.
 */
export function useStatusMark(): (status: string) => { symbol: string; label: string } {
  const { t } = useI18n();
  return useCallback(
    (status: string) => {
      const known = (TASK_STATUSES as readonly string[]).includes(status) ? (status as TaskStatus) : null;
      return known ? { symbol: STATUS_SYMBOLS[known], label: t('meeting.taskStatus', { status: t(TASK_STATUS_LABELS[known]) }) } : { symbol: '', label: '' };
    },
    [t],
  );
}

/** The type labels of the picker rows. */
export const TARGET_TYPE_LABELS = {
  project: msg('editor.type.project'),
  area: msg('editor.type.area'),
  task: msg('editor.type.task'),
  note: msg('editor.type.note'),
  person: msg('editor.type.person'),
  organization: msg('editor.type.organization'),
} as const;
