// Autosave of a note's text (task T-015; spec UC23, § 3.3 "A stale edit is rejected and nothing is
// lost"; the rules of `D-033` for the task editor): the text is saved 400 ms after the last change;
// the first save after opening starts a version and later ones merge into it; a newer version from
// the server is taken over only while nothing local is unsaved; a save based on an outdated version
// is refused by the server and the page shows both texts until the user chooses.
import { type MessageKey, msg } from '@valmu/i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure } from './data.ts';

/** Wait after the last change before the text is saved. */
export const TEXT_SAVE_DELAY_MS = 400;

export interface Saved {
  version: number;
  bodyMd: string;
}

export interface AutosaveOptions {
  /** The text and version as stored; undefined while loading; version null: nothing stored yet (a new journal page). */
  server: { version: number | null; bodyMd: string } | undefined;
  save(base: number | null, bodyMd: string, merge: boolean): Promise<Saved>;
  /** The stored state now, bypassing the cache (after a conflict); null when there is none. */
  fetchCurrent(): Promise<Saved | null>;
}

/** What a change of the stored text made elsewhere than in the editor gives back (T-041). */
export interface Transformed extends Saved {
  /** The change applied to what the user typed while it ran, based on the text it started from. */
  rebase(typed: string): string;
}

export interface Autosave {
  /** The text being edited; undefined while loading. */
  text: string | undefined;
  setText(bodyMd: string): void;
  flush(): Promise<void>;
  /**
   * T-041: a server-side change of this text. Everything typed is saved first, then `run` gets the
   * stored version and text; saves wait until it is done, and what was typed meanwhile is kept and
   * saved on top of the new version. Resolves to false, without calling `run`, while the text cannot be
   * saved (a failed save, an open conflict, no stored version yet). An error of `run` is thrown.
   */
  transform(run: (saved: Saved) => Promise<Transformed>): Promise<boolean>;
  conflict: { current: string; mine: string } | null;
  keepMine(): void;
  useCurrent(): void;
  error: MessageKey | null;
}

export function useAutosave({ server, save, fetchCurrent }: AutosaveOptions): Autosave {
  const [text, setTextState] = useState<string | undefined>(server?.bodyMd);
  const textRef = useRef<string | undefined>(server?.bodyMd);
  const baseRef = useRef<number | null | undefined>(server === undefined ? undefined : server.version);
  const pending = useRef<string | undefined>(undefined);
  const running = useRef<Promise<void> | null>(null);
  const savedOnce = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const conflictRef = useRef(false);
  const [conflict, setConflict] = useState<{ current: string; mine: string; version: number } | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const fetchRef = useRef(fetchCurrent);
  fetchRef.current = fetchCurrent;
  const serverRef = useRef(server);
  serverRef.current = server;

  const show = useCallback((next: string) => {
    textRef.current = next;
    setTextState(next);
  }, []);

  useEffect(() => {
    if (!server) return;
    const idle = running.current === null && pending.current === undefined && !conflictRef.current;
    if (baseRef.current === undefined || (server.version !== baseRef.current && idle)) {
      baseRef.current = server.version;
      show(server.bodyMd);
    }
  }, [server, show]);

  /** Saves what is pending; waits for a save in flight first, so that it resolves once everything typed is stored. */
  const flush = useCallback(async (): Promise<void> => {
    if (running.current) await running.current;
    if (timer.current) clearTimeout(timer.current);
    if (running.current || conflictRef.current || baseRef.current === undefined || pending.current === undefined) return;
    const body = pending.current;
    const base = baseRef.current;
    pending.current = undefined;
    let failed = false;
    const save = (async () => {
      try {
        // UC23: the first save after opening starts a version; later ones merge into it.
        const saved = await saveRef.current(base, body, savedOnce.current);
        savedOnce.current = true;
        baseRef.current = saved.version;
        setError(null);
        // The server stores a link to nothing as text (spec § 9); show what it stored.
        if (pending.current === undefined && saved.bodyMd !== body) show(saved.bodyMd);
      } catch (err) {
        failed = true;
        if (err instanceof ApiFailure && err.code === 'version-conflict') {
          const current = await fetchRef.current().catch(() => null);
          if (current) {
            conflictRef.current = true;
            setConflict({ current: current.bodyMd, mine: textRef.current ?? body, version: current.version });
            pending.current = undefined;
            return;
          }
        }
        // Kept for the next change or Ctrl+S; never retried in a loop.
        pending.current ??= body;
        setError(msg('note.error.save'));
      }
    })();
    running.current = save;
    try {
      await save;
    } finally {
      running.current = null;
    }
    if (!failed && pending.current !== undefined && !conflictRef.current) await flush();
  }, [show]);

  const transform = useCallback(
    async (run: (saved: Saved) => Promise<Transformed>): Promise<boolean> => {
      await flush();
      while (running.current) await running.current;
      const version = baseRef.current;
      const bodyMd = textRef.current;
      if (conflictRef.current || pending.current !== undefined || typeof version !== 'number' || bodyMd === undefined) return false;
      let failure: { error: unknown } | null = null;
      const work = (async () => {
        try {
          const next = await run({ version, bodyMd });
          baseRef.current = next.version;
          // The next autosave starts a version of its own, so an undo of this change does not take typing along.
          savedOnce.current = false;
          // Another tab may have saved after it already; the effect above skipped that while this ran.
          const seen = serverRef.current;
          if (pending.current === undefined) {
            const newest = seen && typeof seen.version === 'number' && seen.version > next.version ? { version: seen.version, bodyMd: seen.bodyMd } : next;
            baseRef.current = newest.version;
            show(newest.bodyMd);
          } else {
            pending.current = next.rebase(pending.current);
            show(pending.current);
          }
        } catch (error) {
          failure = { error };
          // Another tab may have changed the text: show it, unless something unsaved would be lost
          // (then the next save meets the conflict and shows both texts).
          const current = await fetchRef.current().catch(() => null);
          if (current && pending.current === undefined) {
            baseRef.current = current.version;
            show(current.bodyMd);
          }
        }
      })();
      running.current = work;
      try {
        await work;
      } finally {
        running.current = null;
      }
      if (pending.current !== undefined) void flush();
      if (failure) throw (failure as { error: unknown }).error;
      return true;
    },
    [flush, show],
  );

  // Unsaved text is saved when the editor goes away.
  useEffect(
    () => () => {
      void flush();
    },
    [flush],
  );

  const setText = useCallback(
    (bodyMd: string) => {
      if (bodyMd === textRef.current) return;
      show(bodyMd);
      pending.current = bodyMd;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), TEXT_SAVE_DELAY_MS);
    },
    [flush, show],
  );

  return {
    text,
    setText,
    flush,
    transform,
    conflict: conflict ? { current: conflict.current, mine: conflict.mine } : null,
    keepMine: () => {
      if (!conflict) return;
      baseRef.current = conflict.version;
      pending.current = conflict.mine;
      conflictRef.current = false;
      setConflict(null);
      void flush();
    },
    useCurrent: () => {
      if (!conflict) return;
      baseRef.current = conflict.version;
      pending.current = undefined;
      conflictRef.current = false;
      show(conflict.current);
      setConflict(null);
    },
    error,
  };
}
