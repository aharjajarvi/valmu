// The task editor (task T-011; spec § 6 Task editor, § 6.1 Editor shortcuts, UC25, UC23). It opens
// from a task title without leaving the list. Editing saves every change at once: one-click fields at
// once, the title and the text 400 ms after the last key. T-053 (`D-093`): it is in the editor dialog,
// and steps to the previous and next task of the list it was opened from.
// T-045 (`D-074`): a new task is created in a centred dialog (`N`, "New" → task), not in the editor dialog;
// the dialog's form is TaskCreateForm below, with the field components of the editor. `Enter`
// creates the task; with "create and add another" the form stays open for the next one.
// A save based on an outdated version is refused by the server (409 `version-conflict`); the editor
// then shows the current content and the unsaved text side by side, and saves nothing until the
// user chooses (C6).
import { type MessageKey, msg } from '@valmu/i18n';
import { calendarDateIn, type OpenSubtaskChoice, type Task, TASK_PRIORITIES, TASK_STATUSES, type TaskPriority, type TaskStatus } from '@valmu/schema';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useCreateDialog } from '../create/context.ts';
import { useSettings } from '../settings/context.tsx';
import { useEditorDialog } from '../shell/editor-dialog.tsx';
import { useBindings, useShortcut } from '../shortcuts/engine.tsx';
import { isSingleKey, isTypingTarget, strokeFromEvent } from '../shortcuts/keys.ts';
import { HistoryPanel } from '../history/HistoryPanel.tsx';
import { TaskBodyField } from '../notes/TaskBodyField.tsx';
import { CustomFieldsSection } from '../custom-fields/ItemFields.tsx';
import { DependencySection } from '../dependencies/DependencySection.tsx';
import { AddTopicButton } from '../meetings/AddTopic.tsx';
import { PersonPicker, toWaitingOn, waitingTarget } from '../people/PersonPicker.tsx';
import { TaskSiteField } from '../sites/SiteFields.tsx';
import { ItemTagsField } from '../tags/TagParts.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { ApiFailure, useTask, useTasks, useTaskWrites } from './data.ts';
import {
  ContainerPicker,
  DUE_LABELS,
  fieldClass,
  priorityText,
  STATUS_SYMBOLS,
  TASK_STATUS_LABELS,
  useDateLabel,
  useToday,
} from './fields.tsx';
import { DUE_CHOICES, dueDateFor, openSubtasks, progressOf, type TaskText, textOf, toggledDone } from './logic.ts';
import { CompletePrompt, ConflictDialog } from './TaskDialogs.tsx';

export type EditorTarget = { kind: 'edit'; taskId: string } | { kind: 'create'; containerId: string; parentTaskId: string | null };
/** The field the editor focuses when it opens: the title, the due date (`t`), the container (`m`), who it waits on (`w`, T-014) or the tags (`l`, T-019). */
export type EditorFocus = 'title' | 'due' | 'container' | 'waiting' | 'tags';

/** Wait after the last key of the title or the text before it is saved. */
const TEXT_SAVE_DELAY_MS = 400;

export function errorMessage(err: unknown): MessageKey {
  if (err instanceof ApiFailure && err.code !== 'unknown') return ERROR_MESSAGES[err.code];
  return msg('task.error.generic');
}

function Label({ htmlFor, children }: { htmlFor?: string; children: string }) {
  return (
    <label htmlFor={htmlFor} className="text-xs font-semibold text-muted">
      {children}
    </label>
  );
}

/** One-click choices: a group of toggle buttons, the chosen one pressed. */
function Choices<T>({
  label,
  options,
  value,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  options: readonly { value: T; text: string; key: string }[];
  value: T;
  onChange(value: T): void;
  disabled?: boolean | undefined;
  testId: string;
}) {
  return (
    <fieldset aria-label={label} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          disabled={disabled}
          data-testid={`${testId}-${o.key}`}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'min-h-7 rounded-md border px-2 text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
            value === o.value ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2',
          )}
        >
          {o.text}
        </button>
      ))}
    </fieldset>
  );
}

