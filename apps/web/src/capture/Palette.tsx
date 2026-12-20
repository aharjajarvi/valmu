// The command palette (task T-012; spec § 6 "Command palette (`Ctrl+K`): quick capture, jump to any
// entity, run actions", § 3.1 "`Ctrl+K` → 'vaihda: <name>'"). One input: what is typed is matched
// against the screens, projects, areas, people, organizations, tasks and workspaces of the active
// workspace, and is also a capture with the same parser, chips and rules as the capture line.
// `Enter` runs the highlighted row. A line with capture tokens or a capture prefix has the capture
// row first; otherwise the best match is first and the capture row last. Notes, meetings and the
// actions of later features join with their tasks (T-015 and others). Tasks and notes come from the
// full-text search of T-028 (`search/data.ts`): by title first, then those found in their text.
// T-047: each listed section of Settings is an entry that opens it.
import { useNavigate } from '@tanstack/react-router';
import type { MessageKey } from '@valmu/i18n';
import { msg } from '@valmu/i18n';
import type { CaptureChoices, SearchType } from '@valmu/schema';
import { type KeyboardEvent, useId, useMemo, useRef, useState } from 'react';
import { Dialog } from '../components/ui/dialog.tsx';
import { ItemTypeIcon, type ItemType, itemPath } from '../containers/labels.tsx';
import { useTree } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { usePeople } from '../people/data.ts';
import { listedSections, settingsPath } from '../settings/sections.ts';
import { SCREENS } from '../shell/screens.ts';
import { errorMessage, useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useActiveWorkspace, useSwitchWorkspace } from '../workspace/active.ts';
import { anyEnabled } from '../workspace/selection.ts';
import { CaptureChips, useProblemText } from './Chips.tsx';
import { useSites } from '../sites/data.ts';
import { useMeetingWrites, useSeriesList } from '../meetings/data.ts';
import { seriesPath } from '../meetings/parts.tsx';
import { pickableSites } from '../sites/logic.ts';
import { useSearchResults } from '../search/data.ts';
import { useCaptureWorkspaces, useCreateSiteFromCapture, useCreateTagFromCapture, useNow } from './data.ts';
import { KIND_KEYS } from './labels.ts';
import { chooseFor, matchScore, type PaletteEntry, type PaletteKind, rankEntries, switchQuery, targetName } from './model.ts';
import { SuggestionList, useCapturePicker } from './Suggestions.tsx';
import { useCaptureModel, useSendCapture } from './use-capture.ts';

const OTHER_KIND_KEYS: Readonly<Record<'screen' | 'setting' | 'task' | 'note' | 'workspace' | 'series', MessageKey>> = {
  screen: msg('palette.kind.screen'),
  setting: msg('settings.palette.kind'),
  task: msg('palette.kind.task'),
  // T-015: notes, log entries and reference notes with a title.
  note: msg('editor.type.note'),
  workspace: msg('palette.kind.workspace'),
  // T-017: meeting series.
  series: msg('series.type'),
};

function kindKey(kind: PaletteKind): MessageKey {
  return kind === 'screen' || kind === 'setting' || kind === 'task' || kind === 'note' || kind === 'workspace' || kind === 'series' ? OTHER_KIND_KEYS[kind] : KIND_KEYS[kind];
}

/** T-046 (UC30): the palette kinds that are item types and show their type icon. */
function isItemType(kind: PaletteKind): kind is PaletteKind & ItemType {
  return kind === 'project' || kind === 'area' || kind === 'note';
}

/** T-028: the types the palette takes from the search: tasks and notes with their own page (not journal pages). */
const PALETTE_SEARCH_TYPES: readonly SearchType[] = ['task', 'note', 'log', 'reference'];
/** At most this many of them. */
const PALETTE_SEARCH_LIMIT = 20;

/** T-017: `topic` adds the typed text to the backlog of a series ("add to next meeting", UC5). */
type Row = { type: 'entry'; entry: PaletteEntry } | { type: 'capture' } | { type: 'topic'; seriesId: string; seriesName: string };

