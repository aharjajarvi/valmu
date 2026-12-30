// The page of a meeting (task T-017; spec § 6 "Meeting: Agenda from series backlog (discussed / carry
// over), notes editor, decisions, action items → tasks with owner picker", § 6.1 Meeting `d` / `c`,
// UC5, UC31 "Action items to tasks"). `/meetings/$meetingId`.
//
// Run with the keyboard: Tab reaches the agenda (one stop), `↓ ↑` or `j k` move between topics, `d`
// ticks the topic discussed and `c` carried over (again: clears the tick), then the next open topic
// is selected. The notes are the one editor of T-015, saved as typed; "Line → task" turns the line at
// the cursor into a task in the meeting's project (or the Inbox) after the owner picker, and the line
// gets a link that shows the task's live status. Decisions are typed into one field and `Enter`.
//
// T-020 (spec UC31): the type switch makes the meeting a note under the same ID (its attendees,
// series and agenda outcomes are kept, hidden); a meeting without a project stands alone in a folder
// and can be turned into a project. A meeting switched to a note opens as the note.
//
// T-044: the path of the breadcrumb is Meetings › series › date for a meeting of a series, Projects ›
// folders › project › Notes and meetings › title for one of a project or area, Projects › folders ›
// title for a standalone one. The project or area of the meeting stays marked in the sidebar.
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { msg } from '@valmu/i18n';
import type { AgendaItem, AgendaOutcome, Decision, Meeting, MeetingDetailResponse } from '@valmu/schema';
import { isCalendarDate, MEETING_LOCATION_MAX } from '@valmu/schema';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useTree } from '../containers/data.ts';
import { ItemFieldsAndLinks } from '../custom-fields/ItemFields.tsx';
import { itemPath } from '../containers/labels.tsx';
import type { LineToTask } from '../editor/text.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { type Autosave, useAutosave } from '../notes/autosave.ts';
import { NoteTextEditor } from '../notes/NoteTextEditor.tsx';
import { usePeople } from '../people/data.ts';
import { PersonPicker, type PickedTarget } from '../people/PersonPicker.tsx';
import { FeatureOff } from '../shell/EmptyScreen.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { useTaskWrites } from '../tasks/data.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { useMeeting, useMeetingsEnabled, useMeetingWrites } from './data.ts';
import { errorMessage, AttendeeList, OUTCOME_LABELS, OUTCOME_SYMBOLS, ProjectSelect, seriesPath, useItemName, useLinkableItems } from './parts.tsx';
import { HistoryPanel } from '../history/HistoryPanel.tsx';
import { MeetingPrint } from '../print/layouts.tsx';
import { PrintBar } from '../print/PrintView.tsx';
import type { PickOwner } from '../standalone/actionItems.tsx';
import { useStandaloneWrites } from '../standalone/data.ts';
import { FolderSelect, TurnIntoProjectButton } from '../standalone/parts.tsx';
import { type Crumb, itemTabPath, PagePath, useContainerCrumbs, useFolderCrumbs } from '../shell/breadcrumb.tsx';

/** A write that starts from the meeting as stored now. */
type MeetingWrite = (current: Meeting) => Promise<unknown>;

