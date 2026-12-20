// The Projects screen (task T-010; spec § 6, UC30): every project and area of the workspace with its
// type, folder, status and review date; and the folders, projects and areas in tree order with
// the controls that reorder and move them and rename and delete a folder (T-034; a folder must be
// empty to be deleted). The Overview's project table with attention signals is T-021.
// T-044: `/projects?folder=<id>` is the screen at a folder (a breadcrumb part of a folder): the list
// holds the items of that folder and its subfolders, and the path is Projects › folders.
// T-045: the empty state's button opens the create dialog of a project at the top level.
import { Link, useSearch } from '@tanstack/react-router';
import { isCalendarDate } from '@valmu/schema';
import { useI18n } from '../i18n/context.tsx';
import { EmptyState } from '../components/EmptyState.tsx';
import { Button } from '../components/ui/button.tsx';
import { useCreateDialog } from '../create/context.ts';
import { folderNames, useTree } from './data.ts';
import { itemPath, KIND_LABELS, STATUS_LABELS, TypeMarker } from './labels.tsx';
import { OrganiseList } from './OrganiseList.tsx';
import { folderChain, PagePath, useFolderCrumbs } from '../shell/breadcrumb.tsx';

const cellClass = 'border-b border-line px-2.5 py-1.5 text-left align-middle';

export function ProjectsScreen() {
  const { t, formatCalendarDate } = useI18n();
  const { tree } = useTree();
  const { openCreate } = useCreateDialog();
  const allItems = tree?.items ?? [];
  const folders = tree?.folders ?? [];
  const search = useSearch({ strict: false }) as { folder?: unknown };
  const folderId = search.folder === undefined ? null : String(search.folder);
  const folder = folders.find((f) => f.id === folderId) ?? null;
  const folderCrumbs = useFolderCrumbs();
  const items = folder ? allItems.filter((i) => folderChain(folders, i.folderId).some((f) => f.id === folder.id)) : allItems;
  const date = (d: string | null) => (d && isCalendarDate(d) ? formatCalendarDate(d) : '');

  return (
    <>
      <PagePath parts={folder ? folderCrumbs(folder.id) : [{ label: t('nav.projects') }]} nav="projects" />
      <h1 className="text-xl font-bold">{t('nav.projects')}</h1>
      <section aria-labelledby="projects-list-heading" data-testid="projects-list" data-folder={folder?.id ?? ''} className="rounded-lg border border-line bg-surface">
        <h2 id="projects-list-heading" className="px-3.5 pt-3 text-sm font-semibold">
          {t('project.list.heading')}
        </h2>
        {tree && allItems.length === 0 ? (
          <EmptyState
            testId="projects-empty"
            level={3}
            className="m-3.5"
            heading={t('empty.projects.heading')}
            text={t('empty.projects.text')}
            action={
              <Button size="sm" data-testid="empty-project-new" onClick={(e) => openCreate({ kind: 'project', folderId: null, opener: e.currentTarget })}>
                {t('empty.projects.create')}
              </Button>
            }
          />
        ) : items.length === 0 ? null : (
          <table data-testid="projects-table" className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="text-xs text-muted">
                <th className={cellClass}>{t('tree.form.name')}</th>
                <th className={cellClass}>{t('tree.form.type')}</th>
                <th className={cellClass}>{t('project.list.folder')}</th>
                <th className={cellClass}>{t('project.status.label')}</th>
                <th className={cellClass}>{t('project.reviewDate')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const kind = item.kind === 'area' ? 'area' : 'project';
                return (
                  <tr key={item.id} data-testid="projects-row">
                    <td className={cellClass}>
                      <Link to={itemPath(item)} className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                        <TypeMarker kind={kind} />
                        {item.name}
                      </Link>
                    </td>
                    <td className={cellClass}>{t(KIND_LABELS[kind])}</td>
                    <td className={cellClass}>{folderNames(folders, item.folderId).join(' / ') || t('tree.topLevel')}</td>
                    <td className={cellClass}>{kind === 'project' && item.status ? t(STATUS_LABELS[item.status]) : ''}</td>
                    <td className={cellClass}>{date(item.reviewDate)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
      <section aria-labelledby="folders-list-heading" className="rounded-lg border border-line bg-surface px-3.5 py-3">
        <h2 id="folders-list-heading" className="text-sm font-semibold">
          {t('folder.organise.heading')}
        </h2>
        <OrganiseList folders={folders} items={allItems} />
      </section>
    </>
  );
}
