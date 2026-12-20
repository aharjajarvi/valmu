// The settings of one workspace (spec § 3.1, § 6 "Settings"; T-033, T-047, `D-076`), in two parts:
// - General: name, accent colour, capture prefix, time zone, currency and VAT, a group of text fields
//   with one Save. A change is saved with `expectedVersion`; when the workspace was changed elsewhere
//   meanwhile, the server refuses (`version-conflict`) and the form shows the current values (T-033 C3).
// - Features: one row per optional feature with what it adds, its number of rows and its switch. A
//   switch saves at once. Switching off a feature that has rows asks first and shows the count (C4).
// The sections General and Features show the active workspace; Settings → Workspaces opens another
// workspace at `/settings/workspaces/<id>`, with both parts and its name in the heading. A workspace
// that is read-only, or whose user is not its owner, shows its values with the controls off and why.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type MessageKey, msg } from '@valmu/i18n';
import {
  CapturePrefix,
  CurrencyCode,
  FEATURE_KEYS,
  type FeatureKey,
  normaliseFeatures,
  type UpdateWorkspaceRequest,
  WorkspaceName,
  type WorkspaceSettings,
  type WorkspaceSummary,
} from '@valmu/schema';
import { type FormEvent, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';
import { DangerAction, DangerBlock, SavedNote, SaveRow, SettingRow, SettingRows, SettingsPage, SettingsSubheading, Switch } from '../settings/parts.tsx';
import { type ActiveWorkspace, useActiveWorkspace } from './active.ts';
import { AccentPicker, accentAccepted } from './AccentPicker.tsx';
import { ApiRequestError, fetchFeatureRows, fetchWorkspace, fetchWorkspaces, QUERY_KEYS, updateWorkspace, workspaceQueryKey } from './api.ts';
import { useErrorText } from './errors.ts';
import { FEATURE_LABELS, INPUT_CLASS } from './labels.ts';
import { isUsable } from './selection.ts';

/** What each optional feature adds, one sentence (the Features section, `D-076`). */
export const FEATURE_HELP: Readonly<Record<FeatureKey, MessageKey>> = {
  meetings: msg('settings.features.help.meetings'),
  'issue-lists': msg('settings.features.help.issue-lists'),
  sites: msg('settings.features.help.sites'),
  assets: msg('settings.features.help.assets'),
  schedule: msg('settings.features.help.schedule'),
  budgets: msg('settings.features.help.budgets'),
  'investment-plan': msg('settings.features.help.investment-plan'),
  ideas: msg('settings.features.help.ideas'),
  'time-journal': msg('settings.features.help.time-journal'),
  'recurring-tasks': msg('settings.features.help.recurring-tasks'),
  'task-dependencies': msg('settings.features.help.task-dependencies'),
  'custom-fields': msg('settings.features.help.custom-fields'),
  'sheet-blocks': msg('settings.features.help.sheet-blocks'),
  'weekly-review': msg('settings.features.help.weekly-review'),
  reminders: msg('settings.features.help.reminders'),
  'calendar-feed': msg('settings.features.help.calendar-feed'),
  mcp: msg('settings.features.help.mcp'),
};

interface Form {
  name: string;
  accentColour: string;
  capturePrefix: string;
  timeZone: string;
  currency: string;
  vat: string;
}

/** VAT in basis points from the text of the field (`25,5` or `25.5`), or undefined when invalid. */
export function parseVat(text: string): number | undefined {
  const s = text.trim().replace(',', '.');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return undefined;
  const bp = Math.round(Number(s) * 100);
  return bp >= 0 && bp <= 10_000 ? bp : undefined;
}

function timeZones(current: string): string[] {
  const intl = Intl as unknown as { supportedValuesOf?(key: string): string[] };
  const all = new Set(intl.supportedValuesOf?.('timeZone') ?? []);
  all.add('UTC');
  all.add(current);
  return [...all].sort();
}

/** Whether the user cannot change the workspace's settings. */
function isReadOnly(workspace: ActiveWorkspace): boolean {
  return workspace.state === 'read-only' || workspace.role !== 'owner';
}

/**
 * The settings the forms of one workspace page last saw. General and Features share them, so a
 * switch saved in Features does not make the next Save of General a conflict with itself; a change
 * made elsewhere does not move them, so it is still refused.
 */
interface Base {
  base: WorkspaceSettings;
  setBase(settings: WorkspaceSettings): void;
}

function useRefresh(workspaceId: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
    void queryClient.invalidateQueries({ queryKey: workspaceQueryKey(workspaceId) });
  };
}

