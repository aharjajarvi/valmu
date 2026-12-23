// The text of a note, log entry or journal page in the editor, saved as it is typed (task T-015;
// spec § 9, UC23), and "turn this line into a task" (UC2, UC14: "Any line in a log can be turned
// into a task with one click, keeping a back-link to the entry").
import type { AttachmentOwner, EntryEntity, Note } from '@valmu/schema';
import { useCallback, useMemo } from 'react';
import { useTree } from '../containers/data.ts';
import { MarkdownEditor } from '../editor/MarkdownEditor.tsx';
import type { LineToTask } from '../editor/text.ts';
import { useI18n } from '../i18n/context.tsx';
import { ActionItemsPanel, type PickOwner, useActionItems } from '../standalone/actionItems.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { useTaskWrites } from '../tasks/data.ts';
import { type Autosave, useAutosave } from './autosave.ts';
import { useNoteWrites } from './data.ts';
import { NoteConflict } from './NoteConflict.tsx';

/**
 * Makes a task from a line of a note: in the note's project or area, or the Inbox for a journal
 * page; `source_ref` names the note, so the task links back to it (C6).
 */
export function useLineToTask(note: { id: string; containerId: string | null } | null) {
  const tasks = useTaskWrites();
  const { tree } = useTree();
  return useCallback(
    async (title: string) => {
      const containerId = note?.containerId ?? tree?.inbox.id;
      if (!note || !containerId) return null;
      const task = await tasks.create({ containerId, title, sourceRef: note.id });
      return { id: task.id, title: task.title };
    },
    [note, tree, tasks],
  );
}

export function NoteTextEditor({
  autosave,
  label,
  testId,
  readOnly,
  lineToTask,
  actionItemsOf = null,
  actionItemsPanel = false,
  pickOwner,
  saveShortcuts = false,
  attachTo,
  autoFocus = false,
}: {
  autosave: Autosave;
  label: string;
  testId: string;
  readOnly: boolean;
  lineToTask?: LineToTask | undefined;
  /** T-041: the stored note or meeting of the text; an open action item of it becomes a task on the server, with its line. */
  actionItemsOf?: { entity: EntryEntity; id: string } | null | undefined;
  /** T-041: lists the open action items under the text (the note and meeting pages). */
  actionItemsPanel?: boolean;
  /** T-041: asks for the owner of one action item's task; without it the owner is "me". */
  pickOwner?: PickOwner | undefined;
  /** `Ctrl+S` saves at once (spec § 6.1); only the one editor of a page takes it. */
  saveShortcuts?: boolean;
  /** T-016: the item a pasted image or a dropped file is attached to. */
  attachTo?: AttachmentOwner | null | undefined;
  /** T-037 O1: the cursor starts in the text (a new log entry). */
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  useShortcut('editor.save', () => void autosave.flush(), saveShortcuts);
  const items = useActionItems(actionItemsOf, autosave);
  const { open, convert } = items;
  // T-041: a line that is an open action item goes the same way as the buttons of the list, so that two
  // tabs make one task; any other line is turned into a task by the page.
  const onLineToTask = useMemo<LineToTask | undefined>(
    () =>
      lineToTask &&
      (async (title, line) => {
        const item = open.find((i) => i.line === line);
        if (!item) return lineToTask(title, line);
        const owner = pickOwner ? await pickOwner(item.title) : null;
        if (owner === undefined) return null;
        const [made] = await convert(item, pickOwner ? owner : undefined);
        return made ? { id: made.taskId, title: made.title, linked: true } : null;
      }),
    [lineToTask, open, convert, pickOwner],
  );
  if (autosave.text === undefined) return <p className="text-sm text-muted">{t('note.loading')}</p>;
  return (
    <>
      <MarkdownEditor
        value={autosave.text}
        onChange={autosave.setText}
        label={label}
        testId={testId}
        readOnly={readOnly}
        {...(onLineToTask ? { onLineToTask } : {})}
        attachTo={attachTo}
        autoFocus={autoFocus}
      />
      {autosave.error ? (
        <p role="alert" data-testid="note-save-error" className="text-[13px] text-danger">
          {t(autosave.error)}
        </p>
      ) : null}
      {actionItemsPanel && !readOnly ? <ActionItemsPanel items={items} pickOwner={pickOwner} /> : null}
      <NoteConflict conflict={autosave.conflict} onKeepMine={autosave.keepMine} onUseCurrent={autosave.useCurrent} />
    </>
  );
}

/** Autosave of a stored note (not a new journal page). */
export function useNoteAutosave(note: Note | undefined): Autosave {
  const writes = useNoteWrites();
  const server = useMemo(() => (note ? { version: note.version as number | null, bodyMd: note.bodyMd } : undefined), [note]);
  const id = note?.id ?? '';
  return useAutosave({
    server,
    save: async (base, bodyMd, merge) => {
      const saved = await writes.update({ id, version: base ?? 0 }, { bodyMd }, merge);
      return { version: saved.version, bodyMd: saved.bodyMd };
    },
    fetchCurrent: async () => {
      const current = await writes.fetchNote(id);
      return { version: current.version, bodyMd: current.bodyMd };
    },
  });
}