function Header({ meeting, seriesName, onError }: { meeting: Meeting; seriesName: string | null; onError(text: string | null): void }) {
  const { t } = useI18n();
  const writes = useMeetingWrites();
  const navigate = useNavigate();
  const items = useLinkableItems();
  const ids = { title: useId(), date: useId(), location: useId(), project: useId(), trash: useId(), type: useId() };
  const standalone = useStandaloneWrites();
  const [title, setTitle] = useState(meeting.title);
  const [confirm, setConfirm] = useState(false);
  const readOnly = meeting.deletedAt !== null;
  const linked = items.find((i) => i.id === meeting.containerId);
  useEffect(() => setTitle(meeting.title), [meeting.title]);
  const [location, setLocation] = useState(meeting.location ?? '');
  useEffect(() => setLocation(meeting.location ?? ''), [meeting.location]);

  // Each change is one write on the current version (read again, since the notes may have saved meanwhile).
  const patch = async (values: { title?: string; date?: string; containerId?: string | null; folderId?: string | null; attendeeIds?: string[]; location?: string | null }) => {
    onError(null);
    try {
      const current = await writes.fetchMeeting(meeting.id);
      await writes.updateMeeting(current, values, false);
    } catch (err) {
      onError(t(errorMessage(err)));
    }
  };

  // T-066: a change of the free-text attendees starts from the stored list, after the change before it
  // is answered, so two names typed one after the other are both kept.
  const guestTail = useRef(Promise.resolve());
  const changeGuests = (write: MeetingWrite) => {
    onError(null);
    guestTail.current = guestTail.current.then(async () => {
      try {
        await write(await writes.fetchMeeting(meeting.id));
      } catch (err) {
        onError(t(errorMessage(err)));
      }
    });
  };

  // T-020: meeting → note under the same ID; the note page opens.
  const switchToNote = async () => {
    onError(null);
    try {
      const current = await writes.fetchMeeting(meeting.id);
      // The page then opens the note (the effect of MeetingPage on `switchedTo`).
      await standalone.switchType('meeting', meeting.id, current.version);
    } catch (err) {
      onError(t(errorMessage(err)));
    }
  };

  return (
    <section data-testid="meeting-header" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <label htmlFor={ids.type} className="text-muted">
          {t('meetings.standalone.type')}
        </label>
        <select
          id={ids.type}
          data-testid="meeting-type"
          className={fieldClass}
          value="meeting"
          disabled={readOnly}
          onChange={(e) => {
            if (e.target.value === 'note') void switchToNote();
          }}
        >
          <option value="meeting">{t('meetings.standalone.asMeeting')}</option>
          <option value="note">{t('meetings.standalone.asNote')}</option>
        </select>
        {meeting.seriesId ? (
          <Link data-testid="meeting-series" to={seriesPath(meeting.seriesId)} className="text-muted underline">
            {seriesName ?? ''}
          </Link>
        ) : null}
        <label htmlFor={ids.date} className="text-muted">
          {t('meeting.field.date')}
        </label>
        <input
          id={ids.date}
          type="date"
          data-testid="meeting-date"
          className={cn(fieldClass, 'w-44')}
          value={meeting.date}
          disabled={readOnly}
          onChange={(e) => {
            if (isCalendarDate(e.target.value)) void patch({ date: e.target.value });
          }}
        />
        <span className="flex items-center gap-2">
          <label htmlFor={ids.location} className="text-muted">
            {t('meeting.field.location')}
          </label>
          <input
            id={ids.location}
            data-testid="meeting-location"
            className={cn(fieldClass, 'w-56')}
            maxLength={MEETING_LOCATION_MAX}
            readOnly={readOnly}
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            onBlur={() => {
              if (!readOnly && location.trim() !== (meeting.location ?? '')) void patch({ location: location.trim() === '' ? null : location.trim() });
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
        </span>
        <span className="flex items-center gap-2">
          <label htmlFor={ids.project} className="text-muted">
            {t('meeting.field.project')}
          </label>
          <ProjectSelect id={ids.project} value={meeting.containerId} disabled={readOnly} label={t('meeting.field.project')} testId="meeting-project" onChange={(containerId) => void patch({ containerId })} />
        </span>
        {linked ? (
          <Link data-testid="meeting-project-link" to={itemPath({ id: linked.id, kind: linked.kind === 'area' ? 'area' : 'project' })} className="text-muted underline">
            {linked.name}
          </Link>
        ) : null}
        {meeting.containerId === null ? (
          <FolderSelect value={meeting.folderId} disabled={readOnly} testId="meeting-folder" onChange={(folderId) => void patch({ folderId })} />
        ) : null}
        {meeting.containerId === null && !readOnly ? (
          <TurnIntoProjectButton entity="meeting" id={meeting.id} current={async () => (await writes.fetchMeeting(meeting.id)).version} onError={onError} />
        ) : null}
        {readOnly ? null : (
          <Button size="sm" data-testid="meeting-trash" aria-haspopup="dialog" onClick={() => setConfirm(true)}>
            {t('meeting.trash.button')}
          </Button>
        )}
      </div>
      <label htmlFor={ids.title} className="sr-only">
        {t('meeting.field.title')}
      </label>
      <input
        id={ids.title}
        data-testid="meeting-title"
        readOnly={readOnly}
        maxLength={500}
        className="rounded-md border border-line bg-surface px-2 py-1 text-xl font-bold text-fg"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => {
          if (title.trim() !== '' && title.trim() !== meeting.title) void patch({ title: title.trim() });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {readOnly ? (
        <p role="status" className="text-[13px] text-danger">
          {t('meeting.inTrash')}
        </p>
      ) : null}
      <h2 className="text-sm font-semibold">{t('meeting.attendees')}</h2>
      <AttendeeList
        ids={meeting.attendeeIds}
        disabled={readOnly}
        testId="meeting-attendees"
        onChange={(attendeeIds) => void patch({ attendeeIds })}
        guests={{
          names: meeting.guestNames,
          onAdd: (name) => changeGuests((m) => writes.updateMeeting(m, { guestNames: [...m.guestNames, name] }, false)),
          onRemove: (name) => changeGuests((m) => writes.updateMeeting(m, { guestNames: m.guestNames.filter((n) => n !== name) }, false)),
          onAddToPeople: (name) => changeGuests((m) => writes.guestToPerson(m, name)),
        }}
      />
      <Dialog open={confirm} onClose={() => setConfirm(false)} labelledBy={ids.trash} testId="meeting-trash-confirm" className="w-[min(480px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3 p-4">
          <h2 id={ids.trash} className="font-bold">
            {t('meeting.trash.title')}
          </h2>
          <div className="flex gap-2">
            <Button data-testid="meeting-trash-cancel" onClick={() => setConfirm(false)}>
              {t('meeting.cancel')}
            </Button>
            <Button
              variant="primary"
              data-testid="meeting-trash-yes"
              onClick={() =>
                void (async () => {
                  setConfirm(false);
                  try {
                    const current = await writes.fetchMeeting(meeting.id);
                    await writes.deleteMeeting(current);
                    await navigate({ to: meeting.seriesId ? seriesPath(meeting.seriesId) : '/meetings' });
                  } catch (err) {
                    onError(t(errorMessage(err)));
                  }
                })()
              }
            >
              {t('meeting.trash.confirm')}
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}

/** The agenda (UC5): the topics of the backlog with their outcome in this meeting, ticked with `d` and `c`. */
function Agenda({ detail, onError }: { detail: MeetingDetailResponse; onError(text: string | null): void }) {
  const { t } = useI18n();
  const writes = useMeetingWrites();
  const itemName = useItemName();
  const readOnly = detail.meeting.deletedAt !== null;
  const [items, setItems] = useState<AgendaItem[]>(detail.agenda);
  const [selectedId, setSelectedId] = useState<string | null>(detail.agenda[0]?.topic.id ?? null);
  const listRef = useRef<HTMLUListElement>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());
  // Ticks faster than the server answers (T-018 D2): each tick is shown at once and sent after the
  // one before it has been answered, so the server applies them in the order of the keys. An answer,
  // or a refetch of the meeting, holds the state of the moment it was read, so while a tick is still
  // on its way neither may replace the list: it would undo the later ticks on the screen, and a `d` or
  // `c` pressed then would set the opposite of what the server has. The answer to the last tick is
  // shown when no tick is left.
  const inFlight = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const serverAgenda = useRef(detail.agenda);
  serverAgenda.current = detail.agenda;
  useEffect(() => {
    if (inFlight.current === 0) setItems(detail.agenda);
  }, [detail.agenda]);
  const selected = items.find((i) => i.topic.id === selectedId) ? selectedId : (items[0]?.topic.id ?? null);

  const select = (id: string | null) => {
    setSelectedId(id);
    if (id) requestAnimationFrame(() => rows.current.get(id)?.focus());
  };
  const inAgenda = () => listRef.current?.contains(document.activeElement) ?? false;

  const tick = async (item: AgendaItem, outcome: AgendaOutcome) => {
    if (readOnly) return;
    const next = item.outcome === outcome ? null : outcome;
    onError(null);
    // Shown at once; the server's answer replaces it.
    setItems((list) => list.map((x) => (x.topic.id === item.topic.id ? { ...x, outcome: next } : x)));
    const i = items.findIndex((x) => x.topic.id === item.topic.id);
    const after = items.slice(i + 1).find((x) => x.outcome === null);
    if (next !== null && after) select(after.topic.id);
    inFlight.current += 1;
    const sent = queue.current.then(() => writes.setOutcome(detail.meeting.id, item.topic.id, next));
    queue.current = sent.catch(() => undefined);
    let answer: AgendaItem[] | undefined;
    try {
      answer = (await sent).agenda;
    } catch (err) {
      onError(t(errorMessage(err)));
    } finally {
      inFlight.current -= 1;
      // A failed last tick shows the meeting as the server has it (the write refetched it).
      if (inFlight.current === 0) setItems(answer ?? serverAgenda.current);
    }
  };
  const move = (direction: -1 | 1) => {
    if (!inAgenda() || items.length === 0) return;
    const i = items.findIndex((x) => x.topic.id === selected);
    const j = Math.min(items.length - 1, Math.max(0, i + direction));
    select(items[j]?.topic.id ?? null);
  };
  const onSelected = (outcome: AgendaOutcome) => {
    if (!inAgenda()) return;
    const item = items.find((x) => x.topic.id === selected);
    if (item) void tick(item, outcome);
  };
  useShortcut('list.down', () => move(1));
  useShortcut('list.up', () => move(-1));
  useShortcut('meeting.discussed', () => onSelected('discussed'));
  useShortcut('meeting.carriedOver', () => onSelected('carried'));

  return (
    <section data-testid="meeting-agenda" className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('agenda.title')}</h2>
      <p className="text-xs text-muted">{t('agenda.keys')}</p>
      {items.length === 0 ? (
        <p data-testid="agenda-empty" className="text-[13px] text-muted">
          {detail.latest ? t('agenda.empty') : t('agenda.emptyRecord')}
        </p>
      ) : null}
      <ul ref={listRef} aria-label={t('agenda.title')} className="flex flex-col rounded-md border border-line">
        {items.map((item) => {
          const state = item.outcome ?? 'open';
          const project = itemName(item.topic.containerId);
          return (
            <li
              key={item.topic.id}
              ref={(el) => {
                if (el) rows.current.set(item.topic.id, el);
                else rows.current.delete(item.topic.id);
              }}
              tabIndex={item.topic.id === selected ? 0 : -1}
              data-testid="agenda-topic"
              data-topic-id={item.topic.id}
              data-outcome={state}
              aria-current={item.topic.id === selected ? 'true' : undefined}
              onFocus={() => setSelectedId(item.topic.id)}
              className={cn(
                'flex min-h-8 flex-wrap items-center gap-2 border-b border-line px-2 py-0.5 text-[13px] last:border-b-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                item.topic.id === selected ? 'bg-surface-2' : 'bg-surface',
              )}
            >
              <span data-testid="agenda-topic-outcome" className="w-28 flex-none text-xs text-muted">
                {`${OUTCOME_SYMBOLS[state]} ${t(OUTCOME_LABELS[state])}`}
              </span>
              <span data-testid="agenda-topic-text" className={cn('min-w-0 flex-1 truncate', item.outcome === 'discussed' && 'text-muted')}>
                {item.topic.text}
              </span>
              {project ? <span className="text-xs text-muted">{project}</span> : null}
              {item.topic.carriedCount > 0 ? <span className="text-xs text-muted">{`${OUTCOME_SYMBOLS.carried} ${t('agenda.carriedCount', { count: item.topic.carriedCount })}`}</span> : null}
              {readOnly ? null : (
                <span className="flex gap-1">
                  <Button size="sm" tabIndex={-1} data-testid="agenda-discussed" aria-pressed={item.outcome === 'discussed'} onClick={() => void tick(item, 'discussed')}>
                    {t('agenda.outcome.discussed')}
                  </Button>
                  <Button size="sm" tabIndex={-1} data-testid="agenda-carried" aria-pressed={item.outcome === 'carried'} onClick={() => void tick(item, 'carried')}>
                    {t('agenda.outcome.carried')}
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Decisions of the meeting (spec § 5 `Decision`): one field, `Enter` records; the project is the meeting's unless chosen. */
function Decisions({ meeting, decisions, onError }: { meeting: Meeting; decisions: Decision[]; onError(text: string | null): void }) {
  const { t } = useI18n();
  const writes = useMeetingWrites();
  const itemName = useItemName();
  const ids = { text: useId(), project: useId() };
  const [text, setText] = useState('');
  const [containerId, setContainerId] = useState<string | null | undefined>(undefined);
  const readOnly = meeting.deletedAt !== null;
  const project = containerId === undefined ? meeting.containerId : containerId;

  const record = async () => {
    if (text.trim() === '') return;
    onError(null);
    try {
      await writes.createDecision({ meetingId: meeting.id, text: text.trim(), containerId: project });
      setText('');
    } catch (err) {
      onError(t(errorMessage(err)));
    }
  };

  return (
    <section data-testid="meeting-decisions" className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('meeting.decisions')}</h2>
      {decisions.length === 0 ? <p className="text-[13px] text-muted">{t('meeting.decisions.none')}</p> : null}
      <ul aria-label={t('meeting.decisions')} className="flex flex-col gap-1">
        {decisions.map((d) => (
          <li key={d.id} data-testid="decision" className="flex items-center gap-2 rounded-md border border-line bg-surface px-2 py-1 text-[13px]">
            <span data-testid="decision-text" className="min-w-0 flex-1">
              {d.text}
            </span>
            {d.containerId ? <span className="text-xs text-muted">{itemName(d.containerId) ?? t('meeting.project.gone')}</span> : null}
            {readOnly ? null : (
              <IconButton
                icon={Trash2}
                data-testid="decision-trash"
                label={t('meeting.decision.trash', { text: d.text })}
                onClick={() =>
                  void writes.deleteDecision(d).catch((err: unknown) => {
                    onError(t(errorMessage(err)));
                  })
                }
              />
            )}
          </li>
        ))}
      </ul>
      {readOnly ? null : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void record();
          }}
        >
          <label htmlFor={ids.text} className="text-xs text-muted">
            {t('meeting.decision.new')}
          </label>
          <input id={ids.text} data-testid="decision-new" className={cn(fieldClass, 'w-80')} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
          <label htmlFor={ids.project} className="text-xs text-muted">
            {t('meeting.field.project')}
          </label>
          <ProjectSelect id={ids.project} value={project} onChange={setContainerId} label={t('meeting.field.project')} testId="decision-project" />
          <Button type="submit" size="sm" data-testid="decision-save" disabled={text.trim() === ''}>
            {t('meeting.decision.save')}
          </Button>
        </form>
      )}
    </section>
  );
}

/** The owner picker of an action item (spec § 6 "action items → tasks with owner picker"): resolves the chosen owner, or undefined when cancelled. */
function OwnerDialog({ ask, onDone }: { ask: { title: string } | null; onDone(owner: string | null | undefined): void }) {
  const { t } = useI18n();
  const titleId = useId();
  const { data } = usePeople();
  const [owner, setOwner] = useState<PickedTarget>(null);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (ask) {
      setOwner(data?.mePersonId ? { kind: 'person', id: data.mePersonId } : null);
      setTouched(false);
    }
  }, [ask, data?.mePersonId]);
  const chosen: PickedTarget = touched ? owner : data?.mePersonId ? { kind: 'person', id: data.mePersonId } : owner;
  return (
    <Dialog open={ask !== null} onClose={() => onDone(undefined)} labelledBy={titleId} testId="action-item-dialog" className="w-[min(520px,calc(100vw-32px))]">
      {ask ? (
        <form
          className="flex flex-col gap-3 p-4"
          onSubmit={(e) => {
            e.preventDefault();
            onDone(chosen?.kind === 'person' ? chosen.id : null);
          }}
        >
          <h2 id={titleId} className="font-bold">
            {t('meeting.action.title')}
          </h2>
          <p data-testid="action-item-title" className="text-sm">
            {ask.title}
          </p>
          <PersonPicker
            value={chosen}
            label={t('meeting.action.owner')}
            testId="action-item-owner"
            autoFocus
            onChange={(target) => {
              setTouched(true);
              setOwner(target);
            }}
          />
          <div className="flex gap-2">
            <Button type="submit" variant="primary" data-testid="action-item-create">
              {t('meeting.action.create')}
            </Button>
            <Button data-testid="action-item-cancel" onClick={() => onDone(undefined)}>
              {t('meeting.cancel')}
            </Button>
          </div>
        </form>
      ) : null}
    </Dialog>
  );
}

function useMeetingAutosave(meeting: Meeting): Autosave {
  const writes = useMeetingWrites();
  const server = useMemo(() => ({ version: meeting.version as number | null, bodyMd: meeting.bodyMd }), [meeting.version, meeting.bodyMd]);
  const id = meeting.id;
  return useAutosave({
    server,
    save: async (base, bodyMd, merge) => {
      const saved = await writes.updateMeeting({ id, version: base ?? 0 }, { bodyMd }, merge);
      return { version: saved.version, bodyMd: saved.bodyMd };
    },
    fetchCurrent: async () => {
      const current = await writes.fetchMeeting(id);
      return { version: current.version, bodyMd: current.bodyMd };
    },
  });
}

/** The notes (the one editor of T-015) and action items to tasks (UC31): the task goes to the meeting's project or the Inbox, names the meeting, and the line links to it. */
function Notes({ meeting }: { meeting: Meeting }) {
  const { t } = useI18n();
  const autosave = useMeetingAutosave(meeting);
  const tasks = useTaskWrites();
  const { tree } = useTree();
  const [ask, setAsk] = useState<{ title: string; resolve(owner: string | null | undefined): void } | null>(null);
  const pickOwner = useCallback<PickOwner>((title) => {
    return new Promise((resolve) => setAsk({ title, resolve }));
  }, []);
  const lineToTask = useCallback<LineToTask>(
    async (title) => {
      const containerId = meeting.containerId ?? tree?.inbox.id;
      if (!containerId) return null;
      const owner = await pickOwner(title);
      if (owner === undefined) return null;
      const task = await tasks.create({ containerId, title, sourceRef: meeting.id, ownerPersonId: owner });
      return { id: task.id, title: task.title };
    },
    [meeting.containerId, meeting.id, tree, tasks, pickOwner],
  );
  return (
    <section data-testid="meeting-notes" className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('meeting.notes')}</h2>
      <p className="text-xs text-muted">{t('meeting.action.hint')}</p>
      <NoteTextEditor autosave={autosave} label={t('meeting.notes')} testId="meeting-editor"
        readOnly={meeting.deletedAt !== null}
        lineToTask={lineToTask}
        actionItemsOf={{ entity: 'meeting', id: meeting.id }}
        actionItemsPanel
        pickOwner={pickOwner}
        attachTo={{ entity: 'meeting', id: meeting.id }}
        saveShortcuts
      />
      <OwnerDialog
        ask={ask}
        onDone={(owner) => {
          ask?.resolve(owner);
          setAsk(null);
        }}
      />
    </section>
  );
}

export function MeetingPage() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { meetingId?: string };
  const enabled = useMeetingsEnabled();
  const { data, isError } = useMeeting(params.meetingId ?? '');
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const switchedTo = data?.meeting.switchedTo ?? null;
  const containerCrumbs = useContainerCrumbs();
  const folderCrumbs = useFolderCrumbs();
  const { formatCalendarDate } = useI18n();

  useEffect(() => {
    // T-020: the item is a note now (switched here, in another tab, or by an undo).
    if (switchedTo === 'note' && params.meetingId) void navigate({ to: `/notes/${encodeURIComponent(params.meetingId)}`, replace: true });
  }, [switchedTo, params.meetingId, navigate]);

  // A disabled feature disappears completely (spec § 3.1); its routes answer "feature disabled".
  if (!enabled) return <FeatureOff label={msg('nav.meetings')} />;
  if (isError) return <h1 className="text-xl font-bold">{t('meeting.notFound')}</h1>;
  if (!data || data.meeting.switchedTo) return <p className="text-sm text-muted">{t('meeting.loading')}</p>;
  // T-044: the path of the meeting (spec § 6 "Breadcrumb").
  const { meeting } = data;
  const dateText = isCalendarDate(meeting.date) ? formatCalendarDate(meeting.date) : meeting.date;
  const title = meeting.title.trim() === '' ? dateText : meeting.title;
  const linked = containerCrumbs(meeting.containerId);
  let parts: Crumb[];
  if (data.series) {
    parts = [{ label: t('nav.meetings'), to: '/meetings' }, { label: data.series.name, to: seriesPath(data.series.id) }, { label: dateText }];
  } else if (linked && linked.item.kind !== 'inbox') {
    parts = [...linked.crumbs, { label: t('project.tab.notes'), to: itemTabPath(linked.item, 'notes') }, { label: title }];
  } else if (meeting.containerId === null) {
    parts = [...folderCrumbs(meeting.folderId), { label: title }];
  } else {
    parts = [{ label: title }];
  }
  return (
    <div data-testid="meeting-page" data-meeting-id={data.meeting.id} data-latest={data.latest} className="flex flex-col gap-4">
      <PagePath parts={parts} title={data.series ? `${data.series.name} ${dateText}` : title} container={linked && linked.item.kind !== 'inbox' ? linked.item.id : null} nav="meetings" />
      <h1 className="sr-only">{data.meeting.title}</h1>
      {/* T-031: the print layout of the meeting notes. */}
      <PrintBar>
        <MeetingPrint meetingId={data.meeting.id} />
      </PrintBar>
      <Header meeting={data.meeting} seriesName={data.series?.name ?? null} onError={setError} />
      {error ? (
        <p role="alert" data-testid="meeting-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      {/* T-023: custom fields and links; nothing while the feature `custom-fields` is off. */}
      <ItemFieldsAndLinks entity="meeting" entityId={data.meeting.id} type="meeting" readOnly={data.meeting.deletedAt !== null} />
      <Agenda detail={data} onError={setError} />
      <Notes key={data.meeting.id} meeting={data.meeting} />
      <Decisions meeting={data.meeting} decisions={data.decisions} onError={setError} />
      <HistoryPanel key={`history-${data.meeting.id}`} entity="meeting" id={data.meeting.id} />
      {/* T-020: the history of the note this item was (read only; spec UC31 "version history kept"). */}
      {data.meeting.hasHiddenNote ? (
        <HistoryPanel
          key={`history-note-${data.meeting.id}`}
          entity="note"
          id={data.meeting.id}
          title={t('meetings.standalone.historyAsNote')}
          readOnly
          testId="history-panel-other"
        />
      ) : null}
    </div>
  );
}
