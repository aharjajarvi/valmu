// Settings → Sites (task T-013; spec UC32 "Managing sites (Settings → Sites, per workspace): add,
// rename, reorder, archive and delete", "merge", "Locations under a site … managed in the same
// Settings page with the same add, rename, reorder, archive, merge and delete rules", § 6 Settings).
// The section is shown only while the feature `sites` is on in the active workspace.
// T-047 (`D-076`): a site or location row shows its name, its count, an edit button and a "more"
// menu with the other actions; a new site, a new location, an edit and a merge are made in a dialog.
import { type MessageKey, msg } from '@valmu/i18n';
import type { Location, Site } from '@valmu/schema';
import { Plus } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { ApiFailure } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { DialogButtons, FormDialog, ListRow, ListRows, SettingsPage } from '../settings/parts.tsx';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { useSites, useSiteWrites } from './data.ts';
import { isDigitsOnlyCode } from './logic.ts';

const inputClass =
  'min-h-[30px] min-w-0 rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const labelClass = 'text-xs font-semibold text-muted';

function errorKey(err: unknown): MessageKey {
  // The site's own text: the shared one names projects and areas.
  if (err instanceof ApiFailure && err.code === 'capture-code-taken') return msg('site.error.codeTaken');
  if (err instanceof ApiFailure && err.code !== 'unknown') return ERROR_MESSAGES[err.code];
  return msg('site.error.generic');
}

/** The `afterId` that moves the row at `index` one place up (-1) or down (+1) among `ids`; undefined at the edge. */
function afterIdFor(ids: readonly string[], index: number, step: -1 | 1): string | null | undefined {
  if (step === -1) return index <= 0 ? undefined : index === 1 ? null : ids[index - 2];
  return index >= ids.length - 1 ? undefined : ids[index + 1];
}

/** Runs a write and reports whether it succeeded; `codeToCheck` is refused first when it is digits only (T-012 O10). */
type Run = (action: () => Promise<unknown>, codeToCheck?: string | null) => Promise<boolean>;

/** Name (and, for a site, the capture code): the form of a new row and of an edit. */
function NameForm({
  name,
  code,
  onSave,
  onCancel,
  testId,
  submitLabel,
}: {
  name: string;
  code?: string | null;
  onSave(name: string, code?: string | null): void;
  onCancel(): void;
  testId: string;
  submitLabel: string;
}) {
  const { t } = useI18n();
  const nameId = useId();
  const codeId = useId();
  const [value, setValue] = useState(name);
  const [codeValue, setCodeValue] = useState(code ?? '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (value.trim() === '') return;
    onSave(value, code === undefined ? undefined : codeValue.trim() === '' ? null : codeValue);
  };
  return (
    <form onSubmit={submit} data-testid={testId} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={nameId} className={labelClass}>
          {t('site.form.name')}
        </label>
        <input id={nameId} data-testid={`${testId}-name`} className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} />
      </div>
      {code !== undefined ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={codeId} className={labelClass}>
            {t('site.form.code')}
          </label>
          <input id={codeId} data-testid={`${testId}-code`} className={cn(inputClass, 'w-40 font-mono')} value={codeValue} onChange={(e) => setCodeValue(e.target.value)} />
        </div>
      ) : null}
      <DialogButtons onCancel={onCancel} submitLabel={submitLabel} submitTestId={`${testId}-save`} />
    </form>
  );
}

/** "Merge into …": the other rows to choose from, and the button that merges. */
function MergeForm({ options, onMerge, onCancel, testId }: { options: { id: string; name: string }[]; onMerge(intoId: string): void; onCancel(): void; testId: string }) {
  const { t } = useI18n();
  const id = useId();
  const [into, setInto] = useState(options[0]?.id ?? '');
  return (
    <form
      data-testid={testId}
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (into !== '') onMerge(into);
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className={labelClass}>
          {t('site.merge.into')}
        </label>
        <select id={id} data-testid={`${testId}-into`} className={inputClass} value={into} onChange={(e) => setInto(e.target.value)}>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      </div>
      <DialogButtons onCancel={onCancel} submitLabel={t('site.merge.confirm')} submitTestId={`${testId}-confirm`} disabled={into === ''} />
    </form>
  );
}

