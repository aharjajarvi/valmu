// People on tasks (task T-014): who a task waits on in a list row, and the short task list that the
// Overview widgets of T-021 ("my tasks", "waiting on others", spec § 5 `WaitingOn`) and the linked
// tasks of a person's page show.
import type { MessageKey } from '@valmu/i18n';
import { calendarDateIn, type Task } from '@valmu/schema';
import { useI18n } from '../i18n/context.tsx';
import { useEffect, useRef } from 'react';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { STATUS_SYMBOLS, TASK_STATUS_LABELS, useDateLabel } from '../tasks/fields.tsx';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { usePeople } from './data.ts';
import { targetName, waitingTarget } from './PersonPicker.tsx';

/** Who a waiting task waits on, for a list row; nothing when it waits on no one in particular. */
export function WaitingLabel({ task }: { task: Pick<Task, 'waitingPersonId' | 'waitingOrganizationId'> }) {
  const { t } = useI18n();
  const { data } = usePeople();
  const name = targetName(data, waitingTarget(task), t('person.inTrash'), t('person.me'));
  if (!name) return null;
  return (
    <span data-testid="task-row-waiting" className="max-w-[12rem] flex-none truncate text-xs text-muted" title={t('task.waiting.on', { name })}>
      {t('task.waiting.on', { name })}
    </span>
  );
}

/** Closes the editor dialog when the list that opened the editor goes away (as the task list does, T-011). */
export function useCloseEditorOnLeave(): () => void {
  const { close } = useEditorDialog();
  const opened = useRef(false);
  useEffect(
    () => () => {
      if (opened.current) close();
    },
    [close],
  );
  return () => {
    opened.current = true;
  };
}

/** A short list of tasks with their status, waiting-on name and date; a title opens the editor. */
export function TaskLinks({ tasks, testId, empty, showWaiting = false }: { tasks: Task[] | undefined; testId: string; empty: MessageKey; showWaiting?: boolean }) {
  const { t } = useI18n();
  const editor = useTaskEditor();
  const opened = useCloseEditorOnLeave();
  const dateLabel = useDateLabel();
  const { settings } = useActiveWorkspace();
  if (!tasks) return <p className="text-sm text-muted">{t('project.loading')}</p>;
  if (tasks.length === 0)
    return (
      <p data-testid={`${testId}-empty`} className="text-sm text-muted">
        {t(empty)}
      </p>
    );
  return (
    <ul data-testid={testId} className="flex flex-col">
      {tasks.map((task) => (
        <li key={task.id} data-testid={`${testId}-row`} data-task-id={task.id} className="flex items-center gap-2 border-b border-line py-1 text-[13px]">
          <span aria-hidden="true" className="text-muted" title={t(TASK_STATUS_LABELS[task.status])}>
            {STATUS_SYMBOLS[task.status]}
          </span>
          <button type="button" data-testid={`${testId}-title`} className="min-w-0 flex-1 truncate text-left text-fg hover:underline" onClick={() => {
              opened();
              editor.openEdit(task.id);
            }}>
            {task.title}
          </button>
          {showWaiting ? <WaitingLabel task={task} /> : null}
          {showWaiting && task.waitingSince ? (
            <span data-testid={`${testId}-since`} className="flex-none text-xs text-muted">
              {t('task.waiting.since', { date: dateLabel(calendarDateIn(new Date(task.waitingSince), settings.timeZone)) })}
            </span>
          ) : null}
          {!showWaiting && task.dueDate ? <span className="flex-none text-xs text-muted">{dateLabel(task.dueDate)}</span> : null}
        </li>
      ))}
    </ul>
  );
}
