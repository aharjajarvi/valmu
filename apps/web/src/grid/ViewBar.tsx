// The saved views of the Tasks screen (task T-019; spec UC26): one button per view (the built-in ones
// first, named in the UI language unless renamed), and the actions on the open view: save its setup,
// save as a new view, rename, pin to the sidebar, reset a built-in view, delete a view of one's own.
// A view whose filter names a deleted project, area, person, tag or site shows a warning (C4).
import { type MessageKey, msg } from '@valmu/i18n';
import type { BuiltinViewKey, SavedView, ViewWarning } from '@valmu/schema';
import { Link } from '@tanstack/react-router';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';

export const BUILTIN_VIEW_NAMES: Readonly<Record<BuiltinViewKey, MessageKey>> = {
  'my-tasks': msg('view.builtin.myTasks'),
  waiting: msg('view.builtin.waiting'),
  overdue: msg('view.builtin.overdue'),
  inbox: msg('view.builtin.inbox'),
  'this-week': msg('view.builtin.thisWeek'),
};

const WARNING_TEXT: Readonly<Record<ViewWarning['kind'], MessageKey>> = {
  container: msg('view.warning.container'),
  person: msg('view.warning.person'),
  tag: msg('view.warning.tag'),
  site: msg('view.warning.site'),
};

/** A view's name: its own, or the built-in one in the UI language (spec § 6.2). */
export function useViewName(): (view: SavedView) => string {
  const { t } = useI18n();
  return (view) => view.name ?? (view.builtinKey ? t(BUILTIN_VIEW_NAMES[view.builtinKey]) : '');
}

export function viewPath(view: SavedView | null): string {
  return view ? `/tasks/views/${view.id}` : '/tasks';
}

type Editing = { kind: 'new' } | { kind: 'rename' } | null;

export function ViewBar({
  views,
  active,
  dirty,
  busy,
  onSave,
  onCreate,
  onRename,
  onPin,
  onReset,
  onDelete,
}: {
  views: readonly SavedView[];
  active: SavedView | null;
  dirty: boolean;
  busy: boolean;
  onSave(): void;
  onCreate(name: string): void;
  onRename(name: string): void;
  onPin(pinned: boolean): void;
  onReset(): void;
  onDelete(): void;
}) {
  const { t } = useI18n();
  const nameOf = useViewName();
  const inputId = useId();
  const [editing, setEditing] = useState<Editing>(null);
  const [name, setName] = useState('');

  const start = (kind: 'new' | 'rename') => {
    setEditing({ kind });
    setName(kind === 'rename' && active ? nameOf(active) : '');
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = name.trim();
    if (value === '' || !editing) return;
    if (editing.kind === 'new') onCreate(value);
    else onRename(value);
    setEditing(null);
  };

  return (
    <section aria-label={t('view.bar.label')} data-testid="view-bar" className="flex flex-col gap-2">
      <nav aria-label={t('view.list.label')} className="flex flex-wrap items-center gap-1">
        <Link
          to="/tasks"
          data-testid="view-all"
          activeOptions={{ exact: true }}
          className="min-h-7 rounded-md border border-line px-2 py-0.5 text-[13px] hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          activeProps={{ className: 'bg-surface-2 font-semibold text-accent' }}
          inactiveProps={{ className: 'bg-surface text-fg' }}
        >
          {t('view.all')}
        </Link>
        {views.map((v) => (
          <Link
            key={v.id}
            to={viewPath(v)}
            data-testid="view-tab"
            data-view-id={v.id}
            data-builtin={v.builtinKey ?? ''}
            className={cn(
              'min-h-7 rounded-md border border-line px-2 py-0.5 text-[13px] hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
              active?.id === v.id ? 'bg-surface-2 font-semibold text-accent' : 'bg-surface text-fg',
            )}
            aria-current={active?.id === v.id ? 'page' : undefined}
          >
            {nameOf(v)}
            {v.warnings.length > 0 ? (
              <span className="ml-1 text-warn">
                <span aria-hidden="true">!</span>
                <span className="sr-only">{t('view.warning.mark')}</span>
              </span>
            ) : null}
          </Link>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-1.5">
        <span data-testid="view-current" className="text-[13px] font-semibold">
          {active ? nameOf(active) : t('view.all')}
        </span>
        {dirty ? (
          <span data-testid="view-dirty" className="text-xs text-muted">
            {t('view.dirty')}
          </span>
        ) : null}
        {active && dirty ? (
          <Button size="sm" variant="primary" data-testid="view-save" disabled={busy} onClick={onSave}>
            {t('view.save')}
          </Button>
        ) : null}
        <Button size="sm" data-testid="view-save-as" disabled={busy} onClick={() => start('new')}>
          {t('view.saveAs')}
        </Button>
        {active ? (
          <>
            <Button size="sm" data-testid="view-rename" disabled={busy} onClick={() => start('rename')}>
              {t('view.rename')}
            </Button>
            <Button size="sm" data-testid="view-pin" aria-pressed={active.pinned} disabled={busy} onClick={() => onPin(!active.pinned)}>
              {active.pinned ? t('view.unpin') : t('view.pin')}
            </Button>
            {active.builtinKey ? (
              <Button size="sm" data-testid="view-reset" disabled={busy} onClick={onReset}>
                {t('view.reset')}
              </Button>
            ) : (
              <Button size="sm" data-testid="view-delete" disabled={busy} onClick={onDelete}>
                {t('view.delete')}
              </Button>
            )}
          </>
        ) : null}
      </div>
      {editing ? (
        <form onSubmit={submit} className="flex flex-wrap items-center gap-1.5" data-testid="view-name-form">
          <label htmlFor={inputId} className="text-xs font-semibold text-muted">
            {editing.kind === 'new' ? t('view.newName') : t('view.renameTo')}
          </label>
          <input
            id={inputId}
            data-testid="view-name-input"
            // biome-ignore lint/a11y/noAutofocus: the form opens to type the name
            autoFocus
            maxLength={80}
            className="min-h-[30px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setEditing(null);
              }
            }}
          />
          <Button type="submit" size="sm" variant="primary" data-testid="view-name-ok" disabled={name.trim() === ''}>
            {editing.kind === 'new' ? t('view.create') : t('view.renameOk')}
          </Button>
          <Button size="sm" data-testid="view-name-cancel" onClick={() => setEditing(null)}>
            {t('view.cancel')}
          </Button>
        </form>
      ) : null}
      {active && active.warnings.length > 0 ? (
        <div role="alert" data-testid="view-warning" className="rounded-md border border-warn bg-warn-bg px-2.5 py-1.5 text-[13px] text-warn">
          <p className="font-semibold">{t('view.warning.title')}</p>
          <ul className="m-0 list-disc pl-5">
            {[...new Set(active.warnings.map((w) => w.kind))].map((kind) => (
              <li key={kind} data-testid="view-warning-item" data-kind={kind}>
                {t(WARNING_TEXT[kind], { count: active.warnings.filter((w) => w.kind === kind).length })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