function LocationRow({ location, index, ids, others, run }: { location: Location; index: number; ids: string[]; others: Location[]; run: Run }) {
  const { t } = useI18n();
  const writes = useSiteWrites();
  const [mode, setMode] = useState<'view' | 'rename' | 'merge'>('view');
  const up = afterIdFor(ids, index, -1);
  const down = afterIdFor(ids, index, 1);
  const close = () => setMode('view');
  return (
    <ListRow
      testId="location-row"
      data={{ 'location-id': location.id }}
      className="pl-4"
      name={
        <span data-testid="location-name" className="min-w-0 truncate">
          {location.name}
        </span>
      }
      marks={
        location.archivedAt ? (
          <span data-testid="location-archived" className="text-xs text-muted">
            {t('site.archived')}
          </span>
        ) : null
      }
      editLabel={t('settings.sites.editLocation', { name: location.name })}
      editTestId="location-rename"
      onEdit={() => setMode('rename')}
      moreLabel={t('settings.sites.more', { name: location.name })}
      moreTestId="location-more"
      entries={[
        { id: 'up', label: t('settings.moveUp'), testId: 'location-up', disabled: up === undefined, onSelect: () => void run(() => writes.moveLocation(location, up ?? null)) },
        { id: 'down', label: t('settings.moveDown'), testId: 'location-down', disabled: down === undefined, onSelect: () => void run(() => writes.moveLocation(location, down ?? null)) },
        {
          id: 'archive',
          label: location.archivedAt === null ? t('site.archive') : t('site.unarchive'),
          testId: 'location-archive',
          onSelect: () => void run(() => writes.updateLocation(location, { archived: location.archivedAt === null })),
        },
        { id: 'merge', label: t('site.merge'), testId: 'location-merge', disabled: others.length === 0, onSelect: () => setMode('merge') },
        { id: 'delete', label: t('site.delete'), testId: 'location-delete', onSelect: () => void run(() => writes.deleteLocation(location)) },
      ]}
    >
      <FormDialog open={mode === 'rename'} onClose={close} title={t('settings.sites.editLocation', { name: location.name })} testId="location-rename-dialog">
        <NameForm
          testId="location-rename-form"
          name={location.name}
          submitLabel={t('site.form.save')}
          onCancel={close}
          onSave={(name) => void run(() => writes.updateLocation(location, { name })).then((ok) => ok && close())}
        />
      </FormDialog>
      <FormDialog open={mode === 'merge'} onClose={close} title={t('settings.sites.mergeTitle', { name: location.name })} testId="location-merge-dialog">
        <MergeForm
          testId="location-merge-form"
          options={others.map((o) => ({ id: o.id, name: o.name }))}
          onCancel={close}
          onMerge={(intoId) => void run(() => writes.mergeLocation(location, intoId)).then((ok) => ok && close())}
        />
      </FormDialog>
    </ListRow>
  );
}

