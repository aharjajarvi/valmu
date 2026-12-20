// Provides the active workspace (active.ts) around the router (task T-033, spec § 3.1):
// - the first start (no workspace registered) shows the first-start screen instead of the shell;
// - otherwise the active workspace is the one chosen last in this browser, or the first one;
// - `Alt+Shift+1…9` switch to the n-th entry of the switcher;
// - the active workspace's accent colour becomes the page's accent.
// The workspace list and `me` refetch on every `workspace` change event.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { useLiveRefresh } from '../live-refresh.ts';
import { useShortcut } from '../shortcuts/engine.tsx';
import { useAccentColour } from '../theme/theme.tsx';
import { ActiveWorkspaceContext, type ActiveWorkspaceValue } from './active.ts';
import { fetchMe, fetchWorkspaces, QUERY_KEYS, WORKSPACE_ENTITY } from './api.ts';
import { FirstStart } from './FirstStart.tsx';
import { chooseActive, isUsable, readStoredActive, storeActive, switcherEntries } from './selection.ts';

const SHORTCUT_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function WorkspaceShortcut({ n, onPress }: { n: number; onPress(n: number): void }) {
  useShortcut(`global.workspace${n}`, () => onPress(n));
  return null;
}

function Message({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <main data-testid={testId} className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-3 bg-canvas p-6 text-fg">
      {children}
    </main>
  );
}

export interface WorkspaceGateProps {
  children: ReactNode;
  /** Called after a switch, with the new workspace ID (the app leaves an item page there). */
  onSwitched?(workspaceId: string): void;
}

export function WorkspaceGate({ children, onSwitched }: WorkspaceGateProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const me = useQuery({ queryKey: QUERY_KEYS.me, queryFn: fetchMe });
  const firstStart = me.data?.firstStart ?? false;
  const list = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces, enabled: me.isSuccess && !firstStart });
  useLiveRefresh([WORKSPACE_ENTITY], () => {
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
  });

  const [preferred, setPreferred] = useState<string | null>(() => readStoredActive());
  const active = list.data ? chooseActive(list.data, preferred) : undefined;
  useAccentColour(active?.settings.accentColour);

  const switchTo = useCallback(
    (workspaceId: string) => {
      const target = list.data?.find((w) => w.id === workspaceId);
      if (!target || !isUsable(target)) return;
      storeActive(workspaceId);
      setPreferred(workspaceId);
      if (workspaceId !== active?.id) onSwitched?.(workspaceId);
    },
    [list.data, active?.id, onSwitched],
  );

  const onNumber = useCallback(
    (n: number) => {
      const entry = list.data ? switcherEntries(list.data)[n - 1] : undefined;
      if (entry) switchTo(entry.id);
    },
    [list.data, switchTo],
  );

  const value = useMemo<ActiveWorkspaceValue | null>(() => (active ? { workspace: active, switchTo } : null), [active, switchTo]);

  if (me.isError || list.isError) {
    return (
      <Message testId="workspace-load-error">
        <h1 className="text-xl font-bold">{t('workspace.loadError')}</h1>
      </Message>
    );
  }
  if (!me.data) return null;
  if (firstStart) {
    return (
      <FirstStart
        onCreated={(workspace) => {
          storeActive(workspace.id);
          setPreferred(workspace.id);
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
        }}
        onRestored={() => {
          // T-039: the run is over; the restored workspaces (or the first-start screen again after a cancel).
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
          void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
        }}
      />
    );
  }
  if (!list.data) return null;
  if (!value) {
    return (
      <Message testId="no-usable-workspace">
        <h1 className="text-xl font-bold">{t('workspace.noneUsable.title')}</h1>
        <p>{t('workspace.noneUsable.body')}</p>
        <ul className="list-disc pl-5">
          {list.data.map((w) => (
            <li key={w.id}>{t('workspace.missingFolder', { dir: w.dir })}</li>
          ))}
        </ul>
      </Message>
    );
  }
  return (
    <ActiveWorkspaceContext.Provider value={value}>
      {SHORTCUT_NUMBERS.map((n) => (
        <WorkspaceShortcut key={n} n={n} onPress={onNumber} />
      ))}
      {children}
    </ActiveWorkspaceContext.Provider>
  );
}
