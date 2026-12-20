// The Meetings screen (task T-017; spec § 6.1 `g m`, UC5): the meeting series of the active workspace,
// each with its queued topics and its newest meeting, and a form for a new series. A series opens its
// page (backlog, meetings); `Enter` on a focused link opens it.
import { EmptyState } from '../components/EmptyState.tsx';
import { Link, useNavigate } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass, useDateLabel } from '../tasks/fields.tsx';
import { useMeetingWrites, useSeriesList } from './data.ts';
import { errorMessage, seriesPath } from './parts.tsx';

export function MeetingsScreen() {
  const { t } = useI18n();
  const { series, isError } = useSeriesList();
  const dateLabel = useDateLabel();
  const writes = useMeetingWrites();
  const navigate = useNavigate();
  const nameId = useId();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    if (name.trim() === '') return;
    setError(null);
    try {
      const created = await writes.createSeries({ name: name.trim() });
      setName('');
      await navigate({ to: seriesPath(created.id) });
    } catch (err) {
      setError(t(errorMessage(err)));
    }
  };

  return (
    <div data-testid="meetings-screen" className="flex flex-col gap-3">
      <h1 className="text-xl font-bold">{t('nav.meetings')}</h1>
      <p className="text-[13px] text-muted">{t('series.intro')}</p>
      {isError ? <p className="text-sm text-danger">{t('meeting.error.load')}</p> : null}
      {series && series.length === 0 ? (
        <EmptyState
          testId="series-empty"
          heading={t('empty.meetings.heading')}
          text={t('empty.meetings.text')}
          action={
            <Button size="sm" data-testid="empty-series-new" onClick={() => document.getElementById(nameId)?.focus()}>
              {t('empty.meetings.create')}
            </Button>
          }
        />
      ) : null}
      <ul aria-label={t('series.list')} data-testid="series-list" className="flex flex-col rounded-md border border-line">
        {(series ?? []).map((s) => (
          <li key={s.id} data-testid="series-row" className="flex min-h-9 flex-wrap items-center gap-x-3 border-b border-line bg-surface px-2 py-1 text-[13px] last:border-b-0">
            <Link data-testid="series-link" data-series-id={s.id} to={seriesPath(s.id)} className="min-w-0 flex-1 truncate font-semibold hover:underline">
              {s.name}
            </Link>
            {s.cadence ? <span className="text-xs text-muted">{s.cadence}</span> : null}
            <span data-testid="series-queued" className="text-xs text-muted">
              {t('series.queued', { count: s.queuedTopics })}
            </span>
            <span className="text-xs text-muted">{s.latestMeeting ? t('series.latest', { date: dateLabel(s.latestMeeting.date) }) : t('series.noMeetings')}</span>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <label htmlFor={nameId} className="text-xs text-muted">
          {t('series.new.name')}
        </label>
        <input id={nameId} data-testid="series-new-name" className={cn(fieldClass, 'w-64')} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" size="sm" data-testid="series-new-save" disabled={name.trim() === ''}>
          {t('series.new.button')}
        </Button>
      </form>
      {error ? (
        <p role="alert" data-testid="series-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
