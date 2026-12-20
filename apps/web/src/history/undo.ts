// Undo and redo of the last action in this tab (task T-027 O5; spec § 6.1 `Ctrl+Z` / `Ctrl+Shift+Z`,
// § 11 "undo of the last action"). Pure state, no React.
//
// Every successful write of the tab answers with the versions it wrote (`WRITES_HEADER`); each
// answer is one action on the undo stack. An undo sends the action's versions to
// `POST history/undo`, which sets them back as new versions; the versions of that answer go on the
// redo stack, and a redo is the undo of the undo. A new action empties the redo stack. The stacks
// live in this tab only: another tab has its own.
import { parseWrites, WRITES_HEADER, type WriteRef } from '@valmu/schema';

/** One action: the workspace it was made in and the versions it wrote. */
export interface UndoAction {
  workspaceId: string;
  writes: WriteRef[];
}

/** The most actions each stack keeps. */
export const UNDO_DEPTH = 50;

const WORKSPACE_PATH = /^\/api\/w\/([^/]+)\//;
const UNDO_PATH = /^\/api\/w\/[^/]+\/history\/undo$/;

function sameWrites(a: readonly WriteRef[], b: readonly WriteRef[]): boolean {
  return a.length === b.length && a.every((w, i) => w.entity === b[i]?.entity && w.id === b[i]?.id && w.versionNo === b[i]?.versionNo);
}

export class UndoStack {
  private undos: UndoAction[] = [];
  private redos: UndoAction[] = [];

  /** Records the answer of a write of the tab. The undo route itself is recorded by `undo()` and `redo()`. */
  record(path: string, headers: Pick<Headers, 'get'>): void {
    const raw = WORKSPACE_PATH.exec(path)?.[1];
    const workspaceId = raw === undefined ? undefined : decodeURIComponent(raw);
    if (!workspaceId || UNDO_PATH.test(path)) return;
    const writes = parseWrites(headers.get(WRITES_HEADER));
    if (writes.length === 0) return;
    // Autosaves that merge into one version repeat the same versions: one action.
    const last = this.undos.at(-1);
    if (!(last && last.workspaceId === workspaceId && sameWrites(last.writes, writes))) this.push(this.undos, { workspaceId, writes });
    this.redos = [];
  }

  canUndo(): boolean {
    return this.undos.length > 0;
  }

  canRedo(): boolean {
    return this.redos.length > 0;
  }

  /**
   * Undoes the newest action with `send` (the call of `POST history/undo`, which returns the versions
   * it wrote). Returns false when there is nothing to undo. A refused undo is dropped from the stack
   * and its error is thrown.
   */
  async undo(send: (action: UndoAction) => Promise<WriteRef[]>): Promise<boolean> {
    return this.step(this.undos, this.redos, send);
  }

  async redo(send: (action: UndoAction) => Promise<WriteRef[]>): Promise<boolean> {
    return this.step(this.redos, this.undos, send);
  }

  private async step(from: UndoAction[], to: UndoAction[], send: (action: UndoAction) => Promise<WriteRef[]>): Promise<boolean> {
    const action = from.pop();
    if (!action) return false;
    const writes = await send(action);
    if (writes.length > 0) this.push(to, { workspaceId: action.workspaceId, writes });
    return true;
  }

  private push(stack: UndoAction[], action: UndoAction): void {
    stack.push(action);
    if (stack.length > UNDO_DEPTH) stack.shift();
  }
}
