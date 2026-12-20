// `Ctrl+Z` / `Ctrl+Shift+Z`: undo and redo of the last action in this tab (task T-027 O5; spec
// § 6.1). Mounted once in the shell. Inside a text field the keys belong to the field's own undo
// (the shortcut rows are `notWhileTyping`), so they never fight the editor. The result is
// announced in a status line at the bottom of the window.
import { type MessageKey, msg } from '@valmu/i18n';
import { useEffect, useRef, useState } from 'react';
import { setWriteListener } from '../api.ts';
import { ApiFailure } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useShortcut } from '../shortcuts/engine.tsx';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { sendUndo } from './data.ts';
import { UndoStack } from './undo.ts';

/** The undo stack of this tab. */
export const tabUndo = new UndoStack();

/** How long the status line stays. */
const STATUS_MS = 4000;

export function UndoKeys() {
  const { t } = useI18n();
  const [status, setStatus] = useState<{ key: MessageKey; error: boolean } | null>(null);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    setWriteListener((path, res) => tabUndo.record(path, res.headers));
    return () => setWriteListener(null);
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const show = (key: MessageKey, error = false) => {
    setStatus({ key, error });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setStatus(null), STATUS_MS);
  };

  const run = async (redo: boolean) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const done = redo ? await tabUndo.redo(sendUndo) : await tabUndo.undo(sendUndo);
      if (!done) show(redo ? msg('history.redo.nothing') : msg('history.undo.nothing'));
      else show(redo ? msg('history.redo.done') : msg('history.undo.done'));
    } catch (err) {
      show(err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('history.error.undo'), true);
    } finally {
      busy.current = false;
    }
  };

  useShortcut('global.undo', () => void run(false));
  useShortcut('global.redo', () => void run(true));

  return (
    <p
      role="status"
      data-testid="undo-status"
      className={
        status
          ? cn('pointer-events-none fixed bottom-4 left-1/2 -translate-x-1/2 rounded-md border border-line bg-surface px-3 py-1.5 text-[13px]', status.error ? 'text-danger' : 'text-fg')
          : 'sr-only'
      }
    >
      {status ? t(status.key) : ''}
    </p>
  );
}
