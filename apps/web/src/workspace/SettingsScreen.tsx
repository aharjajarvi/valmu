// Settings (spec § 6 "Settings"; task T-047, `D-076`): the list of sections on the left, in three
// groups by what a setting applies to (the active workspace, with its name and colour; Personal; This
// installation), and one section open on the right. Each section has its own address
// (`/settings/<id>`, `sections.ts`); `/settings` opens General. A section of a feature that is off in
// the active workspace is not listed. Backups is marked in the list while one of its tiles warns.
// This file also holds the section Workspaces (spec § 3.1, T-033): every workspace of the user,
// archived and missing ones included, in sort order; move up and down, archive, open one, create one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { msg } from '@valmu/i18n';
import type { WorkspaceSummary } from '@valmu/schema';
import { AlertTriangle, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { BackupSettings, StatusSettings, useBackupWarning } from '../backup/BackupSettings.tsx';
import { FileRoots } from '../attachments/FileRoots.tsx';
import { Button } from '../components/ui/button.tsx';
import { CustomFieldsSettings } from '../custom-fields/CustomFieldsSettings.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { AttentionSettingsSection } from '../overview/AttentionSettings.tsx';
import { AppearanceSettings } from '../settings/AppearanceSettings.tsx';
import { FormDialog, ListRow, ListRows, SettingsPage } from '../settings/parts.tsx';
import {
  DEFAULT_SETTINGS_SECTION,
  listedSections,
  SETTINGS_GROUPS,
  type SettingsGroup,
  sectionListed,
  settingsPath,
  settingsSection,
  workspaceSettingsPath,
} from '../settings/sections.ts';
import { PagePath } from '../shell/breadcrumb.tsx';
import { ShortcutSettings } from '../shortcuts/ShortcutSettings.tsx';
import { SitesSettings } from '../sites/SitesSettings.tsx';
import { TagsSettings } from '../tags/TagsSettings.tsx';
import { useActiveWorkspace } from './active.ts';
import { fetchWorkspaces, QUERY_KEYS, reorderWorkspaces, updateWorkspace } from './api.ts';
import { useErrorText } from './errors.ts';
import { NewWorkspaceForm } from './NewWorkspaceForm.tsx';
import { WorkspaceDot } from './Switcher.tsx';
import { FeaturesSection, GeneralSection, WorkspacePage } from './WorkspaceEditor.tsx';

/** The IDs of the workspaces with a database, with `id` moved one place up (-1) or down (+1). */
export function moved(list: readonly WorkspaceSummary[], id: string, by: -1 | 1): string[] {
  const ids = list.filter((w) => w.state !== 'missing').map((w) => w.id);
  const i = ids.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= ids.length) return ids;
  [ids[i], ids[j]] = [ids[j] as string, ids[i] as string];
  return ids;
}

