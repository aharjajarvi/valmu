// Dispatches key presses to actions of the shortcut table. A component handles an action with
// `useShortcut(id, handler)`; an action without a handler does nothing and its keys reach the
// browser unchanged. While a modal dialog is open the dialog gets every key, except the actions
// that every open dialog names in its `data-shortcuts` (the editor dialog, `D-093`).
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import { useSettings } from '../settings/context.tsx';
import { isSingleKey, isTypingTarget, strokeFromEvent } from './keys.ts';
import { type Bindings, effectiveBindings, SHORTCUTS_BY_ID } from './table.ts';

/** How long the first stroke of a sequence (`g` of `g o`) waits for the next one. */
const SEQUENCE_TIMEOUT_MS = 1500;

interface ShortcutContextValue {
  bindings: Bindings;
  register(id: string, handler: () => void): () => void;
}

const ShortcutContext = createContext<ShortcutContextValue | null>(null);

export function ShortcutProvider({ children }: { children: ReactNode }) {
  const { settings } = useSettings();
  const bindings = useMemo(() => effectiveBindings(settings.bindings), [settings.bindings]);
  const handlers = useRef(new Map<string, (() => void)[]>());

  useEffect(() => {
    let pending = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reset = (): void => {
      pending = '';
      if (timer) clearTimeout(timer);
    };

    /**
     * The actions allowed now: all (null) while no modal dialog is open, otherwise those that every
     * open dialog names in `data-shortcuts`; a dialog without the attribute allows none.
     */
    const allowedNow = (): ReadonlySet<string> | null => {
      const named = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'), (d) => (d.dataset.shortcuts ?? '').split(' ').filter(Boolean));
      const [first, ...others] = named;
      if (first === undefined) return null;
      return new Set(first.filter((id) => others.every((ids) => ids.includes(id))));
    };

    const lookup = (candidate: string, typing: boolean, allowed: ReadonlySet<string> | null): { match?: string; prefix: boolean } => {
      let prefix = false;
      for (const [id, sequences] of Object.entries(bindings)) {
        if (allowed && !allowed.has(id)) continue;
        if (!handlers.current.get(id)?.length) continue;
        if (typing && SHORTCUTS_BY_ID.get(id)?.notWhileTyping) continue;
        for (const sequence of sequences) {
          if ((typing || !settings.singleKeyShortcuts) && isSingleKey(sequence)) continue;
          if (sequence === candidate) return { match: id, prefix: false };
          if (sequence.startsWith(`${candidate} `)) prefix = true;
        }
      }
      return { prefix };
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return;
      const allowed = allowedNow();
      if (allowed && allowed.size === 0) {
        reset();
        return;
      }
      const stroke = strokeFromEvent(e);
      if (!stroke) return;
      const typing = isTypingTarget(e.target);
      let found = lookup(pending ? `${pending} ${stroke}` : stroke, typing, allowed);
      if (!found.match && !found.prefix && pending) {
        reset();
        found = lookup(stroke, typing, allowed);
      }
      if (found.match) {
        e.preventDefault();
        reset();
        const list = handlers.current.get(found.match);
        list?.[list.length - 1]?.();
      } else if (found.prefix) {
        e.preventDefault();
        pending = pending ? `${pending} ${stroke}` : stroke;
        if (timer) clearTimeout(timer);
        timer = setTimeout(reset, SEQUENCE_TIMEOUT_MS);
      } else {
        reset();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      reset();
    };
  }, [bindings, settings.singleKeyShortcuts]);

  const register = useCallback((id: string, handler: () => void) => {
    handlers.current.set(id, [...(handlers.current.get(id) ?? []), handler]);
    return () => {
      handlers.current.set(
        id,
        (handlers.current.get(id) ?? []).filter((h) => h !== handler),
      );
    };
  }, []);

  const value = useMemo<ShortcutContextValue>(() => ({ bindings, register }), [bindings, register]);
  return <ShortcutContext.Provider value={value}>{children}</ShortcutContext.Provider>;
}

function useShortcutContext(): ShortcutContextValue {
  const value = useContext(ShortcutContext);
  if (!value) throw new Error('shortcut hook outside <ShortcutProvider>');
  return value;
}

/** Runs `handler` when the keys bound to action `id` are pressed. The latest mounted handler wins. */
export function useShortcut(id: string, handler: () => void, enabled = true): void {
  const { register } = useShortcutContext();
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (!enabled) return;
    return register(id, () => latest.current());
  }, [id, enabled, register]);
}

/** The effective bindings (defaults with the user's changes). */
export function useBindings(): Bindings {
  return useShortcutContext().bindings;
}
