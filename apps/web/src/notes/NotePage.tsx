// The page of a note, log entry or reference note (task T-015; spec § 6 "Note / meeting page:
// folder path, type switch, title, linked project, date, … editor with formatted / Markdown toggle").
// `/notes/$noteId`; a journal page opens as the journal of its date. The type switch is between
// note, reference note and log entry, and (T-020, spec UC31) from a note to a meeting under the same
// ID. T-020: the note is linked to a project or area or stands alone in a folder ("Linked to", the
// folder picker), and a standalone note can be turned into a project. A note switched to a meeting
// opens as the meeting. T-044: the path of the breadcrumb is Projects › folders › project › Notes and
// meetings (or Log) › title for a note of a project or area, Projects › folders › title for a
// standalone one.
import { useNavigate, useParams } from '@tanstack/react-router';
import { CONTAINER_NOTE_TYPES, type ContainerNoteType, isCalendarDate, NOTE_TYPES, type Note } from '@valmu/schema';
import { useEffect, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useTree } from '../containers/data.ts';
import { ItemFieldsAndLinks } from '../custom-fields/ItemFields.tsx';
import { itemPath } from '../containers/labels.tsx';
import { useTargetName } from '../editor/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { ApiFailure, useNote, useNoteWrites } from './data.ts';
import { NOTE_TYPE_LABELS, notePath } from './labels.ts';
import { HistoryPanel } from '../history/HistoryPanel.tsx';
import { NotePrint } from '../print/layouts.tsx';
import { PrintBar } from '../print/PrintView.tsx';
import { useMeetingsEnabled } from '../meetings/data.ts';
import { errorMessage } from '../meetings/parts.tsx';
import { useStandaloneWrites } from '../standalone/data.ts';
import { FolderSelect, LinkSelect, TurnIntoProjectButton } from '../standalone/parts.tsx';
import { Backlinks } from './NotesTab.tsx';
import { type Crumb, itemTabPath, PagePath, useContainerCrumbs, useFolderCrumbs } from '../shell/breadcrumb.tsx';
import { NoteTextEditor, useLineToTask, useNoteAutosave } from './NoteTextEditor.tsx';

function NoteBody({ note }: { note: Note }) {
  const { t } = useI18n();
  const autosave = useNoteAutosave(note);
  const lineToTask = useLineToTask(note);
  return (
    <NoteTextEditor
      autosave={autosave}
      label={t('note.text')}
      testId="note-editor"
      readOnly={note.deletedAt !== null}
      lineToTask={note.type === 'log' ? lineToTask : undefined}
      actionItemsOf={{ entity: 'note', id: note.id }}
      actionItemsPanel
      attachTo={{ entity: 'note', id: note.id }}
      saveShortcuts
    />
  );
}