function StatusButtons({ value, onChange, disabled }: { value: TaskStatus; onChange(s: TaskStatus): void; disabled?: boolean }) {
  const { t } = useI18n();
  const options = TASK_STATUSES.map((s) => ({ value: s, key: s, text: `${STATUS_SYMBOLS[s]} ${t(TASK_STATUS_LABELS[s])}` }));
  return <Choices label={t('task.field.status')} options={options} value={value} onChange={onChange} disabled={disabled} testId="task-status" />;
}

function PriorityButtons({ value, onChange, disabled }: { value: TaskPriority | null; onChange(p: TaskPriority | null): void; disabled?: boolean }) {
  const { t } = useI18n();
  const options = [...TASK_PRIORITIES, null].map((p) => ({ value: p, key: String(p ?? 'none'), text: priorityText(t, p) }));
  return <Choices label={t('task.field.priority')} options={options} value={value} onChange={onChange} disabled={disabled} testId="task-priority" />;
}

/** Due date: the quick choices of spec § 6 and a date field. */
function DueField({ value, onChange, autoFocus, disabled }: { value: string | null; onChange(date: string | null): void; autoFocus?: boolean; disabled?: boolean }) {
  const { t } = useI18n();
  const today = useToday();
  const id = useId();
  const options = DUE_CHOICES.map((choice) => ({ value: dueDateFor(choice, today) as string | null, key: choice, text: t(DUE_LABELS[choice]) }));
  return (
    <div className="flex flex-col gap-1.5">
      <Choices label={t('task.field.dueChoices')} options={options} value={value} onChange={onChange} disabled={disabled} testId="task-due" />
      <input
        id={id}
        type="date"
        aria-label={t('task.field.due')}
        data-testid="task-due-date"
        // biome-ignore lint/a11y/noAutofocus: the editor opens on the field the shortcut asked for (spec § 6.1 `t`)
        autoFocus={autoFocus}
        disabled={disabled}
        className={cn(fieldClass, 'w-44')}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      />
    </div>
  );
}

/**
 * The list a task was opened from (T-053, `D-093`): the editor steps through it. `ids` is read at
 * each step, so a list that changed meanwhile is followed.
 */
export interface EditorList {
  /** The task IDs of the list in the order shown. */
  ids(): readonly string[];
  /** The editor shows this task now: the list marks its row. */
  onShow?(taskId: string): void;
  /** The editor closed on this task: the list puts the focus on its row. */
  onClose?(taskId: string): void;
}

/** Opens the editor of a task in the editor dialog, and the dialog of a new task (T-045). */
export function useTaskEditor() {
  const { open, close } = useEditorDialog();
  const { openCreate } = useCreateDialog();
  return useMemo(
    () => ({
      openEdit: (taskId: string, focus: EditorFocus = 'title', list?: EditorList) =>
        open(<TaskEditor key={`edit-${taskId}-${Date.now()}`} taskId={taskId} focus={focus} list={list} />),
      // T-045 C5: the editor stays closed while a task is created.
      openCreate: (containerId: string, parentTaskId: string | null = null) => openCreate({ kind: 'task', containerId, parentTaskId }),
      close,
    }),
    [open, close, openCreate],
  );
}

