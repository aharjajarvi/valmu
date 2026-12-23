// The journal (task T-015 O5; spec UC14 "one page per day. It shows the free-text diary, today's
// completed tasks (automatic) and meetings held. Lines can be turned into a task … keeping a
// back-link", § 6 Journal "Today page; diary text; auto list of completed tasks and meetings",
// § 6.1 `g j`). `/journal` is today in the workspace time zone; `/journal/$date` another day. The
// page of a date is created by its first save. Meetings held join with `T-017`.
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { PagePath } from '../shell/breadcrumb.tsx';
import { msg } from '@valmu/i18n';
import { addDays, type CalendarDate, isCalendarDate, isoWeekday } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useTree } from '../containers/data.ts';
import { itemPath } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useTaskWrites } from '../tasks/data.ts';
import { useDateLabel, useToday } from '../tasks/fields.tsx';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useAutosave } from './autosave.ts';
import { useJournal, useNoteWrites } from './data.ts';
import { NoteTextEditor } from './NoteTextEditor.tsx';
import { JournalMeetings } from '../meetings/JournalMeetings.tsx';

/** ISO weekdays, Monday first (spec § 6.2 "the week starts on Monday"). */
const WEEKDAYS = [
  msg('journal.weekday.1'),
  msg('journal.weekday.2'),
  msg('journal.weekday.3'),
  msg('journal.weekday.4'),
  msg('journal.weekday.5'),
  msg('journal.weekday.6'),
  msg('journal.weekday.7'),
] as const;

function Diary({ date }: { date: CalendarDate }) {
  const { t } = useI18n();
  const { journal } = useJournal(date);
  const writes = useNoteWrites();
  const server = useMemo(() => (journal ? { version: journal.note?.version ?? null, bodyMd: journal.note?.bodyMd ?? '' } : undefined), [journal]);
  const autosave = useAutosave({
    server,
    save: async (base, bodyMd, merge) => {
      const saved = await writes.saveJournal(date, base, bodyMd, merge);
      return { version: saved.version, bodyMd: saved.bodyMd };
    },
    fetchCurrent: async () => {
      const page = await writes.fetchJournal(date);
      return page ? { version: page.version, bodyMd: page.bodyMd } : null;
    },
  });
  const tasks = useTaskWrites();
  const { tree } = useTree();
  // A task from a line goes to the Inbox, since a journal page has no project (spec § 5). A page
  // that is not saved yet is saved first, so the task can name it as its source.
  const lineToTask = useCallback(
    async (title: string) => {
      let pageId = journal?.note?.id;
      if (!pageId) {
        await autosave.flush();
        const page = (await writes.fetchJournal(date)) ?? (await writes.saveJournal(date, null, autosave.text ?? '', false));
        pageId = page.id;
      }
      const inbox = tree?.inbox.id;
      if (!inbox) return null;
      const task = await tasks.create({ containerId: inbox, title, sourceRef: pageId });
      return { id: task.id, title: task.title };
    },
    [journal, autosave, writes, date, tree, tasks],
  );

  return (
    <section className="flex flex-col gap-1.5" aria-labelledby="journal-diary">
      <h2 id="journal-diary" className="text-sm font-semibold text-muted">
        {t('journal.diary')}
      </h2>
      <NoteTextEditor autosave={autosave} label={t('journal.diary')} testId="journal-editor"
        readOnly={false}
        lineToTask={lineToTask}
        actionItemsOf={journal?.note ? { entity: 'note', id: journal.note.id } : null}
        attachTo={journal?.note ? { entity: 'note', id: journal.note.id } : null}
        saveShortcuts
      />
    </section>
  );
}

function Completed({ date }: { date: CalendarDate }) {
  const { t } = useI18n();
  const { journal } = useJournal(date);
  const { tree } = useTree();
  const tasks = useTaskEditor();
  const items = new Map([...(tree?.items ?? []).map((i) => [i.id, i] as const), ...(tree ? [[tree.inbox.id, tree.inbox] as const] : [])]);
  return (
    <section className="flex flex-col gap-1.5" aria-labelledby="journal-completed">
      <h2 id="journal-completed" className="text-sm font-semibold text-muted">
        {t('journal.completed')}
      </h2>
      {journal && journal.completedTasks.length === 0 ? <p className="text-sm text-muted">{t('journal.completedNone')}</p> : null}
      <ul data-testid="journal-completed" className="flex flex-col gap-0.5">
        {(journal?.completedTasks ?? []).map((task) => {
          const item = items.get(task.containerId);
          return (
            <li key={task.id} data-testid="journal-completed-task" className="flex flex-wrap items-baseline gap-2 text-[13px]">
              <span aria-hidden="true" className="text-ok">
                ✓
              </span>
              <button type="button" className="text-fg hover:underline" onClick={() => tasks.openEdit(task.id)}>
                {task.title}
              </button>
              {item ? (
                item.kind === 'inbox' ? (
                  <Link to="/inbox" className="text-muted underline">
                    {t('nav.inbox')}
                  </Link>
                ) : (
                  <Link to={itemPath(item)} className="text-muted underline">
                    {item.name}
                  </Link>
                )
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function JournalScreen() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { date?: string };
  const today = useToday();
  const date = (params.date && isCalendarDate(params.date) ? params.date : today) as CalendarDate;
  const navigate = useNavigate();
  const dateLabel = useDateLabel();
  const go = (d: CalendarDate) => void navigate({ to: d === today ? '/journal' : `/journal/${d}` });
  return (
    <div data-testid="journal-screen" data-date={date} className="flex flex-col gap-3">
      {/* T-044: Journal for today's page, Journal › date for another day. */}
      <PagePath parts={params.date ? [{ label: t('nav.journal'), to: '/journal' }, { label: dateLabel(date) }] : [{ label: t('nav.journal') }]} nav="journal" />
      <h1 className="text-xl font-bold">{t('nav.journal')}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" data-testid="journal-prev" aria-label={t('journal.previous')} onClick={() => go(addDays(date, -1))}>
          ←
        </Button>
        <h2 data-testid="journal-date" className="min-w-48 text-center text-base font-semibold">
          {`${t(WEEKDAYS[isoWeekday(date) - 1] ?? WEEKDAYS[0])} ${dateLabel(date)}`}
        </h2>
        <Button size="sm" data-testid="journal-next" aria-label={t('journal.next')} onClick={() => go(addDays(date, 1))}>
          →
        </Button>
        {date === today ? null : (
          <Button size="sm" data-testid="journal-today" onClick={() => go(today)}>
            {t('journal.today')}
          </Button>
        )}
      </div>
      <Diary key={date} date={date} />
      <Completed date={date} />
      {/* T-017: the meetings held that day (UC14); nothing while the feature `meetings` is off. */}
      <JournalMeetings date={date} />
    </div>
  );
}