function Header({ note }: { note: Note }) {
  const { t } = useI18n();
  const writes = useNoteWrites();
  const navigate = useNavigate();
  const { tree } = useTree();
  const ids = { title: useId(), type: useId(), date: useId(), trash: useId() };
  const [title, setTitle] = useState(note.title ?? '');
  const [error, setError] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const readOnly = note.deletedAt !== null;
  const meetingsOn = useMeetingsEnabled();
  const standalone = useStandaloneWrites();
  // T-020: a note (type `note`) can become a meeting while the feature `meetings` is on.
  const canSwitch = meetingsOn && note.type === 'note' && !readOnly;
  const linkable = note.type === 'note' || note.type === 'reference';
  const switchToMeeting = async () => {
    setRefusal(null);
    try {
      const current = await writes.fetchNote(note.id);
      // The page then opens the meeting (the effect of NotePage on `switchedTo`).
      await standalone.switchType('note', note.id, current.version);
    } catch (err) {
      setRefusal(t(errorMessage(err)));
    }
  };
  const container = [...(tree?.items ?? []), ...(tree ? [tree.inbox] : [])].find((i) => i.id === note.containerId);

  useEffect(() => setTitle(note.title ?? ''), [note.title]);

  // Each change is one write on the current version (read again, since the text may have saved meanwhile).
  const patch = async (values: Record<string, unknown>) => {
    setError(false);
    try {
      const current = await writes.fetchNote(note.id);
      await writes.update(current, values);
    } catch (err) {
      if (!(err instanceof ApiFailure)) throw err;
      setError(true);
    }
  };

  return (
    <section data-testid="note-header" className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-3">
      <div className="flex flex-wrap items-center gap-2 text-[13px]">
        {container ? (
          <button
            type="button"
            data-testid="note-container"
            className="text-muted underline"
            onClick={() => void navigate({ to: container.kind === 'inbox' ? '/inbox' : itemPath(container) })}
          >
            {container.kind === 'inbox' ? t('nav.inbox') : container.name}
          </button>
        ) : null}
        <label htmlFor={ids.type} className="text-muted">
          {t('note.field.type')}
        </label>
        <select
          id={ids.type}
          data-testid="note-type"
          className={fieldClass}
          value={note.type}
          disabled={readOnly}
          onChange={(e) => {
            if (e.target.value === 'meeting') {
              void switchToMeeting();
              return;
            }
            const type = CONTAINER_NOTE_TYPES.find((x) => x === e.target.value) as ContainerNoteType | undefined;
            if (type) void patch({ type });
          }}
        >
          {(note.type === 'journal' ? NOTE_TYPES : CONTAINER_NOTE_TYPES).map((type) => (
            <option key={type} value={type}>
              {t(NOTE_TYPE_LABELS[type])}
            </option>
          ))}
          {canSwitch ? <option value="meeting">{t('notes.standalone.asMeeting')}</option> : null}
        </select>
        <label htmlFor={ids.date} className="text-muted">
          {t('note.field.date')}
        </label>
        <input
          id={ids.date}
          type="date"
          data-testid="note-date"
          className={cn(fieldClass, 'w-44')}
          value={note.date ?? ''}
          disabled={readOnly}
          onChange={(e) => {
            const date = e.target.value;
            if (date === '' && note.type === 'log') return;
            if (date === '' || isCalendarDate(date)) void patch({ date: date === '' ? null : date });
          }}
        />
        {linkable ? (
          <LinkSelect
            value={note.containerId}
            inboxId={tree?.inbox.id ?? null}
            disabled={readOnly}
            testId="note-link"
            onChange={(containerId) => void patch({ containerId })}
          />
        ) : null}
        {linkable && note.containerId === null ? (
          <FolderSelect value={note.folderId} disabled={readOnly} testId="note-folder" onChange={(folderId) => void patch({ folderId })} />
        ) : null}
        {linkable && note.containerId === null && !readOnly ? (
          <TurnIntoProjectButton
            entity="note"
            id={note.id}
            current={async () => (await writes.fetchNote(note.id)).version}
            onError={setRefusal}
          />
        ) : null}
        {readOnly ? null : (
          <Button size="sm" data-testid="note-trash" aria-haspopup="dialog" onClick={() => setConfirm(true)}>
            {t('note.trash.button')}
          </Button>
        )}
      </div>
      <label htmlFor={ids.title} className="sr-only">
        {t('note.field.title')}
      </label>
      <input
        id={ids.title}
        data-testid="note-title"
        placeholder={t('note.field.titlePlaceholder')}
        readOnly={readOnly}
        className="rounded-md border border-line bg-surface px-2 py-1 text-xl font-bold text-fg"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => {
          if (title.trim() !== (note.title ?? '')) void patch({ title: title.trim() === '' ? null : title });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {readOnly ? (
        <p role="status" className="text-[13px] text-danger">
          {t('note.inTrash')}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="note-error" className="text-[13px] text-danger">
          {t('note.error.save')}
        </p>
      ) : null}
      {refusal ? (
        <p role="alert" data-testid="note-refusal" className="text-[13px] text-danger">
          {refusal}
        </p>
      ) : null}
      <Dialog open={confirm} onClose={() => setConfirm(false)} labelledBy={ids.trash} testId="note-trash-confirm" className="w-[min(480px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3 p-4">
          <h2 id={ids.trash} className="font-bold">
            {t('note.trash.title')}
          </h2>
          <div className="flex gap-2">
            <Button data-testid="note-trash-cancel" onClick={() => setConfirm(false)}>
              {t('note.cancel')}
            </Button>
            <Button
              variant="primary"
              data-testid="note-trash-yes"
              onClick={() =>
                void (async () => {
                  setConfirm(false);
                  try {
                    const current = await writes.fetchNote(note.id);
                    await writes.remove(current);
                    if (container) await navigate({ to: container.kind === 'inbox' ? '/inbox' : itemPath(container) });
                  } catch (err) {
                    if (!(err instanceof ApiFailure)) throw err;
                    setError(true);
                  }
                })()
              }
            >
              {t('note.trash.confirm')}
            </Button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}

export function NotePage() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { noteId?: string };
  const { note, isError } = useNote(params.noteId ?? null);
  const navigate = useNavigate();
  const name = useTargetName();
  const meetingsOn = useMeetingsEnabled();
  const containerCrumbs = useContainerCrumbs();
  const folderCrumbs = useFolderCrumbs();
  const { formatCalendarDate } = useI18n();

  useEffect(() => {
    // A live journal page opens as the journal of its date; one in the trash is shown here, read-only (T-026).
    if (note?.type === 'journal' && note.deletedAt === null) void navigate({ to: notePath(note), replace: true });
    // T-020: the item is a meeting now (switched here, in another tab, or by an undo).
    if (note?.switchedTo === 'meeting') void navigate({ to: `/meetings/${encodeURIComponent(note.id)}`, replace: true });
  }, [note, navigate]);

  if (isError) return <h1 className="text-xl font-bold">{t('note.notFound')}</h1>;
  if (!note || note.switchedTo) return <p className="text-sm text-muted">{t('note.loading')}</p>;
  const title = name({ title: note.title, noteType: note.type, date: note.date });
  // T-044: the path of the note (spec § 6 "Breadcrumb").
  const linked = containerCrumbs(note.containerId);
  let parts: Crumb[];
  if (note.type === 'journal') {
    parts = [{ label: t('nav.journal'), to: '/journal' }, { label: note.date && isCalendarDate(note.date) ? formatCalendarDate(note.date) : title }];
  } else if (linked && linked.item.kind !== 'inbox') {
    const tab = note.type === 'log' ? 'log' : 'notes';
    const tabLabel = note.type === 'log' ? t('project.tab.log') : t('project.tab.notes');
    parts = [...linked.crumbs, { label: tabLabel, to: itemTabPath(linked.item, tab) }, { label: title }];
  } else if (linked) {
    parts = [...linked.crumbs, { label: title }];
  } else if (note.containerId === null) {
    parts = [...folderCrumbs(note.folderId), { label: title }];
  } else {
    parts = [{ label: title }];
  }
  return (
    <div data-testid="note-page" data-note-id={note.id} data-type={note.type} className="flex flex-col gap-3">
      <PagePath parts={parts} container={linked && linked.item.kind !== 'inbox' ? linked.item.id : null} />
      <h1 className="sr-only">{title}</h1>
      {/* T-031: the print layout of the note. */}
      <PrintBar>
        <NotePrint noteId={note.id} />
      </PrintBar>
      <Header note={note} />
      {/* T-023: custom fields and links; nothing while the feature `custom-fields` is off. */}
      <ItemFieldsAndLinks entity="note" entityId={note.id} type="note" readOnly={note.deletedAt !== null} />
      <NoteBody key={note.id} note={note} />
      <Backlinks itemId={note.id} />
      <HistoryPanel key={`history-${note.id}`} entity="note" id={note.id} />
      {/* T-020: the history of the meeting this item was (read only; spec UC31 "version history kept"). */}
      {note.hasHiddenMeeting && meetingsOn ? (
        <HistoryPanel key={`history-meeting-${note.id}`} entity="meeting" id={note.id} title={t('notes.standalone.historyAsMeeting')} readOnly testId="history-panel-other" />
      ) : null}
    </div>
  );
}