function SiteRow({ site, index, ids, sites, locations, run }: { site: Site; index: number; ids: string[]; sites: Site[]; locations: Location[]; run: Run }) {
  const { t } = useI18n();
  const writes = useSiteWrites();
  const [mode, setMode] = useState<'view' | 'edit' | 'merge' | 'location'>('view');
  const [blocked, setBlocked] = useState(false);
  const up = afterIdFor(ids, index, -1);
  const down = afterIdFor(ids, index, 1);
  const inUse = site.usage.tasks + site.usage.projects > 0;
  const own = locations.filter((l) => l.siteId === site.id);
  const others = sites.filter((s) => s.id !== site.id);
  const close = () => setMode('view');

  const remove = () => {
    // UC32: a site in use cannot be deleted; the row says why and offers archive and merge (the server refuses too).
    setBlocked(inUse);
    if (!inUse) void run(() => writes.deleteSite(site));
  };

  return (
    <ListRow
      testId="site-row"
      data={{ 'site-id': site.id }}
      name={
        <>
          <span data-testid="site-name" className="min-w-0 truncate font-semibold">
            {site.name}
          </span>
          {site.captureCode ? (
            <span data-testid="site-code" className="font-mono text-xs text-muted">
              {`+${site.captureCode}`}
            </span>
          ) : null}
        </>
      }
      marks={
        site.archivedAt ? (
          <span data-testid="site-archived" className="text-xs text-muted">
            {t('site.archived')}
          </span>
        ) : null
      }
      count={<span data-testid="site-usage">{t('site.usage', { open: site.usage.openTasks, tasks: site.usage.tasks, projects: site.usage.projects })}</span>}
      editLabel={t('settings.sites.edit', { name: site.name })}
      editTestId="site-edit"
      onEdit={() => setMode('edit')}
      moreLabel={t('settings.sites.more', { name: site.name })}
      moreTestId="site-more"
      entries={[
        { id: 'up', label: t('settings.moveUp'), testId: 'site-up', disabled: up === undefined, onSelect: () => void run(() => writes.moveSite(site, up ?? null)) },
        { id: 'down', label: t('settings.moveDown'), testId: 'site-down', disabled: down === undefined, onSelect: () => void run(() => writes.moveSite(site, down ?? null)) },
        { id: 'location', label: t('site.locations.add'), testId: 'location-new', onSelect: () => setMode('location') },
        {
          id: 'archive',
          label: site.archivedAt === null ? t('site.archive') : t('site.unarchive'),
          testId: 'site-archive',
          onSelect: () => void run(() => writes.updateSite(site, { archived: site.archivedAt === null })),
        },
        { id: 'merge', label: t('site.merge'), testId: 'site-merge', disabled: others.length === 0, onSelect: () => setMode('merge') },
        { id: 'delete', label: t('site.delete'), testId: 'site-delete', onSelect: remove },
      ]}
    >
      {blocked ? (
        <p role="alert" data-testid="site-in-use" className="text-xs text-danger">
          {t('site.inUse', { tasks: site.usage.tasks, projects: site.usage.projects })}
        </p>
      ) : null}
      {own.length > 0 ? (
        <ul data-testid="location-list" aria-label={t('site.locations.label', { name: site.name })} className="m-0 flex list-none flex-col p-0">
          {own.map((l, i) => (
            <LocationRow key={l.id} location={l} index={i} ids={own.map((x) => x.id)} others={own.filter((x) => x.id !== l.id)} run={run} />
          ))}
        </ul>
      ) : null}
      <FormDialog open={mode === 'edit'} onClose={close} title={t('settings.sites.edit', { name: site.name })} testId="site-edit-dialog">
        <NameForm
          testId="site-edit-form"
          name={site.name}
          code={site.captureCode}
          submitLabel={t('site.form.save')}
          onCancel={close}
          onSave={(name, code) => void run(() => writes.updateSite(site, { name, captureCode: code ?? null }), code ?? null).then((ok) => ok && close())}
        />
      </FormDialog>
      <FormDialog open={mode === 'merge'} onClose={close} title={t('settings.sites.mergeTitle', { name: site.name })} testId="site-merge-dialog">
        <MergeForm
          testId="site-merge-form"
          options={others.map((o) => ({ id: o.id, name: o.name }))}
          onCancel={close}
          onMerge={(intoId) => void run(() => writes.mergeSite(site, intoId)).then((ok) => ok && close())}
        />
      </FormDialog>
      <FormDialog open={mode === 'location'} onClose={close} title={t('settings.sites.newLocation', { name: site.name })} testId="location-new-dialog">
        <NameForm
          testId="location-new-form"
          name=""
          submitLabel={t('site.locations.add')}
          onCancel={close}
          onSave={(name) => void run(() => writes.createLocation({ siteId: site.id, name })).then((ok) => ok && close())}
        />
      </FormDialog>
    </ListRow>
  );
}

export function SitesSettings() {
  const { t } = useI18n();
  const { sites, locations, enabled, isError } = useSites();
  const writes = useSiteWrites();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  /** Runs a write; a refusal becomes the section's message. `code` is checked first (T-012 O10). */
  const run: Run = async (action, codeToCheck = null) => {
    setError(null);
    if (codeToCheck !== null && isDigitsOnlyCode(codeToCheck)) {
      setError(msg('site.code.needsLetter'));
      return false;
    }
    try {
      await action();
      return true;
    } catch (err) {
      setError(errorKey(err));
      return false;
    }
  };

  if (!enabled) return null;
  const list = sites ?? [];
  const ids = list.map((s) => s.id);

  return (
    <SettingsPage id="sites" testId="settings-sites" intro={t('site.settings.intro')}>
      <div>
        <Button size="sm" variant="primary" data-testid="site-new-open" onClick={() => setCreating(true)}>
          <Plus aria-hidden="true" size={14} />
          {t('site.add')}
        </Button>
      </div>
      {isError ? <p className="text-sm text-danger">{t('site.error.load')}</p> : null}
      {error ? (
        <p role="alert" data-testid="sites-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      {sites && list.length === 0 ? (
        <p data-testid="sites-empty" className="text-sm text-muted">
          {t('site.settings.empty')}
        </p>
      ) : null}
      <ListRows testId="site-list">
        {list.map((s, i) => (
          <SiteRow key={s.id} site={s} index={i} ids={ids} sites={list} locations={locations ?? []} run={run} />
        ))}
      </ListRows>
      <FormDialog open={creating} onClose={() => setCreating(false)} title={t('site.add')} testId="site-new-dialog">
        <NameForm
          testId="site-new"
          name=""
          code=""
          submitLabel={t('site.add')}
          onCancel={() => setCreating(false)}
          onSave={(name, code) => {
            const captureCode = code ?? null;
            void run(() => writes.createSite({ name, captureCode }), captureCode).then((ok) => ok && setCreating(false));
          }}
        />
      </FormDialog>
    </SettingsPage>
  );
}