function WorkspacesSection() {
  const { t } = useI18n();
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const active = useActiveWorkspace();
  const list = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const reorder = useMutation({
    mutationFn: (ids: string[]) => reorderWorkspaces(ids),
    onSuccess: (workspaces) => queryClient.setQueryData(QUERY_KEYS.workspaces, workspaces),
  });
  const archive = useMutation({
    mutationFn: (w: WorkspaceSummary) => updateWorkspace(w.id, { expectedVersion: w.settings?.version ?? 0, archived: !w.settings?.archivedAt }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces }),
  });

  const workspaces = list.data ?? [];
  const movable = workspaces.filter((w) => w.state !== 'missing');
  const busy = reorder.isPending || archive.isPending;
  const error = reorder.error ?? archive.error;

  return (
    <SettingsPage id="workspaces" testId="settings-workspaces" intro={t('settings.workspaces.intro')}>
      <div>
        <Button
          size="sm"
          variant="primary"
          data-testid="workspace-new-open"
          onClick={() => {
            setCreated(null);
            setCreating(true);
          }}
        >
          <Plus aria-hidden="true" size={14} />
          {t('settings.workspaces.new.title')}
        </Button>
      </div>
      {created !== null ? (
        <p role="status" data-testid="workspace-created" className="text-[13px] text-ok">
          {t('settings.workspaces.new.created', { name: created })}
        </p>
      ) : null}
      <ListRows testId="workspace-list">
        {workspaces.map((w) => {
          const s = w.settings;
          const name = s?.name ?? t('workspace.missingName');
          const index = movable.indexOf(w);
          const isActive = w.id === active.id;
          return (
            <ListRow
              key={w.id}
              testId="workspace-row"
              data={{ 'workspace-id': w.id }}
              name={
                <>
                  <WorkspaceDot colour={s?.accentColour} />
                  <span data-testid="workspace-row-name" className={isActive ? 'min-w-0 truncate font-semibold' : 'min-w-0 truncate'}>
                    {name}
                  </span>
                </>
              }
              marks={
                <>
                  {isActive ? <span className="text-xs text-muted">{t('settings.workspaces.active')}</span> : null}
                  {s?.archivedAt ? <span className="text-xs text-muted">{t('settings.workspaces.archived')}</span> : null}
                  {w.state === 'read-only' ? <span className="text-xs text-warn">{t('workspace.state.read-only')}</span> : null}
                  {w.state === 'missing' ? <span className="text-xs text-danger">{t('workspace.missingFolder', { dir: w.dir })}</span> : null}
                </>
              }
              editLabel={t('settings.workspaces.edit', { name })}
              editTestId="workspace-edit"
              onEdit={w.state === 'missing' ? undefined : () => void navigate({ to: workspaceSettingsPath(w.id) })}
              moreLabel={t('settings.workspaces.more', { name })}
              moreTestId="workspace-more"
              entries={
                w.state === 'missing'
                  ? []
                  : [
                      { id: 'up', label: t('settings.moveUp'), testId: 'workspace-up', disabled: busy || index === 0, onSelect: () => reorder.mutate(moved(workspaces, w.id, -1)) },
                      {
                        id: 'down',
                        label: t('settings.moveDown'),
                        testId: 'workspace-down',
                        disabled: busy || index === movable.length - 1,
                        onSelect: () => reorder.mutate(moved(workspaces, w.id, 1)),
                      },
                      {
                        id: 'archive',
                        label: s?.archivedAt ? t('settings.workspaces.unarchive') : t('settings.workspaces.archive'),
                        testId: 'workspace-archive',
                        disabled: busy || w.state === 'read-only' || w.role !== 'owner',
                        onSelect: () => archive.mutate(w),
                      },
                    ]
              }
            />
          );
        })}
      </ListRows>
      {error ? (
        <p role="alert" className="text-[13px] text-danger">
          {errorText(error)}
        </p>
      ) : null}
      <FormDialog open={creating} onClose={() => setCreating(false)} title={t('settings.workspaces.new.title')} testId="workspace-new-dialog">
        <NewWorkspaceForm
          workspaces={workspaces}
          onCancel={() => setCreating(false)}
          onCreated={(name) => {
            setCreating(false);
            setCreated(name);
          }}
        />
      </FormDialog>
    </SettingsPage>
  );
}

/** The content of one section. */
function SectionContent({ id }: { id: string }) {
  switch (id) {
    case 'general':
      return <GeneralSection />;
    case 'features':
      return <FeaturesSection />;
    case 'sites':
      return <SitesSettings />;
    case 'tags':
      return <TagsSettings />;
    case 'custom-fields':
      return <CustomFieldsSettings />;
    case 'attention':
      return <AttentionSettingsSection />;
    case 'appearance':
      return <AppearanceSettings />;
    case 'shortcuts':
      return <ShortcutSettings />;
    case 'workspaces':
      return <WorkspacesSection />;
    case 'folders':
      return <FileRoots />;
    case 'backups':
      return <BackupSettings />;
    case 'status':
      return <StatusSettings />;
    default:
      return null;
  }
}

const GROUP_LABELS = {
  personal: msg('settings.group.personal'),
  installation: msg('settings.group.installation'),
} as const;

