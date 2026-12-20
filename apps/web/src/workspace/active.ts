// The active workspace of the client (task T-033, spec § 3.1): the ONE source that every screen,
// query and navigation entry reads. `WorkspaceGate` (WorkspaceGate.tsx) provides it around the
// router; inside the shell there is always an active workspace whose database is open
// (`state` `ok` or `read-only`, `settings` set).
//
//   const workspaceId = useActiveWorkspaceId();
//   useQuery({ queryKey: workspaceQueryKey(workspaceId, 'projects'), queryFn: ... });
//
// A switch changes the value and remounts the content area, so a screen starts again with the
// new workspace. The choice is kept in the browser over a reload (selection.ts).
import type { WorkspaceSettings, WorkspaceSummary } from '@valmu/schema';
import { createContext, useContext } from 'react';

/** The active workspace: a summary whose `settings` is set. */
export type ActiveWorkspace = WorkspaceSummary & { settings: WorkspaceSettings };

export interface ActiveWorkspaceValue {
  workspace: ActiveWorkspace;
  /** Makes another workspace of the user active. */
  switchTo(workspaceId: string): void;
}

export const ActiveWorkspaceContext = createContext<ActiveWorkspaceValue | null>(null);

function useValue(): ActiveWorkspaceValue {
  const value = useContext(ActiveWorkspaceContext);
  if (!value) throw new Error('active workspace hook outside <WorkspaceGate>');
  return value;
}

/** The ID of the active workspace. */
export function useActiveWorkspaceId(): string {
  return useValue().workspace.id;
}

/** The active workspace: ID, role, state (`ok` or `read-only`) and settings. */
export function useActiveWorkspace(): ActiveWorkspace {
  return useValue().workspace;
}

/** The function that switches the active workspace. */
export function useSwitchWorkspace(): (workspaceId: string) => void {
  return useValue().switchTo;
}
