// The breadcrumb (spec § 6 "Breadcrumb"; T-044, `D-074`): above the content of every page, a back
// button and the path from the screen to the open item. Each page gives its path with <PagePath>;
// the same record names the project or area the sidebar keeps marked and the navigation entry of the
// page, and gives the title of the browser tab ("<page> – Valmu").
//
// Back returns to the earlier page of the app: the browser's own history while it has an entry of
// this app that was made after the page was loaded. With none (the first page after a load or a
// reload) it opens the part before the last.
import { useLinkProps, useRouter, useRouterState } from '@tanstack/react-router';
import type { ContainerItem, Folder } from '@valmu/schema';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { type ComponentPropsWithRef, createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { useTree } from '../containers/data.ts';
import { itemPath } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';

/** One part of the path. Every part but the last has an address. */
export interface Crumb {
  label: string;
  /** The address the part opens; the Projects screen at a folder adds `search`. */
  to?: string;
  search?: Readonly<Record<string, string>>;
}

/** What a page tells the shell about itself. */
export interface PageInfo {
  parts: readonly Crumb[];
  /** The name of the page in the browser tab; the last part when not given. */
  title?: string;
  /** The project or area the sidebar marks (the item itself, or the item of an open note or meeting). */
  container?: string | null;
  /** The id of the navigation entry the sidebar marks (`ScreenDef.id`). */
  nav?: string;
}

const PageContext = createContext<{ page: PageInfo | null; setPage(page: PageInfo | null): void } | null>(null);

export function PageInfoProvider({ children }: { children: ReactNode }) {
  const [page, setPage] = useState<PageInfo | null>(null);
  const value = useMemo(() => ({ page, setPage }), [page]);
  return <PageContext.Provider value={value}>{children}</PageContext.Provider>;
}

/** The page that is open now, or null while it has not given its path (loading, not found). */
export function usePageInfo(): PageInfo | null {
  return useContext(PageContext)?.page ?? null;
}

/** Gives the open page's path to the shell; renders nothing. One per page. */
export function PagePath(props: PageInfo) {
  const setPage = useContext(PageContext)?.setPage;
  const key = JSON.stringify(props);
  useEffect(() => {
    if (!setPage) return;
    setPage(JSON.parse(key) as PageInfo);
    return () => setPage(null);
  }, [key, setPage]);
  return null;
}

/** The tabs of a project or area page (`ItemPage.tsx`). */
export type ItemTab = 'overview' | 'tasks' | 'notes' | 'log' | 'files';

/** The address of a tab of a project or area (T-044): Overview has none of its own. */
export function itemTabPath(item: Pick<ContainerItem, 'id' | 'kind'>, tab: ItemTab): string {
  return tab === 'overview' ? itemPath(item) : `${itemPath(item)}/${tab}`;
}

/** The address of the Projects screen at a folder (spec § 6: a folder has no page of its own). */
export function folderCrumb(folder: Pick<Folder, 'id' | 'name'>): Crumb {
  return { label: folder.name, to: '/projects', search: { folder: folder.id } };
}

/** A folder and its ancestors, from the top. */
export function folderChain(folders: readonly Folder[], folderId: string | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: Folder[] = [];
  const seen = new Set<string>();
  for (let id = folderId; id !== null && !seen.has(id); ) {
    seen.add(id);
    const f = byId.get(id);
    if (!f) break;
    chain.unshift(f);
    id = f.parentFolderId;
  }
  return chain;
}

/** Projects › folders: the start of the path of a project, an area or a standalone note or meeting. */
export function useFolderCrumbs(): (folderId: string | null) => Crumb[] {
  const { t } = useI18n();
  const { tree } = useTree();
  const folders = tree?.folders ?? [];
  return (folderId) => [{ label: t('nav.projects'), to: '/projects' }, ...folderChain(folders, folderId).map(folderCrumb)];
}

/**
 * The path of a project or area up to its name (Projects › folders › name), and of the Inbox. Null
 * while the item is not in the tree (still loading, or in the trash).
 */
export function useContainerCrumbs(): (containerId: string | null) => { item: ContainerItem; crumbs: Crumb[] } | null {
  const { t } = useI18n();
  const { tree } = useTree();
  const folderCrumbs = useFolderCrumbs();
  return (containerId) => {
    if (!tree || containerId === null) return null;
    if (tree.inbox.id === containerId) return { item: tree.inbox, crumbs: [{ label: t('nav.inbox'), to: '/inbox' }] };
    const item = tree.items.find((i) => i.id === containerId);
    if (!item) return null;
    return { item, crumbs: [...folderCrumbs(item.folderId), { label: item.name ?? '', to: itemPath(item) }] };
  };
}

/** The `__TSR_index` of the browser history entry that this page load started on. */
let loadIndex: number | null = null;

function historyIndex(state: unknown): number {
  const index = (state as { __TSR_index?: unknown } | null)?.__TSR_index;
  return typeof index === 'number' ? index : 0;
}

/** Whether the browser history holds an earlier page of this app, made after the page was loaded. */
function useCanGoBackInApp(): boolean {
  const index = useRouterState({ select: (s) => historyIndex(s.location.state) });
  if (loadIndex === null) loadIndex = index;
  return index > loadIndex;
}

const partClass = 'rounded-[3px] text-muted underline-offset-2 hover:text-fg hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/**
 * A part before the last: a link that is never the current page (T-048). TanStack `Link` adds
 * `aria-current="page"` to every link whose address the page's address starts with, and no prop
 * overrides it, so the link's props are taken from `useLinkProps` and that attribute is left out
 * (with `data-status`, its "active" mark, and `type` and `disabled`, which `Link` leaves out too).
 */
function CrumbLink({ part }: { part: Crumb & { to: string } }) {
  const linkProps: Record<string, unknown> = { ...useLinkProps({ to: part.to, search: part.search ?? {} }) };
  for (const name of ['aria-current', 'data-status', 'type', 'disabled']) delete linkProps[name];
  const props = linkProps as ComponentPropsWithRef<'a'>;
  return (
    <a {...props} data-testid="breadcrumb-part" className={cn('truncate', partClass)}>
      {part.label}
    </a>
  );
}

/** The back button and the path; it also sets the title of the browser tab. */
export function Breadcrumb() {
  const { t } = useI18n();
  const page = usePageInfo();
  const router = useRouter();
  const inApp = useCanGoBackInApp();
  const parts = page?.parts ?? [];
  const last = parts[parts.length - 1];
  const before = parts.length > 1 ? parts[parts.length - 2] : undefined;
  const title = page?.title ?? last?.label;

  useEffect(() => {
    document.title = title ? t('breadcrumb.title', { page: title, app: t('app.name') }) : t('app.name');
  }, [title, t]);

  if (!page || parts.length === 0) return null;
  const back = () => {
    if (inApp) router.history.back();
    else if (before?.to) void router.navigate({ to: before.to, search: before.search ?? {} });
  };
  return (
    <nav aria-label={t('breadcrumb.label')} data-testid="breadcrumb" className="flex min-w-0 items-center gap-2 px-[18px] pt-3 text-[13px]">
      <button
        type="button"
        data-testid="breadcrumb-back"
        aria-label={t('breadcrumb.back')}
        title={t('breadcrumb.back')}
        disabled={!inApp && !before?.to}
        onClick={back}
        className="inline-flex h-7 w-7 flex-none items-center justify-center rounded-md border border-line bg-surface text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default disabled:text-muted disabled:hover:bg-surface"
      >
        <ArrowLeft aria-hidden="true" size={16} />
      </button>
      <ol className="flex min-w-0 flex-wrap items-center gap-1">
        {parts.map((part, i) => {
          const isLast = i === parts.length - 1;
          return (
            <li key={`${part.to ?? ''}${part.search?.['folder'] ?? ''}${part.label}`}className="flex min-w-0 items-center gap-1">
              {i > 0 ? <ChevronRight aria-hidden="true" size={14} className="flex-none text-muted" /> : null}
              {isLast || !part.to ? (
                <span data-testid="breadcrumb-part" aria-current={isLast ? 'page' : undefined} className={cn('truncate', isLast ? 'font-semibold text-fg' : 'text-muted')}>
                  {part.label}
                </span>
              ) : (
                <CrumbLink part={{ ...part, to: part.to }} />
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