/** Why the controls are off, if they are. */
function ReadOnlyNotes({ workspace }: { workspace: ActiveWorkspace }) {
  const { t } = useI18n();
  return (
    <>
      {workspace.state === 'read-only' ? (
        <p data-testid="workspace-read-only-note" className="text-[13px] text-warn">
          {t('settings.workspaces.readOnlyNote')}
        </p>
      ) : null}
      {workspace.role !== 'owner' ? <p className="text-[13px] text-muted">{t('settings.workspaces.notOwner')}</p> : null}
    </>
  );
}

function GeneralForm({ workspace, base, setBase }: { workspace: ActiveWorkspace } & Base) {
  const { t, formatNumber } = useI18n();
  const errorText = useErrorText();
  const refresh = useRefresh(workspace.id);
  const ids = { name: useId(), accent: useId(), prefix: useId(), zone: useId(), currency: useId(), vat: useId() };
  const toForm = (s: WorkspaceSettings): Form => ({
    name: s.name,
    accentColour: s.accentColour,
    capturePrefix: s.capturePrefix ?? '',
    timeZone: s.timeZone,
    currency: s.currency,
    vat: formatNumber(s.vatBasisPoints / 100, { maximumFractionDigits: 2, useGrouping: false }),
  });
  const [form, setForm] = useState<Form>(() => toForm(base));
  const [notice, setNotice] = useState<'saved' | 'conflict' | null>(null);
  const readOnly = isReadOnly(workspace);
  const set = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setNotice(null);
  };

  const vat = parseVat(form.vat);
  const valid = {
    name: WorkspaceName.safeParse(form.name).success,
    accent: accentAccepted(form.accentColour),
    prefix: form.capturePrefix === '' || CapturePrefix.safeParse(form.capturePrefix).success,
    currency: CurrencyCode.safeParse(form.currency).success,
    vat: vat !== undefined,
  };
  const allValid = Object.values(valid).every(Boolean);

  const patch: Omit<UpdateWorkspaceRequest, 'expectedVersion'> = {};
  if (form.name.trim() !== base.name) patch.name = form.name;
  if (form.accentColour.toLowerCase() !== base.accentColour) patch.accentColour = form.accentColour;
  if ((form.capturePrefix || null) !== base.capturePrefix) patch.capturePrefix = form.capturePrefix || null;
  if (form.timeZone !== base.timeZone) patch.timeZone = form.timeZone;
  if (form.currency !== base.currency) patch.currency = form.currency;
  if (vat !== undefined && vat !== base.vatBasisPoints) patch.vatBasisPoints = vat;
  const changed = Object.keys(patch).length > 0;

  const save = useMutation({
    mutationFn: (body: UpdateWorkspaceRequest) => updateWorkspace(workspace.id, body),
    onSuccess: (w) => {
      if (w.settings) {
        setBase(w.settings);
        setForm(toForm(w.settings));
      }
      setNotice('saved');
      refresh();
    },
    onError: async (err) => {
      if (err instanceof ApiRequestError && err.body?.error === 'version-conflict') {
        const current = await fetchWorkspace(workspace.id);
        if (current.settings) {
          setBase(current.settings);
          setForm(toForm(current.settings));
        }
        setNotice('conflict');
        refresh();
      }
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!readOnly && allValid && changed) save.mutate({ expectedVersion: base.version, ...patch });
  };
  const errorShown = save.error && !(save.error instanceof ApiRequestError && save.error.body?.error === 'version-conflict');

  return (
    <form onSubmit={submit} data-testid="workspace-editor" data-workspace-id={workspace.id} className="flex flex-col gap-3">
      {notice === 'conflict' ? (
        <p role="alert" data-testid="workspace-editor-conflict" className="text-[13px] text-warn">
          {t('settings.workspaces.conflict')}
        </p>
      ) : null}
      {errorShown ? (
        <p role="alert" className="text-[13px] text-danger">
          {errorText(save.error)}
        </p>
      ) : null}
      <fieldset disabled={readOnly} className="min-w-0">
        <SettingRows>
          <SettingRow label={t('settings.workspaces.name')} help={t('settings.general.help.name')} htmlFor={ids.name}>
            <input id={ids.name} data-testid="editor-name" className={`${INPUT_CLASS} w-full`} value={form.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
            {!valid.name ? <p className="text-xs text-danger">{t('settings.workspaces.nameInvalid')}</p> : null}
          </SettingRow>
          <SettingRow label={t('settings.workspaces.accent.label')} help={t('settings.general.help.accent')} htmlFor={ids.accent}>
            <AccentPicker testId="editor-accent" inputId={ids.accent} value={form.accentColour} disabled={readOnly} onChange={(v) => set({ accentColour: v })} />
          </SettingRow>
          <SettingRow label={t('settings.workspaces.prefix')} help={t('settings.general.help.prefix')} htmlFor={ids.prefix}>
            <input
              id={ids.prefix}
              data-testid="editor-prefix"
              className={`${INPUT_CLASS} w-32 font-mono`}
              value={form.capturePrefix}
              maxLength={11}
              onChange={(e) => set({ capturePrefix: e.target.value.trim() })}
            />
            {!valid.prefix ? <p className="text-xs text-danger">{t('settings.workspaces.prefixInvalid')}</p> : null}
          </SettingRow>
          <SettingRow label={t('settings.workspaces.timeZone')} help={t('settings.general.help.timeZone')} htmlFor={ids.zone}>
            <select id={ids.zone} data-testid="editor-time-zone" className={INPUT_CLASS} value={form.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
              {timeZones(form.timeZone).map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </SettingRow>
          <SettingRow label={t('settings.workspaces.currency')} help={t('settings.general.help.currency')} htmlFor={ids.currency}>
            <input
              id={ids.currency}
              data-testid="editor-currency"
              className={`${INPUT_CLASS} w-20 font-mono`}
              value={form.currency}
              maxLength={3}
              onChange={(e) => set({ currency: e.target.value.trim().toUpperCase() })}
            />
            {!valid.currency ? <p className="text-xs text-danger">{t('settings.workspaces.currencyInvalid')}</p> : null}
          </SettingRow>
          <SettingRow label={t('settings.workspaces.vat')} help={t('settings.general.help.vat')} htmlFor={ids.vat}>
            <input id={ids.vat} data-testid="editor-vat" inputMode="decimal" className={`${INPUT_CLASS} w-20`} value={form.vat} onChange={(e) => set({ vat: e.target.value })} />
            {!valid.vat ? <p className="text-xs text-danger">{t('settings.workspaces.vatInvalid')}</p> : null}
          </SettingRow>
        </SettingRows>
      </fieldset>
      <SaveRow testId="editor-save" enabled={!readOnly && allValid && changed && !save.isPending}>
        {notice === 'saved' ? (
          <span role="status" data-testid="workspace-editor-saved" className="text-xs text-ok">
            {t('settings.saved')}
          </span>
        ) : null}
      </SaveRow>
    </form>
  );
}

function FeaturesForm({ workspace, base, setBase }: { workspace: ActiveWorkspace } & Base) {
  const { t, formatNumber } = useI18n();
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const refresh = useRefresh(workspace.id);
  const confirmId = useId();
  const rows = useQuery({ queryKey: workspaceQueryKey(workspace.id, 'feature-rows'), queryFn: () => fetchFeatureRows(workspace.id) });
  const [confirm, setConfirm] = useState<{ feature: FeatureKey; rows: number } | null>(null);
  const [saved, setSaved] = useState<FeatureKey | null>(null);
  const [conflict, setConflict] = useState(false);
  // The switch being saved shows its new position until the answer comes.
  const [pending, setPending] = useState<{ feature: FeatureKey; on: boolean } | null>(null);
  const readOnly = isReadOnly(workspace);

  const save = useMutation({
    mutationFn: ({ features }: { feature: FeatureKey; on: boolean; features: FeatureKey[] }) => updateWorkspace(workspace.id, { expectedVersion: base.version, features }),
    onMutate: ({ feature, on }) => {
      setSaved(null);
      setConflict(false);
      setPending({ feature, on });
    },
    onSettled: () => setPending(null),
    onSuccess: (w, { feature }) => {
      if (w.settings) setBase(w.settings);
      setSaved(feature);
      // The workspace list first, so the screens drop the queries of a feature that went off before
      // anything refetches. The workspace's own queries are not refetched: those of a feature that is
      // off now would be refused ("feature disabled"); those of a feature that is on now start by themselves.
      queryClient.setQueryData<WorkspaceSummary[]>(QUERY_KEYS.workspaces, (list) => list?.map((x) => (x.id === w.id ? w : x)));
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      void rows.refetch();
    },
    onError: async (err) => {
      if (err instanceof ApiRequestError && err.body?.error === 'version-conflict') {
        const current = await fetchWorkspace(workspace.id);
        if (current.settings) setBase(current.settings);
        setConflict(true);
        refresh();
      }
    },
  });

  const send = (feature: FeatureKey, on: boolean) => {
    const next = on ? [...base.features, feature] : base.features.filter((f) => f !== feature);
    save.mutate({ feature, on, features: normaliseFeatures(next) });
  };

  const toggle = async (feature: FeatureKey, on: boolean) => {
    if (on) return send(feature, true);
    // Spec § 3.1: switching off a feature that has data shows the row count and asks first. The
    // switch shows "off" meanwhile; "Cancel" puts it back.
    setPending({ feature, on: false });
    setSaved(null);
    const count = (await fetchFeatureRows(workspace.id))[feature] ?? 0;
    if (count > 0) setConfirm({ feature, rows: count });
    else send(feature, false);
  };
  const cancelOff = () => {
    setConfirm(null);
    setPending(null);
  };
  const errorShown = save.error && !(save.error instanceof ApiRequestError && save.error.body?.error === 'version-conflict');

  return (
    <div data-testid="editor-features" className="flex flex-col gap-3">
      {conflict ? (
        <p role="alert" data-testid="features-conflict" className="text-[13px] text-warn">
          {t('settings.features.conflict')}
        </p>
      ) : null}
      {errorShown ? (
        <p role="alert" className="text-[13px] text-danger">
          {errorText(save.error)}
        </p>
      ) : null}
      <SettingRows>
        {FEATURE_KEYS.map((key) => {
          const count = rows.data?.[key];
          return (
            <SettingRow key={key} testId={`feature-row-${key}`} label={t(FEATURE_LABELS[key])} help={t(FEATURE_HELP[key])}>
              <span data-testid="feature-rows" className="min-w-[5rem] text-xs text-muted">
                {count === undefined ? '' : t('settings.features.rows', { rows: formatNumber(count) })}
              </span>
              <Switch
                testId={`editor-feature-${key}`}
                label={t(FEATURE_LABELS[key])}
                checked={pending?.feature === key ? pending.on : base.features.includes(key)}
                disabled={readOnly || save.isPending}
                onChange={(on) => void toggle(key, on)}
              />
              <SavedNote shown={saved === key} testId="feature-saved" />
            </SettingRow>
          );
        })}
      </SettingRows>

      <Dialog open={confirm !== null} onClose={cancelOff} labelledBy={confirmId} testId="feature-off-confirm" className="w-[min(480px,calc(100vw-32px))]">
        {confirm ? (
          <div className="flex flex-col gap-3 p-4">
            <h2 id={confirmId} className="font-bold">
              {t('settings.workspaces.featureOff.title', { feature: t(FEATURE_LABELS[confirm.feature]) })}
            </h2>
            <p data-testid="feature-off-rows">{t('settings.workspaces.featureOff.body', { rows: formatNumber(confirm.rows) })}</p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                data-testid="feature-off-confirm-yes"
                onClick={() => {
                  send(confirm.feature, false);
                  setConfirm(null);
                }}
              >
                {t('settings.workspaces.featureOff.confirm')}
              </Button>
              <Button data-testid="feature-off-confirm-no" onClick={cancelOff}>
                {t('settings.workspaces.featureOff.cancel')}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

/** Archive or take out of the archive, in the block of destructive actions. */
export function ArchiveBlock({ workspace, base, setBase }: { workspace: ActiveWorkspace } & Base) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const refresh = useRefresh(workspace.id);
  const archived = base.archivedAt !== null;
  const save = useMutation({
    mutationFn: () => updateWorkspace(workspace.id, { expectedVersion: base.version, archived: !archived }),
    onSuccess: (w) => {
      if (w.settings) setBase(w.settings);
      refresh();
    },
  });
  return (
    <DangerBlock>
      <DangerAction text={archived ? t('settings.workspaces.unarchiveText') : t('settings.workspaces.archiveText')}>
        <div>
          <Button size="sm" data-testid="editor-archive" disabled={isReadOnly(workspace) || save.isPending} onClick={() => save.mutate()}>
            {archived ? t('settings.workspaces.unarchive') : t('settings.workspaces.archive')}
          </Button>
        </div>
        {save.error ? (
          <p role="alert" className="text-[13px] text-danger">
            {errorText(save.error)}
          </p>
        ) : null}
      </DangerAction>
    </DangerBlock>
  );
}

function useBase(workspace: ActiveWorkspace): Base {
  const [base, setBase] = useState<WorkspaceSettings>(workspace.settings);
  return { base, setBase };
}

/** Settings → General: the active workspace's general settings. */
export function GeneralSection() {
  const workspace = useActiveWorkspace();
  const shared = useBase(workspace);
  return (
    <SettingsPage id="general" testId="settings-general">
      <ReadOnlyNotes workspace={workspace} />
      <GeneralForm key={workspace.id} workspace={workspace} {...shared} />
      <ArchiveBlock workspace={workspace} {...shared} />
    </SettingsPage>
  );
}

/** Settings → Features: the optional features of the active workspace. */
export function FeaturesSection() {
  const { t } = useI18n();
  const workspace = useActiveWorkspace();
  const shared = useBase(workspace);
  return (
    <SettingsPage id="features" testId="settings-features" intro={t('settings.features.intro')}>
      <ReadOnlyNotes workspace={workspace} />
      <FeaturesForm key={workspace.id} workspace={workspace} {...shared} />
    </SettingsPage>
  );
}

function WorkspaceParts({ workspace }: { workspace: ActiveWorkspace }) {
  const { t } = useI18n();
  const shared = useBase(workspace);
  return (
    <SettingsPage id="workspaces" testId="settings-workspace" heading={t('settings.workspaces.editTitle', { name: shared.base.name })}>
      <ReadOnlyNotes workspace={workspace} />
      <SettingsSubheading>{t('settings.section.general')}</SettingsSubheading>
      <GeneralForm workspace={workspace} {...shared} />
      <SettingsSubheading>{t('settings.section.features')}</SettingsSubheading>
      <FeaturesForm workspace={workspace} {...shared} />
      <ArchiveBlock workspace={workspace} {...shared} />
    </SettingsPage>
  );
}

/** The General and Features of any workspace of the user, opened from Settings → Workspaces. */
export function WorkspacePage({ workspaceId }: { workspaceId: string }) {
  const { t } = useI18n();
  const list = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces });
  const workspace: WorkspaceSummary | undefined = list.data?.find((w) => w.id === workspaceId);
  if (!list.data) return null;
  if (!workspace || !isUsable(workspace)) {
    return (
      <SettingsPage id="workspaces" testId="settings-workspace" heading={t('settings.workspaces.title')}>
        <p data-testid="settings-workspace-missing" className="text-[13px] text-muted">
          {workspace ? t('workspace.missingFolder', { dir: workspace.dir }) : t('settings.workspaces.notFound')}
        </p>
      </SettingsPage>
    );
  }
  return <WorkspaceParts key={workspace.id} workspace={workspace} />;
}
