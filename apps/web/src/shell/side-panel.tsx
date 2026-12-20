// The side-panel slot (spec § 6: the task editor opens here without leaving the list).
// A feature opens content with `useSidePanel().open(<Editor />)`; `Esc` closes it. T-045 (`D-074`): the
// panel is 440 px wide, and the shell keeps the content column beside it at most 1 200 px wide.
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { useShortcut } from '../shortcuts/engine.tsx';

interface SidePanelValue {
  content: ReactNode | null;
  open(content: ReactNode): void;
  close(): void;
}

const SidePanelContext = createContext<SidePanelValue | null>(null);

export function SidePanelProvider({ children }: { children: ReactNode }) {
  const [content, setContent] = useState<ReactNode | null>(null);
  const open = useCallback((next: ReactNode) => setContent(next), []);
  const close = useCallback(() => setContent(null), []);
  const value = useMemo(() => ({ content, open, close }), [content, open, close]);
  return <SidePanelContext.Provider value={value}>{children}</SidePanelContext.Provider>;
}

export function useSidePanel(): SidePanelValue {
  const value = useContext(SidePanelContext);
  if (!value) throw new Error('useSidePanel() outside <SidePanelProvider>');
  return value;
}

/** The slot. It is in the page at all times and hidden while it has no content. */
export function SidePanel() {
  const { t } = useI18n();
  const { content, close } = useSidePanel();
  useShortcut('global.close', close, content !== null);
  return (
    <aside
      aria-label={t('shell.sidePanel')}
      data-testid="side-panel"
      hidden={content === null}
      className="sticky top-0 h-screen w-[440px] flex-none overflow-y-auto border-l border-line bg-surface"
    >
      {content}
    </aside>
  );
}
