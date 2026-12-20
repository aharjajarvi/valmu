// The Search screen (task T-028; spec § 6 "Search: full-text search across everything, with type
// filters", § 6.1 `/`): one text field, filter buttons by type, and the ranked results of the active
// workspace with the matches marked. `↑` `↓` move in the results while the field has the focus, and
// `Enter` or a click opens the highlighted result: a task opens in the editor panel beside the
// results, every other item on its page. The last text of each workspace is kept while the app is
// open, so coming back to the screen shows the same results.
import { EmptyState } from '../components/EmptyState.tsx';
import { useNavigate } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import type { FeatureKey, SearchResult, SearchTier, SearchType } from '@valmu/schema';
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type ItemType, ItemTypeIcon } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { TRASH_TYPE_LABELS } from '../trash/TrashScreen.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { pathOf, useSearchResults } from './data.ts';
import { Marked } from './Marked.tsx';

interface FilterGroup {
  id: string;
  label: MessageKey;
  types: readonly SearchType[];
  feature?: FeatureKey;
}

function isItemType(type: SearchType): type is SearchType & ItemType {
  return type === 'project' || type === 'area' || type === 'note' || type === 'meeting';
}

/** The type filters: each a group of result types; a group of an optional feature only while it is on. */
const GROUPS: readonly FilterGroup[] = [
  { id: 'all', label: msg('search.filter.all'), types: [] },
  { id: 'tasks', label: msg('search.filter.tasks'), types: ['task'] },
  { id: 'notes', label: msg('search.filter.notes'), types: ['note', 'log', 'reference', 'journal'] },
  { id: 'projects', label: msg('search.filter.projects'), types: ['project', 'area'] },
  { id: 'meetings', label: msg('search.filter.meetings'), types: ['series', 'meeting', 'topic', 'decision'], feature: 'meetings' },
  { id: 'people', label: msg('search.filter.people'), types: ['person', 'organization'] },
  { id: 'sites', label: msg('search.filter.sites'), types: ['site'], feature: 'sites' },
  { id: 'tags', label: msg('search.filter.tags'), types: ['tag'] },
  { id: 'files', label: msg('search.filter.files'), types: ['attachment'] },
];

const TIER_LABELS: Readonly<Record<SearchTier, MessageKey>> = {
  exact: msg('search.tier.exact'),
  stem: msg('search.tier.stem'),
  substring: msg('search.tier.substring'),
};

/** The last text of each workspace while the app is open. */
const lastText = new Map<string, string>();

/** `value`, once it has not changed for `ms`. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

export function SearchScreen() {
  const { t } = useI18n();
  const workspace = useActiveWorkspace();
  const navigate = useNavigate();
  const editor = useTaskEditor();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(() => lastText.get(workspace.id) ?? '');
  const [groupId, setGroupId] = useState('all');
  const [highlight, setHighlight] = useState(0);
  const settled = useSettled(text, 150);
  const groups = GROUPS.filter((g) => !g.feature || workspace.settings.features.includes(g.feature));
  const group = groups.find((g) => g.id === groupId) ?? GROUPS[0];
  const types = useMemo(() => group?.types ?? [], [group]);
  const { data, isError } = useSearchResults(workspace.id, settled, types);
  const results = data?.results ?? [];
  const selected = results.length > 0 ? Math.min(highlight, results.length - 1) : -1;

  useEffect(() => {
    lastText.set(workspace.id, text);
  }, [workspace.id, text]);

  const open = (r: SearchResult) => {
    if (r.open.page === 'task') {
      editor.openEdit(r.open.taskId);
      return;
    }
    const path = pathOf(r.open);
    if (path) void navigate({ to: path });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length > 0) setHighlight((selected + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const r = results[selected];
      if (r) open(r);
    }
  };

  const optionId = (i: number) => `${listId}-${i}`;
  const status =
    settled.trim() === ''
      ? t('search.hint')
      : isError
        ? t('search.error')
        : data && results.length === 0
          ? t('search.empty', { q: settled.trim() })
          : data?.truncated
            ? t('search.more', { n: results.length })
            : null;

  return (
    <section data-testid="search-screen" className="flex flex-col gap-3">
      <h1 className="text-lg font-semibold">{t('nav.search')}</h1>
      <input
        ref={inputRef}
        type="search"
        data-testid="search-input"
        role="combobox"
        aria-label={t('search.input.label')}
        aria-expanded={results.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
        placeholder={t('search.input.placeholder')}
        autoComplete="off"
        spellCheck={false}
        // biome-ignore lint/a11y/noAutofocus: the screen is opened to type a search (spec § 6.1 `/`)
        autoFocus
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setHighlight(0);
        }}
        onKeyDown={onKeyDown}
        className="min-h-10 w-full max-w-2xl rounded-md border border-line bg-surface px-3 text-sm text-fg placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      />
      <fieldset aria-label={t('search.filter.label')} className="m-0 flex min-w-0 flex-wrap gap-1.5 border-0 p-0">
        {groups.map((g) => (
          <button
            key={g.id}
            type="button"
            data-testid="search-filter"
            data-group={g.id}
            aria-pressed={g.id === group?.id}
            onClick={() => {
              setGroupId(g.id);
              setHighlight(0);
              inputRef.current?.focus();
            }}
            className={cn(
              'min-h-7 rounded-full border px-3 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
              g.id === group?.id ? 'border-accent bg-accent text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2',
            )}
          >
            {t(g.label)}
          </button>
        ))}
      </fieldset>
      {/* T-043: before a search, what the search covers. */}
      {settled.trim() === '' ? <EmptyState testId="search-empty" heading={t('empty.search.heading')} text={t('empty.search.text')} /> : null}
      {status ? (
        <p data-testid="search-status" className="text-[13px] text-muted">
          {status}
        </p>
      ) : null}
      {results.length > 0 ? (
        <div id={listId} role="listbox" aria-label={t('search.results.label')} data-testid="search-results" className="flex flex-col rounded-md border border-line bg-surface">
          {results.map((r, i) => (
            <div
              key={`${r.entity}-${r.id}`}
              id={optionId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={i === selected}
              data-testid="search-result"
              data-type={r.type}
              data-id={r.id}
              data-tier={r.tier}
              onMouseDown={(e) => {
                e.preventDefault();
                setHighlight(i);
                open(r);
              }}
              onMouseMove={() => setHighlight(i)}
              className={cn('flex cursor-pointer flex-col gap-0.5 border-b border-line px-3 py-2 last:border-b-0', i === selected ? 'bg-surface-2' : 'bg-surface')}
            >
              <span className="flex items-baseline gap-2">
                <span data-testid="search-result-type" className="inline-flex w-24 flex-none items-center gap-1 self-center text-xs text-muted">
                  {/* T-046 (UC30): a project, area, note or meeting shows its type icon. */}
                  {isItemType(r.type) ? <ItemTypeIcon type={r.type} size={14} /> : null}
                  {t(TRASH_TYPE_LABELS[r.type])}
                </span>
                <span data-testid="search-result-title" className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">
                  <Marked segments={r.titleSegments} />
                </span>
                <span className="flex-none text-xs text-muted">{t(TIER_LABELS[r.tier])}</span>
              </span>
              {r.place || (r.open.page === 'task' && r.open.containerKind === 'inbox') ? (
                <span data-testid="search-result-place" className="pl-[6.5rem] text-xs text-muted">
                  {r.place ?? t('nav.inbox')}
                </span>
              ) : null}
              {r.snippet.length > 0 ? (
                <span data-testid="search-result-snippet" className="pl-[6.5rem] text-[13px] text-fg">
                  <Marked segments={r.snippet} />
                </span>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
