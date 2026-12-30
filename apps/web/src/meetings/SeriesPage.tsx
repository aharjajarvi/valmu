// The page of a meeting series (task T-017; spec UC5 "Meeting series with an agenda backlog", UC25
// "Agenda topics in a meeting backlog are ordered the same way"): its name, cadence and default
// attendees; the backlog of queued topics in manual order (Up, Down, `Alt+↑/↓`), each with its project
// and how often it was carried over; a form to queue a topic; "New meeting"; and the meetings of the
// series, newest first, each with what was discussed and carried over in it (the record per date).
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { PagePath } from '../shell/breadcrumb.tsx';
import { msg } from '@valmu/i18n';
import { type AgendaTopic, MEETING_LOCATION_MAX, type MeetingSeries } from '@valmu/schema';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { itemPath } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { FeatureOff } from '../shell/EmptyScreen.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { fieldClass, useDateLabel, useToday } from '../tasks/fields.tsx';
import { useMeetingsEnabled, useMeetingWrites, useSeries } from './data.ts';
import { errorMessage, AttendeeList, meetingPath, OUTCOME_SYMBOLS, ProjectSelect, useLinkableItems } from './parts.tsx';

/** A write of the page; a refusal is shown as the page's error. */
type Action = () => Promise<unknown>;

