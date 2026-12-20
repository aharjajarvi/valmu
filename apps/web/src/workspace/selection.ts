// Which workspace is active, and the order of the switcher (task T-033). Pure functions and the
// browser storage of the last choice; no React.
import type { FeatureKey, WorkspaceSummary } from '@valmu/schema';
import type { ActiveWorkspace } from './active.ts';

/** Key of the last active workspace in the browser's local storage. */
export const ACTIVE_WORKSPACE_STORAGE_KEY = 'valmu.activeWorkspace.v1';

/** A workspace whose database is open: it can be active. */
export function isUsable(w: WorkspaceSummary): w is ActiveWorkspace {
  return w.state !== 'missing' && w.settings !== null;
}

/**
 * The entries of the switcher and of `Alt+Shift+1…9`: every workspace that is not archived, in the
 * order of the API (sort order, then name; a missing workspace last, shown but not selectable).
 */
export function switcherEntries(list: readonly WorkspaceSummary[]): WorkspaceSummary[] {
  return list.filter((w) => !w.settings?.archivedAt);
}

/**
 * The active workspace: the preferred one when it is usable and not archived, otherwise the first
 * usable one that is not archived, otherwise the first usable one. Undefined when no workspace
 * of the user has an open database.
 */
export function chooseActive(list: readonly WorkspaceSummary[], preferred: string | null): ActiveWorkspace | undefined {
  const usable = list.filter(isUsable);
  const live = usable.filter((w) => !w.settings.archivedAt);
  return live.find((w) => w.id === preferred) ?? live[0] ?? usable[0];
}

/** Whether a screen tied to `features` (any of them) is on in a workspace with `enabled`. */
export function anyEnabled(features: readonly FeatureKey[] | undefined, enabled: readonly FeatureKey[]): boolean {
  return !features || features.length === 0 || features.some((f) => enabled.includes(f));
}

function storage(): Pick<Storage, 'getItem' | 'setItem'> | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function readStoredActive(): string | null {
  try {
    return storage()?.getItem(ACTIVE_WORKSPACE_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
}

export function storeActive(workspaceId: string): void {
  try {
    storage()?.setItem(ACTIVE_WORKSPACE_STORAGE_KEY, workspaceId);
  } catch {
    // A browser without storage starts on the first workspace after a reload.
  }
}
