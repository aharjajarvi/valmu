// The project table of the Overview (task T-021; spec UC30 "a project table with three views: needs
// attention, all by folder, all by urgency"; § 6.3 mockup). Every row shows its level as a mark and
// its reasons as text. The order of "needs attention" and "by urgency" is the server's ranking (spec
// § 7); "by folder" follows the sidebar tree, with the flagged items first inside each folder.
import { Link } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import { type ContainerSignalRow, type Folder, type FolderRollupRow, isFlagged } from '@valmu/schema';
import type { ReactElement, RefObject } from 'react';
import { useTree } from '../containers/data.ts';
import { itemPath, TypeMarker } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useDateLabel } from '../tasks/fields.tsx';
import { AttentionMark, useSignalText } from './AttentionMark.tsx';

export type ProjectView = 'attention' | 'folder' | 'urgency';

export const PROJECT_VIEWS: readonly { id: ProjectView; label: MessageKey }[] = [
  { id: 'attention', label: msg('overview.projects.view.attention') },
  { id: 'folder', label: msg('overview.projects.view.folder') },
  { id: 'urgency', label: msg('overview.projects.view.urgency') },
];

const LEVEL_ORDER = { red: 0, amber: 1, quiet: 2 } as const;

/** The items of one folder level: flagged first (red, then amber), otherwise in the tree's order. */
export function flaggedFirst<T extends { level: ContainerSignalRow['level'] }>(items: readonly T[]): T[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => LEVEL_ORDER[a.item.level] - LEVEL_ORDER[b.item.level] || a.i - b.i)
    .map((x) => x.item);
}

const cell = 'border-b border-line px-2 py-1.5 align-top';

function Row({ row, depth, limit }: { row: ContainerSignalRow; depth: number; limit: number }) {
  const { t } = useI18n();
  const dateLabel = useDateLabel();
  const signals = useSignalText()(row, limit);
  return (
    <tr data-testid="project-row" data-level={row.level} data-container-id={row.containerId}>
      <td className={cn(cell, 'w-6')}>
        <AttentionMark level={row.level} />
      </td>
      <td className={cell} style={{ paddingLeft: `${8 + depth * 16}px` }}>
        <span className="flex items-center gap-1.5">
          <TypeMarker kind={row.kind} />
          <Link to={itemPath({ id: row.containerId, kind: row.kind })} data-testid="project-row-name" className={cn('min-w-0 truncate text-fg hover:underline', isFlagged(row) && 'font-semibold')}>
            {row.name}
          </Link>
          {row.captureCode ? <span className="font-mono text-xs text-muted">{row.captureCode}</span> : null}
        </span>
      </td>
      <td data-testid="project-row-signal" className={cn(cell, row.level === 'red' ? 'text-danger' : row.level === 'amber' ? 'text-warn' : 'text-muted')}>
        {signals.length > 0 ? signals.join(' · ') : row.nextDue ? t('overview.projects.nextDue', { date: dateLabel(row.nextDue) }) : t('overview.projects.nothing')}
      </td>
      <td className={cn(cell, 'whitespace-nowrap font-mono text-xs')}>{row.nextDue ? dateLabel(row.nextDue) : ''}</td>
      <td className={cn(cell, 'text-right font-mono')}>{row.open}</td>
      <td className={cn(cell, 'text-right font-mono', row.overdue > 0 && 'text-danger')}>{row.overdue > 0 ? row.overdue : ''}</td>
      <td className={cn(cell, 'text-right font-mono')}>{row.waiting > 0 ? row.waiting : ''}</td>
    </tr>
  );
}

function FolderRow({ folder, rollup, items, depth }: { folder: Folder; rollup: FolderRollupRow | undefined; items: number; depth: number }) {
  const { t } = useI18n();
  return (
    <tr data-testid="project-folder-row" className="bg-surface-2">
      <th colSpan={7} scope="rowgroup" className={cn(cell, 'text-left font-semibold')} style={{ paddingLeft: `${8 + depth * 16}px` }}>
        <span className="flex flex-wrap items-baseline gap-2">
          <span>{folder.name}</span>
          <span className="text-xs font-normal text-muted">
            {t('overview.projects.folderRoll', { items, flagged: rollup?.flagged ?? 0, late: rollup?.late ?? 0 })}
          </span>
        </span>
      </th>
    </tr>
  );
}

