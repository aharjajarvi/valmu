// Blockers in the task editor and the dependency badge of a task row (task T-022 O1; spec § 7
// "Tasks blocked by an open dependency are excluded" from Next 5, "Unblock: … a 'now unblocked'
// badge"). The editor lists the tasks that block this one (add one by its title, remove one) and the
// tasks this one blocks; a cycle is refused by the server and shown as text. Nothing is shown while
// the feature `task-dependencies` is off (spec § 3.1).
import { type MessageKey, msg } from '@valmu/i18n';
import type { DependencyState, Task } from '@valmu/schema';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { X } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { ApiFailure } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass, STATUS_SYMBOLS } from '../tasks/fields.tsx';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { useDependencyWrites, useTaskDependencies } from './data.ts';

const STATE_LABELS: Readonly<Record<DependencyState, MessageKey>> = {
  blocked: msg('tasks.dependencies.badge.blocked'),
  unblocked: msg('tasks.dependencies.badge.unblocked'),
};

function errorKey(err: unknown): MessageKey {
  return err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('tasks.dependencies.error.generic');
}

/** "Blocked" or "Now unblocked" on a task row; the state is text, never colour only. */
export function DependencyBadge({ state }: { state: DependencyState | undefined }) {
  const { t } = useI18n();
  if (!state) return null;
  return (
    <span
      data-testid="task-row-dependency"
      data-state={state}
      className={cn('flex-none rounded border px-1 text-xs', state === 'blocked' ? 'border-line text-muted' : 'border-accent font-semibold text-accent')}
    >
      {t(STATE_LABELS[state])}
    </span>
  );
}

function TaskLine({ task, onOpen, action }: { task: Task; onOpen(id: string): void; action?: ReactNode }) {
  return (
    <li data-testid="dependency-row" data-task-id={task.id} className="flex items-center gap-1.5 text-[13px]">
      <span aria-hidden="true" className="w-5 text-center">
        {STATUS_SYMBOLS[task.status]}
      </span>
      <button
        type="button"
        className={cn('min-w-0 flex-1 truncate text-left hover:underline', task.deletedAt !== null || task.status === 'done' || task.status === 'dropped' ? 'text-muted line-through' : 'text-fg')}
        onClick={() => onOpen(task.id)}
      >
        {task.title}
      </button>
      {action}
    </li>
  );
}

/** The blockers of a task and the tasks it blocks, in the task editor. */
export function DependencySection({ taskId, readOnly, onOpenTask }: { taskId: string; readOnly: boolean; onOpenTask(id: string): void }) {
  const { t } = useI18n();
  const { data, enabled } = useTaskDependencies(taskId);
  const writes = useDependencyWrites();
  const headingId = useId();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Task[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  if (!enabled) return null;

  const search = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (query.trim() === '') return;
    try {
      const blockers = new Set(data?.blockers.map((b) => b.task.id));
      setFound((await writes.find(query.trim())).filter((x) => x.id !== taskId && !blockers.has(x.id)));
    } catch (err) {
      setError(errorKey(err));
    }
  };
  const add = async (blocker: Task) => {
    setError(null);
    try {
      await writes.add(taskId, blocker.id);
      setFound(null);
      setQuery('');
    } catch (err) {
      setError(errorKey(err));
    }
  };

  return (
    <section data-testid="task-dependencies" data-state={data?.state ?? 'none'} aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h3 id={headingId} className="flex items-center gap-1.5 text-xs font-semibold text-muted">
        {t('tasks.dependencies.title')}
        <DependencyBadge state={data?.state ?? undefined} />
      </h3>
      {data && data.blockers.length === 0 ? <p className="text-[13px] text-muted">{t('tasks.dependencies.none')}</p> : null}
      <ul data-testid="task-blockers" className="flex flex-col gap-0.5">
        {data?.blockers.map(({ dependency, task }) => (
          <TaskLine
            key={dependency.id}
            task={task}
            onOpen={onOpenTask}
            action={
              readOnly ? null : (
                <IconButton
                  icon={X}
                  data-testid="dependency-remove"
                  label={t('tasks.dependencies.remove', { title: task.title })}
                  onClick={() => {
                    setError(null);
                    writes.remove(dependency).catch((err: unknown) => setError(errorKey(err)));
                  }}
                />
              )
            }
          />
        ))}
      </ul>
      {readOnly ? null : (
        <form onSubmit={(e) => void search(e)} className="flex gap-1.5">
          <input
            aria-label={t('tasks.dependencies.add')}
            placeholder={t('tasks.dependencies.add')}
            data-testid="dependency-search"
            className={cn(fieldClass, 'min-w-0 flex-1')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button type="submit" size="sm" data-testid="dependency-search-go">
            {t('tasks.dependencies.find')}
          </Button>
        </form>
      )}
      {found ? (
        <ul data-testid="dependency-candidates" aria-label={t('tasks.dependencies.candidates')} className="flex flex-col gap-0.5 rounded border border-line p-1">
          {found.length === 0 ? <li className="text-[13px] text-muted">{t('tasks.dependencies.noMatch')}</li> : null}
          {found.map((task) => (
            <li key={task.id}>
              <button type="button" data-testid="dependency-candidate" className="w-full truncate rounded px-1 text-left text-[13px] hover:bg-surface-2" onClick={() => void add(task)}>
                {task.title}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {data && data.blocking.length > 0 ? (
        <>
          <h4 className="text-xs font-semibold text-muted">{t('tasks.dependencies.blocking')}</h4>
          <ul data-testid="task-blocking" className="flex flex-col gap-0.5">
            {data.blocking.map(({ dependency, task }) => (
              <TaskLine key={dependency.id} task={task} onOpen={onOpenTask} />
            ))}
          </ul>
        </>
      ) : null}
      {error ? (
        <p role="alert" data-testid="dependency-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </section>
  );
}
