// The Notes tab of a project or area page (task T-015 O4; spec § 6 Project "Notes and meetings"
// tab, UC31 "newest first, with type, date, title and first line", UC12 reference notes): the notes
// and reference notes of the item, "+ Note" and "+ Reference note", and the notes and tasks that
// link to the item (spec § 5 `Link`: back-links). T-020 (spec UC31): the meetings linked to the item
// are listed with its notes, newest first, and "+ Meeting" makes a single meeting linked to it.
import { EmptyState } from '../components/EmptyState.tsx';
import { useNavigate } from '@tanstack/react-router';
import type { ContainerItem } from '@valmu/schema';
import { useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useTargetName } from '../editor/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { AddTopicButton } from '../meetings/AddTopic.tsx';
import { useMeetingsEnabled, useMeetingWrites } from '../meetings/data.ts';
import { entryPath, useEntries } from '../standalone/data.ts';
import { useDateLabel } from '../tasks/fields.tsx';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { ApiFailure, useBacklinks, useNoteWrites } from './data.ts';
import { NOTE_TYPE_LABELS, notePath } from './labels.ts';

/** The notes and tasks that link to an item. */
export function Backlinks({ itemId }: { itemId: string }) {
  const { t } = useI18n();
  const backlinks = useBacklinks(itemId);
  const name = useTargetName();
  const navigate = useNavigate();
  const tasks = useTaskEditor();
  if (!backlinks || backlinks.length === 0) return null;
  return (
    <section className="flex flex-col gap-1" data-testid="backlinks">
      <h3 className="text-xs font-semibold text-muted">{t('note.backlinks')}</h3>
      <ul className="flex flex-col gap-0.5">
        {backlinks.map((b) => (
          <li key={b.id} data-testid="backlink">
            <button
              type="button"
              className="text-left text-[13px] text-fg hover:underline"
              onClick={() =>
                b.entity === 'task'
                  ? tasks.openEdit(b.id)
                  : // T-017: a meeting whose notes link to the item (the server lists it only while the feature is on).
                    void navigate({ to: b.entity === 'meeting' ? `/meetings/${encodeURIComponent(b.id)}` : notePath({ id: b.id, type: b.noteType ?? 'note', date: b.date }) })
              }
            >
              {b.entity === 'task'
                ? t('note.backlinkTask', { title: b.title ?? '' })
                : b.entity === 'meeting'
                  ? t('meeting.backlink', { title: b.title ?? '', date: b.date ?? '' })
                  : name({ title: b.title, noteType: b.noteType, date: b.date })}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function NotesTab({ item }: { item: ContainerItem }) {
  const { t } = useI18n();
  const { entries, isError } = useEntries(item.id);
  const writes = useNoteWrites();
  const meetingWrites = useMeetingWrites();
  const meetingsOn = useMeetingsEnabled();
  const navigate = useNavigate();
  const dateLabel = useDateLabel();
  const name = useTargetName();
  const [error, setError] = useState(false);

  const create = async (type: 'note' | 'reference') => {
    setError(false);
    try {
      const note = await writes.create({ containerId: item.id, type });
      await navigate({ to: notePath(note) });
    } catch (err) {
      if (!(err instanceof ApiFailure)) throw err;
      setError(true);
    }
  };

  // T-020: a single meeting (no series), linked to this project or area, dated today.
  const createMeeting = async () => {
    setError(false);
    try {
      const meeting = await meetingWrites.createMeeting({ title: t('meetings.standalone.defaultTitle'), containerId: item.id });
      await navigate({ to: entryPath({ entity: 'meeting', id: meeting.id }) });
    } catch (err) {
      if (!(err instanceof ApiFailure)) throw err;
      setError(true);
    }
  };

  return (
    <div data-testid="notes-tab" className="flex flex-col gap-3">
      {item.deletedAt === null ? (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" data-testid="notes-new-note" onClick={() => void create('note')}>
            {t('note.new')}
          </Button>
          <Button size="sm" data-testid="notes-new-reference" onClick={() => void create('reference')}>
            {t('note.newReference')}
          </Button>
          {meetingsOn && item.kind !== 'inbox' ? (
            <Button size="sm" data-testid="notes-new-meeting" onClick={() => void createMeeting()}>
              {t('meetings.standalone.new')}
            </Button>
          ) : null}
          {/* T-017: "add to next meeting" (UC5); nothing while the feature `meetings` is off. */}
          <AddTopicButton draft={() => ({ text: '', containerId: item.id })} testId="item-add-topic" />
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {t('note.error.create')}
        </p>
      ) : null}
      {isError ? <p className="text-sm text-danger">{t('note.error.load')}</p> : null}
      {entries && entries.length === 0 ? (
        <EmptyState
          testId="notes-empty"
          level={3}
          heading={t('empty.tabNotes.heading')}
          text={t('empty.tabNotes.text')}
          action={
            item.deletedAt === null ? (
              <Button size="sm" data-testid="empty-note-new" onClick={() => void create('note')}>
                {t('note.new')}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      <ul data-testid="note-list" className="flex flex-col divide-y divide-line">
        {(entries ?? []).map((entry) => (
          <li key={entry.id} data-testid="note-row" data-type={entry.noteType ?? 'meeting'} data-entity={entry.entity}>
            <button type="button" className="flex w-full flex-col gap-0.5 py-2 text-left hover:bg-surface-2" onClick={() => void navigate({ to: entryPath(entry) })}>
              <span className="flex flex-wrap items-baseline gap-2 text-[13px]">
                <span className="text-muted">{entry.noteType ? t(NOTE_TYPE_LABELS[entry.noteType]) : t('meetings.standalone.marker')}</span>
                <span className="text-muted">{dateLabel(entry.date ?? entry.createdAt.slice(0, 10))}</span>
                <span data-testid="note-row-title" className="font-semibold text-fg">
                  {entry.noteType ? name({ title: entry.title, noteType: entry.noteType, date: entry.date }) : (entry.title ?? '')}
                </span>
              </span>
              <span className="truncate text-[13px] text-muted">{entry.firstLine}</span>
            </button>
          </li>
        ))}
      </ul>
      <Backlinks itemId={item.id} />
    </div>
  );
}