export function TaskEditor({ taskId: initial, focus = 'title', list }: { taskId: string; focus?: EditorFocus; list?: EditorList | undefined }) {
  const { t } = useI18n();
  const { close, titleId, isHeld } = useEditorDialog();
  const bindings = useBindings();
  const { settings } = useSettings();
  const [taskId, setTaskId] = useState(initial);
  // The field the form opens on: the one asked for, and none after a step, so that `j` `k` go on stepping.
  const [formFocus, setFormFocus] = useState<EditorFocus | null>(focus);
  const shown = useRef(taskId);
  shown.current = taskId;
  const header = useRef<HTMLDivElement>(null);
  const listRef = useRef(list);

  // The list puts the focus back on the row of the last task shown (C2).
  useEffect(
    () => () => {
      listRef.current?.onClose?.(shown.current);
    },
    [],
  );

  const ids = list?.ids() ?? [];
  const index = ids.indexOf(taskId);
  const prevId = index > 0 ? ids[index - 1] : undefined;
  const nextId = index >= 0 ? ids[index + 1] : undefined;

  const step = (direction: -1 | 1) => {
    // While a save error is shown the dialog stays on this task (`D-093`).
    if (!list || isHeld()) return;
    const now = list.ids();
    const at = now.indexOf(shown.current);
    const target = at >= 0 ? now[at + direction] : undefined;
    if (!target) return;
    setFormFocus(null);
    setTaskId(target);
    list.onShow?.(target);
    // The focused field goes away with the old form; the header keeps the keys in the dialog.
    requestAnimationFrame(() => header.current?.focus());
  };
  useShortcut('editor.prevTask', () => step(-1), list !== undefined);
  useShortcut('editor.nextTask', () => step(1), list !== undefined);

  // `k` `↑` and `j` `↓`, the list's own keys, outside a text field (spec § 6.1 single keys).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!list || e.defaultPrevented || isTypingTarget(e.target)) return;
    // A key of a question asked over the editor (UC25, the stale edit) is that question's.
    if (e.target instanceof Element && e.target.closest('dialog') !== e.currentTarget.closest('dialog')) return;
    const stroke = strokeFromEvent(e.nativeEvent);
    if (!stroke || (!settings.singleKeyShortcuts && isSingleKey(stroke))) return;
    const direction = (bindings['list.down'] ?? []).includes(stroke) ? 1 : (bindings['list.up'] ?? []).includes(stroke) ? -1 : 0;
    if (direction === 0) return;
    e.preventDefault();
    step(direction);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the editor's own buttons and fields bubble here; this element is not a control
    <div data-testid="task-editor" data-mode="edit" className="flex flex-col gap-3 p-3.5" onKeyDown={onKeyDown}>
      <div ref={header} tabIndex={-1} data-testid="task-editor-header" className="flex items-center gap-1.5 outline-none">
        <h2 id={titleId} className="text-base font-semibold">
          {t('task.editor.title')}
        </h2>
        {list && index >= 0 ? (
          <>
            <span data-testid="task-editor-position" className="text-[13px] text-muted">
              {t('task.editor.position', { index: index + 1, count: ids.length })}
            </span>
            <IconButton label={t('task.editor.previous')} icon={ChevronUp} data-testid="task-editor-prev" disabled={prevId === undefined} onClick={() => step(-1)} />
            <IconButton label={t('task.editor.next')} icon={ChevronDown} data-testid="task-editor-next" disabled={nextId === undefined} onClick={() => step(1)} />
          </>
        ) : null}
        <IconButton label={t('task.editor.close')} icon={X} data-testid="task-editor-close" className="ml-auto" onClick={close} />
      </div>
      <EditForm key={taskId} taskId={taskId} focus={formFocus} onOpenTask={setTaskId} />
    </div>
  );
}

/**
 * The form of a new task (T-045: in the create dialog): title, project or area, priority, due date,
 * with the field components of the editor. `Enter` creates the task.
 */
