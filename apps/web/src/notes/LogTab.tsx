// The Log tab of a project or area page (task T-015 O4; spec UC2 "Log entries: dated Markdown
// blocks per project, shown newest first, with code blocks", "Any line in a log can be turned into
// a task with one click"): every log entry in full, newest first; "+ Log entry" adds one dated
// today and opens it; an entry is edited in place with the editor.
import { EmptyState } from '../components/EmptyState.tsx';
import { Link } from '@tanstack/react-router';
import type { ContainerItem, Note } from '@valmu/schema';
import { useState } from 'react';
import { Check, Pencil } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { MarkdownView } from '../editor/MarkdownView.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useDateLabel } from '../tasks/fields.tsx';
import { ApiFailure, useNotes, useNoteWrites } from './data.ts';
import { NoteTextEditor, useLineToTask, useNoteAutosave } from './NoteTextEditor.tsx';

function EntryEditor({ note, autoFocus }: { note: Note; autoFocus: boolean }) {
  const { t } = useI18n();
  const autosave = useNoteAutosave(note);
  const lineToTask = useLineToTask(note);
  return (
    <NoteTextEditor
      autosave={autosave}
      label={t('log.entryText')}
      testId="log-entry-editor"
      readOnly={false}
      lineToTask={lineToTask}
      actionItemsOf={{ entity: 'note', id: note.id }}
      attachTo={{ entity: 'note', id: note.id }}
      autoFocus={autoFocus}
    />
  );
}

export function LogTab({ item }: { item: ContainerItem }) {
  const { t } = useI18n();
  const { notes, isError } = useNotes(item.id, 'log');
  const writes = useNoteWrites();
  const dateLabel = useDateLabel();
  const [editing, setEditing] = useState<string | null>(null);
  // T-037 O1 (finding F7 of T-032): the entry "+ Log entry" made; its editor takes the focus.
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const add = async () => {
    setError(false);
    try {
      const note = await writes.create({ containerId: item.id, type: 'log' });
      setEditing(note.id);
      setCreated(note.id);
    } catch (err) {
      if (!(err instanceof ApiFailure)) throw err;
      setError(true);
    }
  };

  return (
    <div data-testid="log-tab" className="flex flex-col gap-3">
      {item.deletedAt === null ? (
        <div>
          <Button size="sm" data-testid="log-new" onClick={() => void add()}>
            {t('log.new')}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {t('note.error.create')}
        </p>
      ) : null}
      {isError ? <p className="text-sm text-danger">{t('note.error.load')}</p> : null}
      {notes && notes.length === 0 ? (
        <EmptyState
          testId="log-empty"
          level={3}
          heading={t('empty.tabLog.heading')}
          text={t('empty.tabLog.text')}
          action={
            item.deletedAt === null ? (
              <Button size="sm" data-testid="empty-log-new" onClick={() => void add()}>
                {t('log.new')}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {(notes ?? []).map((note) => (
        <article key={note.id} data-testid="log-entry" data-note-id={note.id} className="flex flex-col gap-1.5 rounded-md border border-line p-2.5">
          <header className="flex flex-wrap items-baseline gap-2">
            <h3 data-testid="log-entry-date" className="text-sm font-bold">
              {note.date ? dateLabel(note.date) : ''}
            </h3>
            {note.title ? (
              <span data-testid="log-entry-title" className="text-sm text-fg">
                {note.title}
              </span>
            ) : null}
            <span className="flex-1" />
            {item.deletedAt === null ? (
              <IconButton
                icon={editing === note.id ? Check : Pencil}
                data-testid="log-entry-edit"
                label={editing === note.id ? t('log.done') : t('log.edit')}
                onClick={() => {
                  setCreated(null);
                  setEditing(editing === note.id ? null : note.id);
                }}
              />
            ) : null}
            <Link to={`/notes/${note.id}`} data-testid="log-entry-open" className="text-[13px] text-accent underline">
              {t('log.open')}
            </Link>
          </header>
          {editing === note.id ? <EntryEditor note={note} autoFocus={created === note.id} /> : <MarkdownView markdown={note.bodyMd} testId="log-entry-body" />}
        </article>
      ))}
    </div>
  );
}
