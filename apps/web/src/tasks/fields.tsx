// Labels and small controls shared by the task list and the task editor (task T-011).
import { type MessageKey, msg } from '@valmu/i18n';
import { calendarDateIn, type CalendarDate, isCalendarDate, type TaskPriority, type TaskStatus } from '@valmu/schema';
import { type KeyboardEvent, useId, useMemo, useState } from 'react';
import { useTree } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useActiveWorkspace } from '../workspace/active.ts';
import type { DueChoice, TaskSort, TaskView } from './logic.ts';

export const TASK_STATUS_LABELS: Readonly<Record<TaskStatus, MessageKey>> = {
  todo: msg('task.status.todo'),
  doing: msg('task.status.doing'),
  waiting: msg('task.status.waiting'),
  done: msg('task.status.done'),
  dropped: msg('task.status.dropped'),
};

/** A symbol per status, so that the status does not rely on colour alone. */
export const STATUS_SYMBOLS: Readonly<Record<TaskStatus, string>> = {
  todo: '○',
  doing: '◐',
  waiting: '⏸',
  done: '✓',
  dropped: '✕',
};

export const SORT_LABELS: Readonly<Record<TaskSort, MessageKey>> = {
  manual: msg('task.sort.manual'),
  due: msg('task.sort.due'),
  priority: msg('task.sort.priority'),
  title: msg('task.sort.title'),
};

export const VIEW_LABELS: Readonly<Record<TaskView, MessageKey>> = {
  tree: msg('task.view.tree'),
  flat: msg('task.view.flat'),
};

export const DUE_LABELS: Readonly<Record<DueChoice, MessageKey>> = {
  today: msg('task.due.today'),
  tomorrow: msg('task.due.tomorrow'),
  friday: msg('task.due.friday'),
  monday: msg('task.due.monday'),
  week: msg('task.due.week'),
  none: msg('task.due.none'),
};

export const fieldClass =
  'min-h-[30px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** "Today" in the time zone of the active workspace. */
export function useToday(): CalendarDate {
  const workspace = useActiveWorkspace();
  return calendarDateIn(new Date(), workspace.settings.timeZone);
}

/** A calendar date in the UI language's format, as that day whatever the browser's time zone (T-030). */
export function useDateLabel(): (date: string) => string {
  const { formatCalendarDate } = useI18n();
  return (date) => (isCalendarDate(date) ? formatCalendarDate(date) : date);
}

export function priorityText(t: (key: MessageKey, params?: Record<string, string | number>) => string, priority: TaskPriority | null): string {
  return priority === null ? t('task.priority.none') : t('task.priority.short', { n: priority });
}

interface PickerOption {
  id: string;
  name: string;
}

/**
 * The type-to-search project picker of the task editor (spec § 6): the Inbox, then every project
 * and area. Typing filters by name or capture code; `Enter` takes the first match.
 */
export function ContainerPicker({
  value,
  onChange,
  disabled = false,
  autoFocus = false,
}: {
  value: string;
  onChange(containerId: string): void;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const { tree } = useTree();
  const listId = useId();
  const [query, setQuery] = useState<string | null>(null);
  const options = useMemo<PickerOption[]>(() => {
    if (!tree) return [];
    return [{ id: tree.inbox.id, name: t('nav.inbox') }, ...tree.items.map((i) => ({ id: i.id, name: i.name ?? '' }))];
  }, [tree, t]);
  const codes = useMemo(() => new Map((tree?.items ?? []).map((i) => [i.id, i.captureCode ?? ''])), [tree]);
  const current = options.find((o) => o.id === value)?.name ?? '';
  const needle = (query ?? '').trim().toLocaleLowerCase();
  const matches = query === null ? [] : options.filter((o) => o.name.toLocaleLowerCase().includes(needle) || (codes.get(o.id) ?? '').includes(needle)).slice(0, 8);

  const choose = (id: string) => {
    setQuery(null);
    if (id !== value) onChange(id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = matches[0];
      if (first) choose(first.id);
    }
  };

  return (
    <div className="relative flex flex-col">
      <input
        aria-controls={listId}
        aria-label={t('task.field.container')}
        data-testid="task-container-picker"
        // biome-ignore lint/a11y/noAutofocus: the editor opens on the field the shortcut asked for (spec § 6.1 `m`)
        autoFocus={autoFocus}
        disabled={disabled}
        className={fieldClass}
        value={query ?? current}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setQuery(e.target.value)}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={onKeyDown}
      />
      {matches.length > 0 ? (
        <ul id={listId} data-testid="task-container-options" className="mt-1 flex flex-col rounded-md border border-line bg-surface py-1">
          {matches.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                data-testid="task-container-option"
                aria-pressed={o.id === value}
                className={cn('w-full px-2 py-1 text-left text-[13px] hover:bg-surface-2', o.id === value && 'font-semibold')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o.id)}
              >
                {o.name}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