function SeriesHeader({ series, onError }: { series: MeetingSeries; onError(text: string | null): void }) {
  const { t } = useI18n();
  const writes = useMeetingWrites();
  const navigate = useNavigate();
  const ids = { name: useId(), cadence: useId(), location: useId(), trash: useId() };
  const [name, setName] = useState(series.name);
  const [cadence, setCadence] = useState(series.cadence ?? '');
  const [location, setLocation] = useState(series.defaultLocation ?? '');
  const [confirm, setConfirm] = useState(false);
  const readOnly = series.deletedAt !== null;
  useEffect(() => setName(series.name), [series.name]);
  useEffect(() => setCadence(series.cadence ?? ''), [series.cadence]);
  useEffect(() => setLocation(series.defaultLocation ?? ''), [series.defaultLocation]);

  const patch = async (values: { name?: string; cadence?: string | null; defaultLocation?: string | null; defaultAttendeeIds?: string[] }) => {
    onError(null);
    try {
      await writes.updateSeries(series, values);
    } catch (err) {
      onError(t(errorMessage(err)));
    }
  };

  return (
    <section data-testid="series-header" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        <Link to="/meetings" className="text-muted underline">
          {t('nav.meetings')}
        </Link>
        <label htmlFor={ids.cadence} className="text-muted">
          {t('series.cadence')}
        </label>
        <input
          id={ids.cadence}
          data-testid="series-cadence"
          className={cn(fieldClass, 'w-56')}
          maxLength={200}
          readOnly={readOnly}
          value={cadence}
          onChange={(e) => setCadence(e.target.value)}
          onBlur={() => {
            if (cadence.trim() !== (series.cadence ?? '')) void patch({ cadence: cadence.trim() === '' ? null : cadence.trim() });
          }}
        />
        <label htmlFor={ids.location} className="text-muted">
          {t('series.defaultLocation')}
        </label>
        <input
          id={ids.location}
          data-testid="series-location"
          className={cn(fieldClass, 'w-56')}
          maxLength={MEETING_LOCATION_MAX}
          readOnly={readOnly}
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          onBlur={() => {
            if (!readOnly && location.trim() !== (series.defaultLocation ?? '')) void patch({ defaultLocation: location.trim() === '' ? null : location.trim() });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        {readOnly ? null : (
          <Button size="sm" data-testid="series-trash" aria-haspopup="dialog" onClick={() => setConfirm(true)}>
            {t('series.trash.button')}
          </Button>
        )}
      </div>
      <label htmlFor={ids.name} className="sr-only">
        {t('series.name')}
      </label>
      <input
        id={ids.name}
        data-testid="series-name"
        readOnly={readOnly}
        maxLength={200}
        className="rounded-md border border-line bg-surface px-2 py-1 text-xl font-bold text-fg"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => {
          if (name.trim() !== '' && name.trim() !== series.name) void patch({ name: name.trim() });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {readOnly ? (
        <p role="status" className="text-[13px] text-danger">
          {t('series.inTrash')}
        </p>
      ) : null}
      <h2 className="text-sm font-semibold">{t('series.defaultAttendees')}</h2>
      <AttendeeList ids={series.defaultAttendeeIds} disabled={readOnly} testId="series-attendees" onChange={(defaultAttendeeIds) => void patch({ defaultAttendeeIds })} />
      <Dialog open={confirm} onClose={() => setConfirm(false)} labelledBy={ids.trash} testId="series-trash-confirm" className="w-[min(480px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3 p-4">
          <h2 id={ids.trash} className="font-bold">
            {t('series.trash.title')}
          </h2>
          <div className="flex gap-2">
            <Button data-testid="series-trash-cancel" onClick={() => setConfirm(false)}>
              {t('meeting.cancel')}
            </Button>
            <Button
              variant="primary"
              data-testid="series-trash-yes"
              onClick={() =>
                void (async () => {
                  setConfirm(false);
                  try {
                    await writes.deleteSeries(series);
                    await navigate({ to: '/meetings' });
                  } catch (err) {
                    onError(t(errorMessage(err)));
                  }
                })()
              }
            >
              {t('series.trash.confirm')}
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}

function Backlog({ seriesId, topics, readOnly, onError }: { seriesId: string; topics: AgendaTopic[]; readOnly: boolean; onError(text: string | null): void }) {
  const { t } = useI18n();
  const writes = useMeetingWrites();
  const items = useLinkableItems();
  const ids = { text: useId(), project: useId() };
  const [text, setText] = useState('');
  const [containerId, setContainerId] = useState<string | null>(null);
  const rows = useRef(new Map<string, HTMLLIElement>());

  const run = async (action: Action) => {
    onError(null);
    try {
      await action();
    } catch (err) {
      onError(t(errorMessage(err)));
    }
  };
  // Up: after the topic two above (first when it becomes first); Down: after the next one.
  const move = (topic: AgendaTopic, direction: -1 | 1) => {
    const i = topics.findIndex((x) => x.id === topic.id);
    const j = i + direction;
    if (i < 0 || j < 0 || j >= topics.length) return;
    const afterId = direction === -1 ? (topics[i - 2]?.id ?? null) : (topics[i + 1]?.id ?? null);
    void run(() => writes.moveTopic(topic, afterId));
  };
  // `Alt+↑/↓` move the topic whose row has the focus (one of its buttons).
  const focused = () => topics.find((x) => rows.current.get(x.id)?.contains(document.activeElement));
  useShortcut('list.orderUp', () => {
    const topic = focused();
    if (topic) move(topic, -1);
  });
  useShortcut('list.orderDown', () => {
    const topic = focused();
    if (topic) move(topic, 1);
  });

  // T-037 O4 (finding F4 of T-032): the field empties at `Enter`, so text typed while the server
  // answers starts the next topic. The topics are sent in order, each after the previous one is
  // answered (as the ticks of D-046), so a slow answer neither swaps two topics nor joins them. A
  // topic the server refuses comes back into the field when the field is still empty.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const add = () => {
    const topicText = text.trim();
    if (topicText === '') return;
    setText('');
    const sent = queue.current.then(() =>
      run(async () => {
        try {
          await writes.createTopic({ seriesId, text: topicText, containerId });
        } catch (err) {
          setText((now) => (now === '' ? topicText : now));
          throw err;
        }
      }),
    );
    queue.current = sent.catch(() => undefined);
  };

  return (
    <section data-testid="series-backlog" className="flex flex-col gap-2">
      <h2 className="text-base font-semibold">{t('agenda.backlog')}</h2>
      {topics.length === 0 ? <p className="text-[13px] text-muted">{t('agenda.backlog.empty')}</p> : null}
      <ol aria-label={t('agenda.backlog')} className="flex flex-col rounded-md border border-line">
        {topics.map((topic, i) => (
          <li
            key={topic.id}
            ref={(el) => {
              if (el) rows.current.set(topic.id, el);
              else rows.current.delete(topic.id);
            }}
            data-testid="backlog-topic"
            data-topic-id={topic.id}
            className="flex min-h-8 flex-wrap items-center gap-2 border-b border-line bg-surface px-2 py-0.5 text-[13px] last:border-b-0"
          >
            <span data-testid="backlog-topic-text" className="min-w-0 flex-1 truncate">
              {topic.text}
            </span>
            {topic.containerId ? (
              <Link to={itemPath({ id: topic.containerId, kind: items.find((x) => x.id === topic.containerId)?.kind === 'area' ? 'area' : 'project' })} className="text-xs text-muted underline">
                {items.find((x) => x.id === topic.containerId)?.name ?? t('meeting.project.gone')}
              </Link>
            ) : null}
            {topic.carriedCount > 0 ? (
              <span data-testid="backlog-topic-carried" className="text-xs text-muted">
                {`${OUTCOME_SYMBOLS.carried} ${t('agenda.carriedCount', { count: topic.carriedCount })}`}
              </span>
            ) : null}
            {readOnly ? null : (
              <span className="flex gap-1">
                <IconButton icon={ArrowUp} data-testid="backlog-up" label={t('agenda.moveUp', { text: topic.text })} disabled={i === 0} onClick={() => move(topic, -1)} />
                <IconButton icon={ArrowDown} data-testid="backlog-down" label={t('agenda.moveDown', { text: topic.text })} disabled={i === topics.length - 1} onClick={() => move(topic, 1)} />
                <IconButton icon={Trash2} data-testid="backlog-trash" label={t('agenda.trash', { text: topic.text })} onClick={() => void run(() => writes.deleteTopic(topic))} />
              </span>
            )}
          </li>
        ))}
      </ol>
      {readOnly ? null : (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <label htmlFor={ids.text} className="text-xs text-muted">
            {t('agenda.add.text')}
          </label>
          <input id={ids.text} data-testid="backlog-new-text" className={cn(fieldClass, 'w-72')} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} />
          <label htmlFor={ids.project} className="text-xs text-muted">
            {t('agenda.add.project')}
          </label>
          <ProjectSelect id={ids.project} value={containerId} onChange={setContainerId} label={t('agenda.add.project')} testId="backlog-new-project" />
          <Button type="submit" size="sm" data-testid="backlog-new-save" disabled={text.trim() === ''}>
            {t('agenda.add.save')}
          </Button>
        </form>
      )}
    </section>
  );
}

export function SeriesPage() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { seriesId?: string };
  const seriesId = params.seriesId ?? '';
  const enabled = useMeetingsEnabled();
  const { data, isError } = useSeries(seriesId);
  const writes = useMeetingWrites();
  const navigate = useNavigate();
  const dateLabel = useDateLabel();
  const today = useToday();
  const dateId = useId();
  const [date, setDate] = useState<string>(today);
  const [error, setError] = useState<string | null>(null);

  // A disabled feature disappears completely (spec § 3.1); its routes answer "feature disabled".
  if (!enabled) return <FeatureOff label={msg('nav.meetings')} />;
  if (isError) return <h1 className="text-xl font-bold">{t('series.notFound')}</h1>;
  if (!data) return <p className="text-sm text-muted">{t('meeting.loading')}</p>;
  const readOnly = data.series.deletedAt !== null;

  const newMeeting = async () => {
    setError(null);
    try {
      const created = await writes.createMeeting({ seriesId: data.series.id, date });
      await navigate({ to: meetingPath(created.id) });
    } catch (err) {
      setError(t(errorMessage(err)));
    }
  };

  return (
    <div data-testid="series-page" data-series-id={data.series.id} className="flex flex-col gap-4">
      {/* T-044: Meetings › name. */}
      <PagePath parts={[{ label: t('nav.meetings'), to: '/meetings' }, { label: data.series.name }]} nav="meetings" />
      <h1 className="sr-only">{data.series.name}</h1>
      <SeriesHeader series={data.series} onError={setError} />
      {error ? (
        <p role="alert" data-testid="series-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      <Backlog seriesId={data.series.id} topics={data.topics} readOnly={readOnly} onError={setError} />
      <section data-testid="series-meetings" className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t('series.meetings')}</h2>
        {readOnly ? null : (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void newMeeting();
            }}
          >
            <label htmlFor={dateId} className="text-xs text-muted">
              {t('meeting.field.date')}
            </label>
            <input id={dateId} type="date" data-testid="series-new-meeting-date" className={cn(fieldClass, 'w-44')} value={date} onChange={(e) => setDate(e.target.value || today)} />
            <Button type="submit" variant="primary" size="sm" data-testid="series-new-meeting">
              {t('meeting.new')}
            </Button>
          </form>
        )}
        {data.meetings.length === 0 ? <p className="text-[13px] text-muted">{t('series.noMeetings')}</p> : null}
        <ul aria-label={t('series.meetings')} className="flex flex-col rounded-md border border-line">
          {data.meetings.map((m) => (
            <li key={m.id} data-testid="series-meeting" className="flex min-h-8 flex-wrap items-center gap-x-3 border-b border-line bg-surface px-2 py-0.5 text-[13px] last:border-b-0">
              <Link data-testid="series-meeting-link" data-meeting-id={m.id} to={meetingPath(m.id)} className="font-semibold hover:underline">
                {dateLabel(m.date)}
              </Link>
              <span className="min-w-0 flex-1 truncate">{m.title}</span>
              <span data-testid="series-meeting-counts" className="text-xs text-muted">
                {`${OUTCOME_SYMBOLS.discussed} ${t('agenda.discussedCount', { count: m.discussed })} · ${OUTCOME_SYMBOLS.carried} ${t('agenda.carriedCount', { count: m.carried })}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
