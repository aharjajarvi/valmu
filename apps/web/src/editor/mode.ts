// The view of the editor, formatted or raw Markdown (spec § 9 "the last used mode is remembered per
// user"). Coded default of T-015: remembered in this browser's local storage, because the column
// `UserSetting.editor_mode` (spec § 5) needs an instance migration that this task does not make.
import { useCallback, useEffect, useState } from 'react';

export type EditorMode = 'formatted' | 'raw';

export const EDITOR_MODE_STORAGE_KEY = 'valmu.editorMode.v1';
const CHANGE_EVENT = 'valmu:editor-mode';

function readMode(): EditorMode {
  try {
    return window.localStorage.getItem(EDITOR_MODE_STORAGE_KEY) === 'raw' ? 'raw' : 'formatted';
  } catch {
    return 'formatted';
  }
}

/** The last used view; every editor of the page follows a change. */
export function useEditorMode(): [EditorMode, (mode: EditorMode) => void] {
  const [mode, setLocal] = useState<EditorMode>(readMode);
  useEffect(() => {
    const onChange = () => setLocal(readMode());
    window.addEventListener(CHANGE_EVENT, onChange);
    return () => window.removeEventListener(CHANGE_EVENT, onChange);
  }, []);
  const setMode = useCallback((next: EditorMode) => {
    try {
      window.localStorage.setItem(EDITOR_MODE_STORAGE_KEY, next);
    } catch {
      // Storage refused: the mode still changes for this page.
    }
    setLocal(next);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }, []);
  return [mode, setMode];
}