export function Palette({ open, onClose, onCaptured }: { open: boolean; onClose(): void; onCaptured(message: string): void }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} testId="palette" className="self-start mt-[12vh]">
      <PaletteBody titleId={titleId} onClose={onClose} onCaptured={onCaptured} title={t('palette.title')} />
    </Dialog>
  );
}

function PaletteBody({ titleId, title, onClose, onCaptured }: { titleId: string; title: string; onClose(): void; onCaptured(message: string): void }) {
  const { t } = useI18n();
  const listId = useId();
  const pickerId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const editor = useTaskEditor();
  const switchTo = useSwitchWorkspace();
  const active = useActiveWorkspace();
  const workspaces = useCaptureWorkspaces();
  const { tree } = useTree();
  const { data: people } = usePeople();
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [choices, setChoices] = useState<CaptureChoices>({});
  const [highlight, setHighlight] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = useNow();
  const model = useCaptureModel(text, choices, now);
  const send = useSendCapture();
  const problemText = useProblemText();
  const createSite = useCreateSiteFromCapture(model.workspace.id);
  // T-019: "create tag xyz" of an unknown `%xyz`, as in the capture line.
  const createTag = useCreateTagFromCapture(model.workspace.id);
  // T-013: the sites of the active workspace, while the feature `sites` is on; each opens its list of open tasks.
  const { sites } = useSites();
  // T-017: the meeting series, while the feature `meetings` is on: each opens its page, and the typed text can be queued on one.
  const { series } = useSeriesList();
  const meetingWrites = useMeetingWrites();
  // T-037 O3 (finding F16 of T-032): the picker of the capture line, so `#`, `+`, `@`, `>` and `%`
  // list their matches here too; `Tab` takes one. Not while the text is a "switch" command.
  const suggest = useCapturePicker({
    text,
    caret,
    data: switchQuery(text) === null ? model.data : undefined,
    choices,
    inputRef,
    onTaken: (taken) => {
      setText(taken.text);
      setChoices(taken.choices);
      setCaret(taken.caret);
    },
  });
  const sw = switchQuery(text);
  const taskQuery = sw === null && model.prefix === null ? text : '';
  // From two characters on, as the title search before T-028 did.
  const found = useSearchResults(active.id, taskQuery.trim().length >= 2 ? taskQuery : '', PALETTE_SEARCH_TYPES, PALETTE_SEARCH_LIMIT).data?.results;

  const entries = useMemo((): PaletteEntry[] => {
    const screens = SCREENS.filter((s) => s.built && anyEnabled(s.features, active.settings.features)).map((s): PaletteEntry => ({ kind: 'screen', id: s.id, name: t(s.label) }));
    const settings = listedSections(active.settings.features).map((s): PaletteEntry => ({ kind: 'setting', id: s.id, name: t(s.label) }));
    const items = (tree?.items ?? []).flatMap((i): PaletteEntry[] => (i.name !== null && i.kind !== 'inbox' ? [{ kind: i.kind, id: i.id, name: i.name }] : []));
    const persons = (people?.people ?? []).map((p): PaletteEntry => ({ kind: 'person', id: p.id, name: p.name }));
    const organizations = (people?.organizations ?? []).map((o): PaletteEntry => ({ kind: 'organization', id: o.id, name: o.name }));
    // T-028: a task or note found by its text, not its title, comes after every match by name.
    const fromSearch = (found ?? []).map((r): PaletteEntry => ({ kind: r.type === 'task' ? 'task' : 'note', id: r.id, name: r.title, fallbackScore: 4 }));
    const others = workspaces.filter((w) => !w.active).map((w): PaletteEntry => ({ kind: 'workspace', id: w.id, name: w.name }));
    const siteEntries = pickableSites(sites ?? []).map((s): PaletteEntry => ({ kind: 'site', id: s.id, name: s.name }));
    const seriesEntries = (series ?? []).map((s): PaletteEntry => ({ kind: 'series', id: s.id, name: s.name }));
    return [...screens, ...settings, ...items, ...persons, ...organizations, ...siteEntries, ...seriesEntries, ...fromSearch, ...others];
  }, [active.settings.features, tree, people, found, workspaces, sites, series, t]);

  const rows = useMemo((): Row[] => {
    if (text.trim() === '') return [];
    if (sw !== null) {
      return workspaces
        .filter((w) => !w.active && (sw === '' || matchScore(w.name, sw) !== null))
        .map((w): Row => ({ type: 'entry', entry: { kind: 'workspace', id: w.id, name: w.name } }));
    }
    if (model.prefix !== null) return [{ type: 'capture' }];
    const matches = rankEntries(entries, text).map((entry): Row => ({ type: 'entry', entry }));
    const tokens = (model.resolved?.chips.length ?? 0) > 0;
    // T-017: "add to next meeting" of each series, after the capture row (nothing while the feature is off).
    const topics = tokens ? [] : (series ?? []).map((s): Row => ({ type: 'topic', seriesId: s.id, seriesName: s.name }));
    return tokens ? [{ type: 'capture' }, ...matches] : [...matches, { type: 'capture' }, ...topics];
  }, [text, sw, workspaces, model.prefix, model.resolved, entries, series]);
  const selected = rows.length > 0 ? Math.min(highlight, rows.length - 1) : -1;

  const taskPath = (containerId: string): string => {
    const item = tree?.items.find((i) => i.id === containerId);
    return item && item.kind !== 'inbox' ? itemPath(item) : '/inbox';
  };

  const capture = async () => {
    const resolved = model.resolved;
    if (!resolved || busy) return;
    if (resolved.problems.length > 0) {
      setTried(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const [task] = await send(model, [{ rest: model.rest, choices, fields: resolved.fields }]);
      if (task) {
        const place = model.data && task.containerId !== model.data.inboxId ? targetName(model.data, { kind: 'project', id: task.containerId }) : t('nav.inbox');
        onCaptured(t('capture.created', { title: task.title, place }));
      }
      onClose();
    } catch (err) {
      setError(t(errorMessage(err)));
    } finally {
      setBusy(false);
    }
  };

  const run = async (row: Row) => {
    if (row.type === 'capture') {
      await capture();
      return;
    }
    if (row.type === 'topic') {
      const topicText = text.trim().slice(0, 500);
      setError(null);
      try {
        await meetingWrites.createTopic({ seriesId: row.seriesId, text: topicText });
        onCaptured(t('agenda.palette.added', { text: topicText, series: row.seriesName }));
        onClose();
      } catch (err) {
        setError(t(errorMessage(err)));
      }
      return;
    }
    const { kind, id } = row.entry;
    onClose();
    if (kind === 'workspace') {
      switchTo(id);
    } else if (kind === 'screen') {
      const screen = SCREENS.find((s) => s.id === id);
      if (screen) await navigate({ to: screen.path });
    } else if (kind === 'setting') {
      await navigate({ to: settingsPath(id) });
    } else if (kind === 'project' || kind === 'area') {
      await navigate({ to: itemPath({ id, kind }) });
    } else if (kind === 'person') {
      await navigate({ to: `/people/${id}` });
    } else if (kind === 'organization') {
      await navigate({ to: `/organizations/${id}` });
    } else if (kind === 'note') {
      await navigate({ to: `/notes/${id}` });
    } else if (kind === 'site') {
      await navigate({ to: `/sites/${id}` });
    } else if (kind === 'series') {
      await navigate({ to: seriesPath(id) });
    } else {
      const result = found?.find((x) => x.id === id);
      if (result?.open.page !== 'task') return;
      await navigate({ to: taskPath(result.open.containerId) });
      editor.openEdit(id);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (suggest.onKeyDown(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length > 0) setHighlight((selected + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const row = rows[selected];
      if (row) void run(row);
    } else if (e.key.toLowerCase() === 'k' && e.ctrlKey) {
      // The palette is open already; the browser's own Ctrl+K (its search) stays suppressed.
      e.preventDefault();
    }
  };

  const optionId = (i: number) => `${listId}-${i}`;
  const problem = tried && model.resolved ? problemText(model.resolved) : null;

  return (
    <div className="flex flex-col gap-2 p-3">
      <h2 id={titleId} className="sr-only">
        {title}
      </h2>
      <input
        ref={inputRef}
        data-testid="palette-input"
        role="combobox"
        aria-label={t('palette.input.label')}
        aria-expanded={rows.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={selected >= 0 ? optionId(selected) : undefined}
        placeholder={t('palette.input.placeholder')}
        autoComplete="off"
        spellCheck={false}
        // biome-ignore lint/a11y/noAutofocus: the palette opens for typing (spec § 6.1 Ctrl+K)
        autoFocus
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          suggest.reset();
          if (e.target.value.trim() === '') setChoices({});
          setHighlight(0);
          setTried(false);
          setError(null);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
        onKeyDown={onKeyDown}
        className="min-h-10 w-full rounded-md border border-line bg-surface px-3 text-sm text-fg placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      />
      {model.data ? <SuggestionList id={pickerId} state={suggest} data={model.data} optionId={(i) => `${pickerId}-${i}`} /> : null}
      {rows.length > 0 ? (
        <div id={listId} role="listbox" aria-label={t('palette.results.label')} data-testid="palette-results" className="m-0 flex list-none flex-col gap-px p-0">
          {rows.map((row, i) => (
            <div
              key={row.type === 'capture' ? 'capture' : row.type === 'topic' ? `topic-${row.seriesId}` : `${row.entry.kind}-${row.entry.id}`}
              id={optionId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={i === selected}
              data-testid="palette-option"
              data-kind={row.type === 'capture' ? 'capture' : row.type === 'topic' ? 'topic' : row.entry.kind}
              onMouseDown={(e) => {
                e.preventDefault();
                void run(row);
              }}
              onMouseMove={() => setHighlight(i)}
              className={cn('flex min-h-8 cursor-pointer items-center gap-2 rounded px-2 text-[13px]', i === selected ? 'bg-accent text-on-accent' : 'text-fg')}
            >
              {row.type === 'entry' && isItemType(row.entry.kind) ? <ItemTypeIcon type={row.entry.kind} className={i === selected ? 'text-on-accent' : undefined} /> : null}
              <span className="min-w-0 flex-1 truncate">
                {row.type === 'capture'
                  ? t('palette.capture', { title: model.resolved?.fields.title || model.rest })
                  : row.type === 'topic'
                    ? t('agenda.palette.add', { text: text.trim(), series: row.seriesName })
                    : row.entry.name}
              </span>
              <span className={cn('flex-none text-xs', i === selected ? 'text-on-accent' : 'text-muted')}>
                {row.type === 'capture' ? t('palette.kind.capture') : row.type === 'topic' ? t('agenda.type') : t(kindKey(row.entry.kind))}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="px-1 text-xs text-muted">{t('palette.hint')}</p>
      )}
      {sw === null && model.resolved && model.data ? (
        <CaptureChips
          resolved={model.resolved}
          data={model.data}
          workspaceName={model.workspace.active ? null : model.workspace.name}
          onChoose={(chip, target) => setChoices(chooseFor(choices, chip, target))}
          onCreateSite={(name) =>
            void createSite(name).then((failed) => {
              setError(failed ? t(failed) : null);
            })
          }
          onCreateTag={(name) =>
            void createTag(name).then((failed) => {
              setError(failed ? t(failed) : null);
            })
          }
          testId="palette-chips"
        />
      ) : null}
      {problem ? (
        <p role="alert" data-testid="palette-problem" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="palette-error" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
