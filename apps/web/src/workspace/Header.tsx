// The workspace part of the top bar (spec § 3.1, § 6 "Top bar"; T-043): "The active workspace has
// its own accent colour and name in the header, so it is always clear where a capture will land."
// The name is the label of the workspace switcher's button. It reads the active
// workspace's own settings route, under a key that starts with the workspace ID (api.ts), so a
// switch never shows the other workspace's values; the end-to-end test of C2 relies on that.
import { useQuery } from '@tanstack/react-query';
import { useI18n } from '../i18n/context.tsx';
import { useLiveRefresh } from '../live-refresh.ts';
import { useActiveWorkspaceId } from './active.ts';
import { fetchWorkspace, WORKSPACE_ENTITY, workspaceQueryKey } from './api.ts';
import { WorkspaceSwitcher } from './Switcher.tsx';

export function WorkspaceHeader() {
  const { t } = useI18n();
  const workspaceId = useActiveWorkspaceId();
  const query = useQuery({ queryKey: workspaceQueryKey(workspaceId, 'settings'), queryFn: () => fetchWorkspace(workspaceId) });
  useLiveRefresh([WORKSPACE_ENTITY], () => void query.refetch());
  const workspace = query.data;
  const settings = workspace?.settings;

  return (
    <section
      data-testid="workspace-header"
      aria-label={t('workspace.header.label')}
      className="flex min-h-9 min-w-0 flex-none items-center gap-2 rounded-md border border-line border-l-4 border-l-accent bg-surface pr-2"
    >
      <WorkspaceSwitcher>
        <span data-testid="workspace-header-name" className="max-w-[220px] min-w-0 flex-1 truncate text-left font-semibold text-accent">
          {settings?.name ?? '…'}
        </span>
      </WorkspaceSwitcher>
      {settings?.capturePrefix ? (
        <span data-testid="workspace-header-prefix" className="font-mono text-xs text-muted">
          {t('workspace.header.prefix', { prefix: settings.capturePrefix })}
        </span>
      ) : null}
      {workspace?.state === 'read-only' ? (
        <span data-testid="workspace-header-read-only" className="rounded-md bg-warn-bg px-2 text-xs text-warn">
          {t('workspace.header.readOnly')}
        </span>
      ) : null}
    </section>
  );
}