function GroupHeading({ group }: { group: SettingsGroup }) {
  const { t } = useI18n();
  const active = useActiveWorkspace();
  return (
    <h2 data-testid={`settings-group-${group}`} className="flex min-w-0 items-center gap-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-muted">
      {group === 'workspace' ? (
        <>
          <WorkspaceDot colour={active.settings.accentColour} />
          <span data-testid="settings-group-workspace-name" className="truncate normal-case tracking-normal">
            {active.settings.name}
          </span>
        </>
      ) : (
        t(GROUP_LABELS[group])
      )}
    </h2>
  );
}

/** The list of sections, in their groups. */
function SectionList({ open }: { open: string }) {
  const { t } = useI18n();
  const workspace = useActiveWorkspace();
  const backupWarning = useBackupWarning();
  const sections = listedSections(workspace.settings.features);
  return (
    <nav aria-label={t('settings.sections')} data-testid="settings-nav" className="flex w-full flex-none flex-col gap-3 md:sticky md:top-[72px] md:w-56">
      {SETTINGS_GROUPS.map((group) => (
        <div key={group} className="flex flex-col gap-0.5">
          <GroupHeading group={group} />
          <ul className="m-0 flex list-none flex-col p-0">
            {sections
              .filter((s) => s.group === group)
              .map((s) => (
                <li key={s.id}>
                  <Link
                    to={settingsPath(s.id)}
                    data-testid={`settings-nav-${s.id}`}
                    aria-current={s.id === open ? 'page' : undefined}
                    className={cn(
                      'flex min-h-8 items-center gap-2 rounded-[5px] px-2 text-[13px] text-fg hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent',
                      s.id === open && 'bg-surface-2 font-semibold text-accent',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">{t(s.label)}</span>
                    {s.id === 'backups' && backupWarning ? (
                      <span data-testid="settings-nav-mark" title={t('settings.backups.needsAttention')} className="inline-flex flex-none text-warn">
                        <AlertTriangle aria-hidden="true" size={14} />
                        <span className="sr-only">{t('settings.backups.needsAttention')}</span>
                      </span>
                    ) : null}
                  </Link>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function SettingsScreen() {
  const { t } = useI18n();
  const params = useParams({ strict: false }) as { section?: string; workspaceId?: string };
  const workspace = useActiveWorkspace();
  const workspaceId = params.workspaceId;
  const open = workspaceId !== undefined ? 'workspaces' : (params.section ?? DEFAULT_SETTINGS_SECTION);
  const def = settingsSection(open);
  const list = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces, enabled: workspaceId !== undefined });
  const edited = workspaceId !== undefined ? list.data?.find((w) => w.id === workspaceId) : undefined;

  const parts = [{ label: t('nav.settings'), to: '/settings' }, ...(def ? [{ label: t(def.label), to: settingsPath(def.id) }] : [])];
  if (edited?.settings) parts.push({ label: edited.settings.name, to: workspaceSettingsPath(edited.id) });

  let content: ReactNode;
  if (!def) {
    content = (
      <p data-testid="settings-unknown" className="text-[13px] text-muted">
        {t('settings.unknownSection')}
      </p>
    );
  } else if (workspaceId !== undefined) {
    content = <WorkspacePage workspaceId={workspaceId} />;
  } else if (!sectionListed(def, workspace.settings.features)) {
    content = (
      <SettingsPage id={def.id} testId="settings-section-off">
        <p className="text-[13px] text-muted">{t('settings.sectionOff')}</p>
        <Link to={settingsPath('features')} data-testid="settings-section-off-features" className="text-[13px] text-accent hover:underline">
          {t('settings.openFeatures')}
        </Link>
      </SettingsPage>
    );
  } else {
    content = <SectionContent id={def.id} />;
  }

  return (
    <>
      <PagePath parts={parts} nav="settings" />
      <h1 className="text-xl font-bold">{t('nav.settings')}</h1>
      <div className="flex flex-col items-start gap-6 md:flex-row">
        <SectionList open={open} />
        <div className="flex min-w-0 flex-1 flex-col">{content}</div>
      </div>
    </>
  );
}
