// The tag list of the sidebar (task T-019; spec § 6 "Sidebar … tag list, closed until the user opens
// it"): each tag opens the Tasks screen with the tasks that have it. T-043: the list is closed until
// the user opens it; the choice is kept in this browser (local storage) across reloads.
import { Link } from '@tanstack/react-router';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { accentStyle } from '../theme/accent.ts';
import { useTheme } from '../theme/theme.tsx';
import { useTags } from './data.ts';

/** The local-storage key of the open tag list; the value `open` keeps it open. */
export const TAGS_OPEN_STORAGE_KEY = 'valmu.sidebar.tagsOpen';

function storedOpen(): boolean {
  try {
    return window.localStorage.getItem(TAGS_OPEN_STORAGE_KEY) === 'open';
  } catch {
    return false;
  }
}

function storeOpen(open: boolean): void {
  try {
    if (open) window.localStorage.setItem(TAGS_OPEN_STORAGE_KEY, 'open');
    else window.localStorage.removeItem(TAGS_OPEN_STORAGE_KEY);
  } catch {
    // No storage (a private window that refuses it): the list still opens, only not after a reload.
  }
}

export function SidebarTags() {
  const { t } = useI18n();
  const theme = useTheme();
  const { tags } = useTags();
  const [open, setOpen] = useState(storedOpen);
  if (!tags || tags.length === 0) return null;
  const toggle = () => {
    storeOpen(!open);
    setOpen(!open);
  };
  return (
    <nav aria-label={t('tag.sidebar.label')} data-testid="sidebar-tags" className="flex flex-col gap-1">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">
        <button
          type="button"
          data-testid="sidebar-tags-toggle"
          aria-expanded={open}
          aria-controls="sidebar-tag-list"
          onClick={toggle}
          className="flex min-h-[30px] w-full items-center gap-1 rounded-[5px] px-2.5 text-left uppercase hover:bg-surface-2 hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {open ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
          <span className="flex-1">{t('tag.sidebar.label')}</span>
          <span className="font-mono">{tags.length}</span>
        </button>
      </h2>
      {open ? (
        <ul id="sidebar-tag-list" className="flex flex-wrap gap-1 px-2">
          {tags.map((tag) => (
            <li key={tag.id}>
              <Link
                to={`/tasks/tags/${tag.id}`}
                data-testid="sidebar-tag"
                data-tag-id={tag.id}
                style={accentStyle(tag.colour, theme)}
                className="inline-flex min-h-6 items-center rounded-full border border-accent bg-surface px-2 text-xs text-accent hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {tag.name}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </nav>
  );
}
