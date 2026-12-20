// The text of a task in the task editor (task T-015 O6; spec § 9 "The same editor is used for notes,
// log entries, task bodies, meeting notes and journal pages"), and the link back to the note, log
// entry or journal page the task was made from (UC2 "keeping a back-link to the entry", C6).
import { useNavigate } from '@tanstack/react-router';
import type { Task } from '@valmu/schema';
import { useId } from 'react';
import { useTargetName } from '../editor/data.ts';
import { MarkdownEditor } from '../editor/MarkdownEditor.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useNote } from './data.ts';
import { notePath } from './labels.ts';

export function TaskBodyField({ task, value, readOnly, onChange }: { task: Task; value: string; readOnly: boolean; onChange(bodyMd: string): void }) {
  const { t } = useI18n();
  const labelId = useId();
  const navigate = useNavigate();
  const name = useTargetName();
  const { note: source } = useNote(task.sourceRef);
  return (
    <div className="flex flex-col gap-1">
      <span id={labelId} className="text-xs font-semibold text-muted">
        {t('task.field.notes')}
      </span>
      {source ? (
        <p data-testid="task-source" className="text-[13px] text-muted">
          {t('note.sourceOf')}{' '}
          <button type="button" data-testid="task-source-link" className="font-semibold text-fg underline" onClick={() => void navigate({ to: notePath(source) })}>
            {name({ title: source.title, noteType: source.type, date: source.date })}
          </button>
        </p>
      ) : null}
      <MarkdownEditor value={value} onChange={onChange} readOnly={readOnly} label={t('task.field.notes')} testId="task-body" attachTo={{ entity: 'task', id: task.id }} />
    </div>
  );
}