export function TaskCreateForm({ target, onCreated, onCancel }: { target: Extract<EditorTarget, { kind: 'create' }>; onCreated(task: Task): void; onCancel?(): void }) {
  const { t } = useI18n();
  const writes = useTaskWrites();
  const ids = { title: useId(), container: useId(), another: useId() };
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState('');
  const [containerId, setContainerId] = useState(target.containerId);
  const [priority, setPriority] = useState<TaskPriority | null>(null);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const busy = useRef(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (title.trim() === '' || busy.current) return;
    busy.current = true;
    setError(null);
    try {
      const task = await writes.create({
        ...(target.parentTaskId ? { parentTaskId: target.parentTaskId } : { containerId }),
        title,
        priority,
        dueDate,
      });
      if (another) {
        setTitle('');
        setCreated(task.title);
        titleRef.current?.focus();
      } else {
        onCreated(task);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      busy.current = false;
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} data-testid="task-create-form" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <Label htmlFor={ids.title}>{t('task.field.title')}</Label>
        <input
          id={ids.title}
          ref={titleRef}
          data-testid="task-title"
          // biome-ignore lint/a11y/noAutofocus: the editor opens to type the title (spec § 6 `N`)
          autoFocus
          className={fieldClass}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </div>
      {target.parentTaskId ? null : (
        <div className="flex flex-col gap-1">
          <Label>{t('task.field.container')}</Label>
          <ContainerPicker value={containerId} onChange={setContainerId} />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <Label>{t('task.field.priority')}</Label>
        <PriorityButtons value={priority} onChange={setPriority} />
      </div>
      <div className="flex flex-col gap-1">
        <Label>{t('task.field.due')}</Label>
        <DueField value={dueDate} onChange={setDueDate} />
      </div>
      <div className="flex items-center gap-2">
        <input id={ids.another} type="checkbox" data-testid="task-add-another" checked={another} onChange={(e) => setAnother(e.target.checked)} />
        <label htmlFor={ids.another} className="text-[13px]">
          {t('task.editor.addAnother')}
        </label>
      </div>
      <div className="flex justify-end gap-1.5">
        {onCancel ? (
          <Button size="sm" data-testid="task-create-cancel" onClick={onCancel}>
            {t('tree.form.cancel')}
          </Button>
        ) : null}
        <Button type="submit" size="sm" variant="primary" data-testid="task-create">
          {t('task.editor.create')}
        </Button>
      </div>
      {created ? (
        <p role="status" data-testid="task-created" className="text-[13px] text-muted">
          {t('task.editor.created', { title: created })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="task-editor-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}

function EditForm({ taskId, focus, onOpenTask }: { taskId: string; focus: EditorFocus | null; onOpenTask(taskId: string): void }) {
  const { t } = useI18n();
  const { close, hold } = useEditorDialog();
  const { task: server, isError } = useTask(taskId);
  const { tasks } = useTasks(server?.containerId ?? null);
  const writes = useTaskWrites();
  const dateLabel = useDateLabel();
  const { settings } = useActiveWorkspace();
  const ids = { title: useId(), body: useId(), start: useId(), subtask: useId() };

  // The text being edited, and the version it is based on. A newer version from the server is
  // taken over only while nothing local is unsaved (C6).
  const [draft, setDraft] = useState<TaskText | null>(null);
  const draftRef = useRef<TaskText | null>(null);
  const baseRef = useRef<number | null>(null);
  const pending = useRef<Record<string, unknown>>({});
  const inFlight = useRef(false);
  const savedOnce = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [conflict, setConflict] = useState<{ current: Task; mine: TaskText; patch: Record<string, unknown> } | null>(null);
  const conflictRef = useRef(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [asking, setAsking] = useState<number>(0);
  const [newSubtask, setNewSubtask] = useState('');

  const setText = (next: TaskText) => {
    draftRef.current = next;
    setDraft(next);
  };

  useEffect(() => {
    if (!server) return;
    const idle = !inFlight.current && Object.keys(pending.current).length === 0 && !conflictRef.current;
    if (baseRef.current === null || (server.version !== baseRef.current && idle)) {
      baseRef.current = server.version;
      draftRef.current = textOf(server);
      setDraft(draftRef.current);
    }
  }, [server]);

  const flush = useCallback(async (): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    if (inFlight.current || conflictRef.current || baseRef.current === null || Object.keys(pending.current).length === 0) return;
    const patch = pending.current;
    pending.current = {};
    inFlight.current = true;
    try {
      // UC23: the first save after the editor opened starts a version; later ones merge into it.
      const updated = await writes.update({ id: taskId, version: baseRef.current }, patch, savedOnce.current);
      savedOnce.current = true;
      baseRef.current = updated.version;
      setError(null);
    } catch (err) {
      if (err instanceof ApiFailure && err.code === 'version-conflict') {
        const current = await writes.fetchCurrent(taskId).catch(() => null);
        if (current) {
          conflictRef.current = true;
          setConflict({ current, mine: draftRef.current ?? textOf(current), patch: { ...patch, ...pending.current } });
          pending.current = {};
        } else {
          setError(errorMessage(err));
        }
      } else {
        setError(errorMessage(err));
      }
    } finally {
      inFlight.current = false;
    }
    if (Object.keys(pending.current).length > 0) await flush();
  }, [taskId, writes]);

  // Unsaved text is saved when the dialog closes or steps to another task.
  useEffect(
    () => () => {
      void flush();
    },
    [flush],
  );

  // T-053 C3: while a save error is shown, the background and `Esc` leave the dialog open, and the
  // dialog does not step away; ✕ still closes it.
  useEffect(() => {
    hold(error !== null);
    return () => hold(false);
  }, [error, hold]);

  const change = (patch: Record<string, unknown>, delay: number) => {
    pending.current = { ...pending.current, ...patch };
    if (timer.current) clearTimeout(timer.current);
    if (delay === 0) void flush();
    else timer.current = setTimeout(() => void flush(), delay);
  };

  useShortcut('editor.save', () => void flush());
  useShortcut('editor.saveClose', () => {
    void flush().then(close);
  });

  const subtasks = useMemo(() => (tasks ?? []).filter((x) => x.parentTaskId === taskId), [tasks, taskId]);
  const progress = tasks ? progressOf(tasks, taskId) : null;

  if (isError) return <p className="text-sm text-danger">{t('task.error.notFound')}</p>;
  if (!server || !draft) return <p className="text-sm text-muted">{t('project.loading')}</p>;
  const readOnly = server.deletedAt !== null;
  const parent = server.parentTaskId ? tasks?.find((x) => x.id === server.parentTaskId) : undefined;

  const setStatus = (status: TaskStatus) => {
    if (status === 'done' && server.status !== 'done' && server.parentTaskId === null && tasks && openSubtasks(tasks, taskId).length > 0) {
      setAsking(openSubtasks(tasks, taskId).length);
      return;
    }
    change({ status }, 0);
  };
  const complete = (choice: OpenSubtaskChoice | null) => {
    setAsking(0);
    if (choice) change({ status: 'done', openSubtasks: choice }, 0);
  };
  const moveTo = async (containerId: string) => {
    await flush();
    if (baseRef.current === null) return;
    try {
      const moved = await writes.move({ id: taskId, version: baseRef.current }, { containerId });
      baseRef.current = moved.version;
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const addSubtask = async (e: FormEvent) => {
    e.preventDefault();
    if (newSubtask.trim() === '') return;
    try {
      await writes.create({ parentTaskId: taskId, title: newSubtask });
      setNewSubtask('');
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const toggleSubtask = async (sub: Task) => {
    try {
      await writes.update(sub, { status: toggledDone(sub.status) });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <div data-testid="task-edit-form" data-task-id={taskId} data-version={server.version} className="flex flex-col gap-3">
      {readOnly ? (
        <p role="status" className="text-[13px] text-danger">
          {t('task.editor.inTrash')}
        </p>
      ) : null}
      {server.occurrenceDate ? (
        // T-022: a task a recurring template created; completing or dropping it does not change the next one (UC11).
        <p data-testid="task-occurrence" className="text-[13px] text-muted">
          {t('tasks.recurrence.occurrence', { date: dateLabel(server.occurrenceDate) })}
        </p>
      ) : null}
      {parent ? (
        <p className="text-[13px] text-muted">
          {t('task.editor.subtaskOf')}{' '}
          <button type="button" data-testid="task-open-parent" className="font-semibold text-fg underline" onClick={() => onOpenTask(parent.id)}>
            {parent.title}
          </button>
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <Label htmlFor={ids.title}>{t('task.field.title')}</Label>
        <input
          id={ids.title}
          data-testid="task-title"
          // biome-ignore lint/a11y/noAutofocus: the editor opens to edit the title (spec § 6)
          autoFocus={focus === 'title'}
          readOnly={readOnly}
          className={fieldClass}
          value={draft.title}
          onChange={(e) => {
            const next = { ...draft, title: e.target.value };
            setText(next);
            if (e.target.value.trim() !== '') change({ title: e.target.value }, TEXT_SAVE_DELAY_MS);
          }}
          onKeyDown={(e) => {
            // Enter saves at once; Ctrl+Enter is "save and close" of the shortcut table (T-053 C3).
            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              void flush();
            }
          }}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label>{t('task.field.container')}</Label>
        <ContainerPicker value={server.containerId} onChange={(id) => void moveTo(id)} disabled={readOnly || server.parentTaskId !== null} autoFocus={focus === 'container'} />
      </div>
      <div className="flex flex-col gap-1">
        <Label>{t('task.field.status')}</Label>
        <StatusButtons value={server.status} onChange={setStatus} disabled={readOnly} />
      </div>
      <div className="flex flex-col gap-1">
        <Label>{t('task.field.priority')}</Label>
        <PriorityButtons value={server.priority} onChange={(priority) => change({ priority }, 0)} disabled={readOnly} />
      </div>
      <div className="flex flex-col gap-1">
        <Label>{t('task.owner.label')}</Label>
        <PersonPicker
          label={t('task.owner.label')}
          testId="task-owner-picker"
          value={server.ownerPersonId ? { kind: 'person', id: server.ownerPersonId } : null}
          onChange={(target) => change({ ownerPersonId: target?.id ?? null }, 0)}
          disabled={readOnly}
        />
      </div>
      <div className="flex flex-col gap-1">
        <Label>{t('task.waiting.label')}</Label>
        <PersonPicker
          label={t('task.waiting.label')}
          testId="task-waiting-picker"
          withOrganizations
          value={waitingTarget(server)}
          // T-014: choosing someone makes the task waiting; the owner stays (spec § 5 WaitingOn).
          onChange={(target) => change({ waitingOn: toWaitingOn(target) }, 0)}
          disabled={readOnly}
          autoFocus={focus === 'waiting'}
        />
        {server.waitingSince ? (
          <span data-testid="task-waiting-since" className="text-[13px] text-muted">
            {t('task.waiting.since', { date: dateLabel(calendarDateIn(new Date(server.waitingSince), settings.timeZone)) })}
          </span>
        ) : null}
      </div>
      {/* T-019: the tags, chosen from the picker, which can create one (spec UC24); each change is saved at once. */}
      <ItemTagsField entity="task" entityId={taskId} disabled={readOnly} autoFocus={focus === 'tags'} />
      {/* T-023: the custom fields of tasks; nothing while the feature `custom-fields` is off. */}
      <CustomFieldsSection entity="task" entityId={taskId} type="task" readOnly={readOnly} />
      {/* T-022: the tasks that block this one and those it blocks; nothing while the feature `task-dependencies` is off. */}
      <DependencySection taskId={taskId} readOnly={readOnly} onOpenTask={onOpenTask} />
      {/* T-013: the site with one click and "needs presence at site"; nothing while the feature `sites` is off. */}
      <TaskSiteField task={server} disabled={readOnly} onChange={(patch) => change(patch, 0)} />
      <div className="flex flex-col gap-1">
        <Label>{t('task.field.due')}</Label>
        <DueField value={server.dueDate} onChange={(dueDate) => change({ dueDate }, 0)} autoFocus={focus === 'due'} disabled={readOnly} />
        {server.dueDate ? (
          <span data-testid="task-due-label" className="text-[13px] text-muted">
            {t('task.dueOn', { date: dateLabel(server.dueDate) })}
          </span>
        ) : null}
      </div>
      <div className="flex flex-col gap-1">
        <Label htmlFor={ids.start}>{t('task.field.start')}</Label>
        <input
          id={ids.start}
          type="date"
          data-testid="task-start-date"
          disabled={readOnly}
          className={cn(fieldClass, 'w-44')}
          value={server.startDate ?? ''}
          onChange={(e) => change({ startDate: e.target.value === '' ? null : e.target.value }, 0)}
        />
      </div>
      {server.parentTaskId === null ? (
        <section className="flex flex-col gap-1.5" aria-labelledby={ids.subtask}>
          <h3 id={ids.subtask} className="text-xs font-semibold text-muted">
            {progress ? t('task.editor.subtasksProgress', { done: progress.done, total: progress.total }) : t('task.editor.subtasks')}
          </h3>
          <ul data-testid="task-subtasks" className="flex flex-col gap-0.5">
            {subtasks.map((sub) => (
              <li key={sub.id} data-testid="task-subtask" className="flex items-center gap-1.5 text-[13px]">
                <button
                  type="button"
                  aria-label={t('task.toggleDone', { title: sub.title })}
                  aria-pressed={sub.status === 'done'}
                  disabled={readOnly}
                  onClick={() => void toggleSubtask(sub)}
                  className="h-6 w-6 rounded border border-line bg-surface text-fg hover:bg-surface-2"
                >
                  {STATUS_SYMBOLS[sub.status]}
                </button>
                <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onOpenTask(sub.id)}>
                  {sub.title}
                </button>
              </li>
            ))}
          </ul>
          {readOnly ? null : (
            <form onSubmit={(e) => void addSubtask(e)} className="flex gap-1.5">
              <input
                aria-label={t('task.editor.addSubtask')}
                placeholder={t('task.editor.addSubtask')}
                data-testid="task-subtask-new"
                className={cn(fieldClass, 'min-w-0 flex-1')}
                value={newSubtask}
                onChange={(e) => setNewSubtask(e.target.value)}
              />
            </form>
          )}
        </section>
      ) : null}
      {/* T-015: the text is the Markdown editor, with the link back to the note the task came from. */}
      <TaskBodyField
        task={server}
        value={draft.bodyMd}
        readOnly={readOnly}
        onChange={(bodyMd) => {
          setText({ ...draft, bodyMd });
          change({ bodyMd }, TEXT_SAVE_DELAY_MS);
        }}
      />
      {/* T-017: "add to next meeting" (UC5) with the task's title and project; nothing while the feature `meetings` is off. */}
      {readOnly ? null : <AddTopicButton draft={() => ({ text: server.title, containerId: server.containerId })} testId="task-add-topic" className="self-start" />}
      {error ? (
        <p role="alert" data-testid="task-editor-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      <HistoryPanel key={`history-${taskId}`} entity="task" id={taskId} />
      <CompletePrompt open={asking > 0} count={asking} onChoose={complete} />
      <ConflictDialog
        current={conflict ? textOf(conflict.current) : null}
        mine={conflict?.mine ?? draft}
        onKeepMine={() => {
          if (!conflict) return;
          // The fields this tab changed keep its text; the others take the current version.
          const current = textOf(conflict.current);
          setText({
            title: 'title' in conflict.patch ? conflict.mine.title : current.title,
            bodyMd: 'bodyMd' in conflict.patch ? conflict.mine.bodyMd : current.bodyMd,
          });
          baseRef.current = conflict.current.version;
          pending.current = { ...conflict.patch, ...pending.current };
          conflictRef.current = false;
          setConflict(null);
          void flush();
        }}
        onUseCurrent={() => {
          if (!conflict) return;
          baseRef.current = conflict.current.version;
          pending.current = {};
          conflictRef.current = false;
          setText(textOf(conflict.current));
          setConflict(null);
        }}
      />
    </div>
  );
}
