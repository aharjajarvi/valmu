// Creates a workspace in Settings → Workspaces (spec § 3.1): a name, a start (the presets
// `Everything` and `Minimal`, or the feature set copied from another workspace), the accent colour
// and the capture prefix. Time zone, currency and VAT start at the defaults and are edited after.
// T-047: the form is the content of the "New workspace" dialog; the dialog gives the heading.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CapturePrefix, type CreateWorkspaceRequest, DEFAULT_ACCENT_COLOUR, WorkspaceName, type WorkspaceSummary } from '@valmu/schema';
import { type FormEvent, useId, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { DialogButtons } from '../settings/parts.tsx';
import { AccentPicker, accentAccepted } from './AccentPicker.tsx';
import { createWorkspace, QUERY_KEYS } from './api.ts';
import { useErrorText } from './errors.ts';
import { INPUT_CLASS, LABEL_CLASS } from './labels.ts';

export function NewWorkspaceForm({ workspaces, onCreated, onCancel }: { workspaces: readonly WorkspaceSummary[]; onCreated(name: string): void; onCancel(): void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const ids = { name: useId(), start: useId(), prefix: useId() };
  const [name, setName] = useState('');
  const [start, setStart] = useState('everything');
  const [accent, setAccent] = useState(DEFAULT_ACCENT_COLOUR);
  const [prefix, setPrefix] = useState('');

  const create = useMutation({
    mutationFn: (body: CreateWorkspaceRequest) => createWorkspace(body),
    onSuccess: async (w) => {
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.workspaces });
      onCreated(w.settings?.name ?? '');
    },
  });

  const valid = WorkspaceName.safeParse(name).success && accentAccepted(accent) && (prefix === '' || CapturePrefix.safeParse(prefix).success);
  const copyable = workspaces.filter((w) => w.settings !== null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const body: CreateWorkspaceRequest = { name, accentColour: accent };
    if (prefix) body.capturePrefix = prefix;
    if (start === 'everything' || start === 'minimal') body.preset = start;
    else body.copyFeaturesFrom = start;
    create.mutate(body);
  };

  return (
    <form onSubmit={submit} data-testid="workspace-new" className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.name} className={LABEL_CLASS}>
            {t('settings.workspaces.name')}
          </label>
          <input id={ids.name} data-testid="new-name" className={INPUT_CLASS} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.start} className={LABEL_CLASS}>
            {t('settings.workspaces.new.start')}
          </label>
          <select id={ids.start} data-testid="new-start" className={INPUT_CLASS} value={start} onChange={(e) => setStart(e.target.value)}>
            <option value="everything">{t('settings.workspaces.new.everything')}</option>
            <option value="minimal">{t('settings.workspaces.new.minimal')}</option>
            {copyable.map((w) => (
              <option key={w.id} value={w.id}>
                {t('settings.workspaces.new.copy', { name: w.settings?.name ?? w.id })}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.prefix} className={LABEL_CLASS}>
            {t('settings.workspaces.prefix')}
          </label>
          <input
            id={ids.prefix}
            data-testid="new-prefix"
            className={`${INPUT_CLASS} font-mono`}
            value={prefix}
            maxLength={11}
            onChange={(e) => setPrefix(e.target.value.trim())}
          />
        </div>
      </div>
      <AccentPicker testId="new-accent" value={accent} onChange={setAccent} />
      {create.error ? (
        <p role="alert" className="text-danger">
          {errorText(create.error)}
        </p>
      ) : null}
      <DialogButtons onCancel={onCancel} submitTestId="new-create" submitLabel={t('settings.workspaces.new.create')} disabled={!valid || create.isPending} />
    </form>
  );
}
