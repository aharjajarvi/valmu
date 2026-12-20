// The first start (spec § 3.1): "The first start asks for the name of the first workspace." The
// server never creates a workspace by itself; this screen does, with the preset `everything`.
// T-039: beside it, "Restore from a backup" (spec § 12.4) while the install is empty; a restore that
// is under way (the server keeps its step) is shown at once, also after a reload or a restart.
import { useMutation } from '@tanstack/react-query';
import { WorkspaceName, type WorkspaceSummary } from '@valmu/schema';
import { type FormEvent, useId, useState } from 'react';
import { FirstStartRestore } from '../backup/FirstStartRestore.tsx';
import { useFirstStartRestore } from '../backup/first-start-data.ts';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { createWorkspace } from './api.ts';
import { useErrorText } from './errors.ts';

export function FirstStart({ onCreated, onRestored }: { onCreated(workspace: WorkspaceSummary): void; onRestored(): void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const nameId = useId();
  const [name, setName] = useState('');
  const [restoring, setRestoring] = useState(false);
  const restore = useFirstStartRestore();
  const create = useMutation({ mutationFn: (value: string) => createWorkspace({ name: value }), onSuccess: onCreated });
  const valid = WorkspaceName.safeParse(name).success;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) create.mutate(name);
  };

  const state = restore.data;
  if (state && (state.run || (restoring && state.offered))) {
    return (
      <main data-testid="first-start" className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-4 bg-canvas p-6 text-fg">
        <p className="text-base font-bold">{t('app.name')}</p>
        <FirstStartRestore
          state={state}
          onBack={() => setRestoring(false)}
          onFinished={() => {
            setRestoring(false);
            onRestored();
          }}
        />
      </main>
    );
  }

  return (
    <main data-testid="first-start" className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-4 bg-canvas p-6 text-fg">
      <p className="text-base font-bold">{t('app.name')}</p>
      <h1 className="text-xl font-bold">{t('firstStart.title')}</h1>
      <p className="text-muted">{t('firstStart.body')}</p>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <label htmlFor={nameId} className="text-sm font-semibold">
          {t('firstStart.nameLabel')}
        </label>
        <input
          id={nameId}
          data-testid="first-start-name"
          className="min-h-9 rounded-md border border-line bg-surface px-2 text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
          // biome-ignore lint/a11y/noAutofocus: the only field of the first-start screen
          autoFocus
        />
        <p className="text-xs text-muted">{t('firstStart.hint')}</p>
        {create.error ? (
          <p role="alert" className="text-danger">
            {errorText(create.error)}
          </p>
        ) : null}
        <Button type="submit" variant="primary" data-testid="first-start-create" disabled={!valid || create.isPending}>
          {t('firstStart.create')}
        </Button>
      </form>
      {state?.offered ? (
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <p className="text-muted">{t('firstStart.restore.offer')}</p>
          <div>
            <Button data-testid="first-start-restore-open" onClick={() => setRestoring(true)}>
              {t('firstStart.restore.open')}
            </Button>
          </div>
        </div>
      ) : null}
    </main>
  );
}
