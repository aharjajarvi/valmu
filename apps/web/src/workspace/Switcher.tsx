// The workspace switcher at the start of the top bar (spec § 3.1, § 6; T-043): a button
// with the active workspace's colour and name, and a list of the workspaces that are not
// archived, in sort order, each with its `Alt+Shift+n` key. A missing workspace is listed and
// cannot be chosen; a read-only one is marked.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { WorkspaceSummary } from '@valmu/schema';
import { ChevronDown } from 'lucide-react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { settingsPath } from '../settings/sections.ts';
import { useBindings } from '../shortcuts/engine.tsx';
import { accentStyle } from '../theme/accent.ts';
import { useTheme } from '../theme/theme.tsx';
import { useActiveWorkspace, useSwitchWorkspace } from './active.ts';
import { fetchWorkspaces, QUERY_KEYS } from './api.ts';
import { isUsable, switcherEntries } from './selection.ts';

/** A colour dot of a workspace; its colour is the workspace's accent variant for the theme. */
export function WorkspaceDot({ colour }: { colour: string | undefined }) {
  const theme = useTheme();
  return (
    <span
      aria-hidden="true"
      data-testid="workspace-dot"
      className="inline-block h-2.5 w-2.5 flex-none rounded-full bg-accent"
      style={colour ? accentStyle(colour, theme) : undefined}
    />
  );
}

function Entry({ workspace, n, active, onPick }: { workspace: WorkspaceSummary; n: number; active: boolean; onPick(): void }) {
  const { t } = useI18n();
  const bindings = useBindings();
  const key = n <= 9 ? bindings[`global.workspace${n}`]?.[0] : undefined;
  const usable = isUsable(workspace);
  const name = workspace.settings?.name ?? t('workspace.missingName');
  return (
    <li>
      <button
        type="button"
        data-testid={`workspace-option-${n}`}
        aria-current={active ? 'true' : undefined}
        disabled={!usable}
        onClick={onPick}
        className="flex min-h-[34px] w-full items-center gap-2 rounded-[5px] px-2.5 text-left text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed"
      >
        <WorkspaceDot colour={workspace.settings?.accentColour} />
        <span className={active ? 'min-w-0 flex-1 truncate font-semibold' : 'min-w-0 flex-1 truncate'}>{name}</span>
        {workspace.state === 'read-only' ? <span className="text-xs text-warn">{t('workspace.state.read-only')}</span> : null}
        {workspace.state === 'missing' ? <span className="text-xs text-danger">{t('workspace.state.missing')}</span> : null}
        {key ? <kbd className="font-mono text-xs text-muted">{key}</kbd> : null}
      </button>
    </li>
  );
}

/** `children`: the visible label of the button (the header's name of the workspace, T-043); by default the active workspace's name. */
export function WorkspaceSwitcher({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  const active = useActiveWorkspace();
  const switchTo = useSwitchWorkspace();
  const list = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces });
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const entries = switcherEntries(list.data ?? []);

  // Esc closes the open list.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <div data-testid="workspace-switcher" className="relative flex min-w-0 flex-col">
      <button
        type="button"
        data-testid="workspace-switcher-button"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={t('workspace.switcher.label', { name: active.settings.name })}
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-[34px] w-full min-w-0 items-center gap-2 rounded-[5px] px-2 font-semibold text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <WorkspaceDot colour={undefined} />
        {children ?? (
          <span data-testid="workspace-switcher-name" className="min-w-0 flex-1 truncate text-left">
            {active.settings.name}
          </span>
        )}
        {/* T-051: an icon, not a text character. */}
        <ChevronDown aria-hidden="true" data-testid="workspace-switcher-arrow" size={14} className="flex-none text-muted" />
      </button>
      {open ? (
        <div id={menuId} data-testid="workspace-menu" className="absolute left-0 top-full z-30 mt-1 w-72 rounded-md border border-line bg-surface p-1 shadow-lg">
          <ul className="flex flex-col gap-0.5">
            {entries.map((w, i) => (
              <Entry
                key={w.id}
                workspace={w}
                n={i + 1}
                active={w.id === active.id}
                onPick={() => {
                  switchTo(w.id);
                  setOpen(false);
                }}
              />
            ))}
          </ul>
          <Link
            to={settingsPath('workspaces')}
            data-testid="workspace-manage"
            onClick={() => setOpen(false)}
            className="mt-1 flex min-h-[30px] items-center rounded-[5px] px-2.5 text-[13px] text-accent hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {t('workspace.switcher.manage')}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
