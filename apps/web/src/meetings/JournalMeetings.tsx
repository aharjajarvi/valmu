// The meetings held on a day, on its journal page (task T-017; spec UC14 "It shows the free-text diary,
// today's completed tasks (automatic) and meetings held", § 6 Journal). Nothing while the feature
// `meetings` is off, and nothing on a day without meetings.
import { Link } from '@tanstack/react-router';
import { useI18n } from '../i18n/context.tsx';
import { useMeetingsOn } from './data.ts';
import { meetingPath, OUTCOME_SYMBOLS } from './parts.tsx';

export function JournalMeetings({ date }: { date: string }) {
  const { t } = useI18n();
  const { data: meetings } = useMeetingsOn(date);
  if (!meetings || meetings.length === 0) return null;
  return (
    <section data-testid="journal-meetings" className="flex flex-col gap-1.5">
      <h3 className="text-sm font-semibold">{t('meeting.journal.title')}</h3>
      <ul className="flex flex-col gap-0.5">
        {meetings.map((m) => (
          <li key={m.id} data-testid="journal-meeting" className="flex flex-wrap items-baseline gap-2 text-[13px]">
            <Link to={meetingPath(m.id)} className="text-fg hover:underline">
              {m.title}
            </Link>
            <span className="text-xs text-muted">{`${OUTCOME_SYMBOLS.discussed} ${t('agenda.discussedCount', { count: m.discussed })} · ${OUTCOME_SYMBOLS.carried} ${t('agenda.carriedCount', { count: m.carried })}`}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