export function ProjectTable({
  rows,
  folders,
  view,
  onView,
  limit,
  tableRef,
}: {
  rows: readonly ContainerSignalRow[];
  folders: readonly FolderRollupRow[];
  view: ProjectView;
  onView(view: ProjectView): void;
  limit: number;
  tableRef: RefObject<HTMLTableElement | null>;
}) {
  const { t } = useI18n();
  const { tree } = useTree();
  const flagged = rows.filter(isFlagged);

  const byFolder = (): ReactElement[] => {
    const treeFolders = tree?.folders ?? [];
    const order = new Map((tree?.items ?? []).map((item, i) => [item.id, i]));
    const rollups = new Map(folders.map((f) => [f.folderId, f]));
    const inFolder = (folderId: string | null) =>
      flaggedFirst(rows.filter((r) => r.folderId === folderId).sort((a, b) => (order.get(a.containerId) ?? 0) - (order.get(b.containerId) ?? 0)));
    const count = (folderId: string): number => rows.filter((r) => r.folderId === folderId).length + treeFolders.filter((f) => f.parentFolderId === folderId).reduce((n, f) => n + count(f.id), 0);
    const out: ReactElement[] = [];
    const walk = (parent: string | null, depth: number) => {
      for (const f of treeFolders.filter((x) => x.parentFolderId === parent)) {
        const n = count(f.id);
        if (n === 0) continue;
        out.push(<FolderRow key={`f-${f.id}`} folder={f} rollup={rollups.get(f.id)} items={n} depth={depth} />);
        walk(f.id, depth + 1);
      }
      for (const r of inFolder(parent)) out.push(<Row key={r.containerId} row={r} depth={depth} limit={limit} />);
    };
    walk(null, 0);
    return out;
  };

  const body =
    view === 'folder'
      ? byFolder()
      : (view === 'attention' ? flagged : rows).map((r) => <Row key={r.containerId} row={r} depth={0} limit={limit} />);

  return (
    <section aria-labelledby="overview-projects-heading" data-testid="overview-projects" className="flex min-w-0 flex-col rounded-md border border-line bg-surface">
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-2.5 py-1.5">
        <h2 id="overview-projects-heading" className="mr-2 text-xs font-semibold uppercase tracking-wide text-muted">
          {t('overview.projects.title')}
        </h2>
        <fieldset aria-label={t('overview.projects.views')} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
          {PROJECT_VIEWS.map((v) => (
            <button
              key={v.id}
              type="button"
              data-testid={`project-view-${v.id}`}
              aria-pressed={view === v.id}
              onClick={() => onView(v.id)}
              className={cn(
                'min-h-[26px] rounded-full border px-2.5 text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                view === v.id ? 'border-accent bg-accent font-semibold text-on-accent' : 'border-line bg-surface text-fg hover:bg-surface-2',
              )}
            >
              {t(v.label, { count: v.id === 'attention' ? flagged.length : rows.length })}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="overflow-x-auto">
        <table ref={tableRef} tabIndex={-1} data-testid="project-table" data-view={view} className="w-full min-w-[720px] border-collapse text-[13px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th scope="col" className={cell}>
                <span className="sr-only">{t('overview.projects.col.level')}</span>
              </th>
              <th scope="col" className={cell}>
                {t('overview.projects.col.project')}
              </th>
              <th scope="col" className={cell}>
                {t('overview.projects.col.signal')}
              </th>
              <th scope="col" className={cell}>
                {t('overview.projects.col.nextDue')}
              </th>
              <th scope="col" className={cn(cell, 'text-right')}>
                {t('overview.projects.col.open')}
              </th>
              <th scope="col" className={cn(cell, 'text-right')}>
                {t('overview.projects.col.late')}
              </th>
              <th scope="col" className={cn(cell, 'text-right')}>
                {t('overview.projects.col.waiting')}
              </th>
            </tr>
          </thead>
          <tbody>{body}</tbody>
        </table>
      </div>
      {body.length === 0 ? (
        <p data-testid="overview-projects-empty" className="px-3 py-3 text-[13px] text-muted">
          {view === 'attention' ? t('overview.projects.none') : t('overview.projects.empty')}
        </p>
      ) : null}
    </section>
  );
}
