// The app shell (spec § 6, § 6.3; T-043, `D-074`): the left sidebar, the top bar above the content
// (workspace switcher, capture line and the icon buttons), the content area and the side panel.
// Every screen renders inside the content area (`<Outlet />`). T-044: the breadcrumb is above it;
// each page gives its path with <PagePath> (breadcrumb.tsx). T-045: the create dialogs; while the side
// panel is open the content column is at most 1 200 px wide and the panel is directly beside it.
import { Outlet, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { CreateDialogProvider } from '../create/CreateDialogs.tsx';
import { UndoKeys } from '../history/UndoKeys.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';
import { ShortcutHelp } from '../shortcuts/ShortcutHelp.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { anyEnabled } from '../workspace/selection.ts';
import { cn } from '../lib/utils.ts';
import { Breadcrumb, PageInfoProvider } from './breadcrumb.tsx';
import { SCREENS } from './screens.ts';
import { SidePanel, SidePanelProvider, useSidePanel } from './side-panel.tsx';
import { Sidebar } from './Sidebar.tsx';
import { TopBar } from './TopBar.tsx';

/** Handles one "go to" shortcut; one instance per screen that has one. */
function GotoShortcut({ action, path }: { action: string; path: string }) {
  const navigate = useNavigate();
  useShortcut(action, () => void navigate({ to: path }));
  return null;
}

/**
 * The sidebar, the content column and the side panel. While the panel is open the column is at most
 * 1 200 px wide (T-045 C6, spec § 6 "Task editor"), so the panel stays beside the list on a wide window.
 */
function Columns({ onOpenShortcuts }: { onOpenShortcuts(): void }) {
  const workspace = useActiveWorkspace();
  const panelOpen = useSidePanel().content !== null;
  return (
    <div className="flex min-h-screen items-start bg-canvas text-fg">
      <Sidebar />
      <div data-testid="content-column" className={cn('flex min-w-0 flex-1 flex-col', panelOpen && 'max-w-[1200px]')}>
        <TopBar onOpenShortcuts={onOpenShortcuts} />
        <Breadcrumb />
        {/* A switch remounts the screen: no state of the other workspace survives (T-033 C2). */}
        <main key={workspace.id} data-testid="content" className="flex min-w-0 flex-col gap-3.5 px-[18px] pb-8 pt-3.5">
          <Outlet />
        </main>
      </div>
      <SidePanel />
    </div>
  );
}

export function Shell() {
  const navigate = useNavigate();
  const [helpOpen, setHelpOpen] = useState(false);
  useShortcut('global.help', () => setHelpOpen(true));
  useShortcut('global.search', () => void navigate({ to: '/search' }));
  const workspace = useActiveWorkspace();
  // T-043 C5: a screen that is not built has no active "go to" shortcut.
  const screens = SCREENS.filter((s) => s.built && anyEnabled(s.features, workspace.settings.features));

  return (
    <SidePanelProvider>
      <PageInfoProvider>
        <CreateDialogProvider>
          <Columns onOpenShortcuts={() => setHelpOpen(true)} />
          {screens.flatMap((s) => (s.shortcut ? [<GotoShortcut key={s.id} action={s.shortcut} path={s.path} />] : []))}
          <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
          {/* T-027: Ctrl+Z / Ctrl+Shift+Z, undo and redo of the last action in this tab. */}
          <UndoKeys />
        </CreateDialogProvider>
      </PageInfoProvider>
    </SidePanelProvider>
  );
}
