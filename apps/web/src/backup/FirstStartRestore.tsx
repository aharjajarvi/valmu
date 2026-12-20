// "Restore from a backup" on the first-start screen (task T-039; spec § 12.4, § 3.1). An empty install
// restores a whole backup set: choose the backup folder (or upload its files) and see what was found,
// enter the passphrase, then the screen runs the steps in order and shows the result of each: the
// instance database, the restart, the backup key of the install (set up from the same passphrase, so
// old and new backups open with it), each workspace. The server keeps the step reached, so a reload or
// a restart by hand goes on from it.
//
// The passphrase field is not a React state: its value is read from the field when the run starts,
// passed to each call, and the field is emptied when the run ends. Nothing keeps it after that.
import { type MessageKey, msg } from '@valmu/i18n';
import type { ApiErrorCode, FirstStartRestoreState, FirstStartRun, FoundBackup, WorkspaceStep } from '@valmu/schema';
import { useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { ERROR_MESSAGES, useErrorText } from '../workspace/errors.ts';
import { ApiRequestError } from '../workspace/api.ts';
import { FIRST_START_RESTORE_KEY, filesToUpload, firstStartRestoreApi, waitForRestart } from './first-start-data.ts';

const inputClass =
  'min-h-9 min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

type Progress = { kind: 'instance' } | { kind: 'restart' } | { kind: 'key' } | { kind: 'workspace'; id: string } | { kind: 'upload'; n: number; total: number } | { kind: 'folder' };

type SetProgress = (p: Progress | null) => void;
/** One action of the screen; it reports its progress. */
type Action = (set: SetProgress) => Promise<void>;

const WORKSPACE_STATES: Record<WorkspaceStep['state'], MessageKey> = {
  pending: msg('firstStart.restore.step.pending'),
  restored: msg('firstStart.restore.step.restored'),
  failed: msg('firstStart.restore.step.failed'),
  'no-backup': msg('firstStart.restore.step.noBackup'),
  exists: msg('firstStart.restore.step.exists'),
  'not-registered': msg('firstStart.restore.step.notRegistered'),
};

const INSTANCE_STATES: Record<FirstStartRun['instance']['state'], MessageKey> = {
  pending: msg('firstStart.restore.step.instancePending'),
  staged: msg('firstStart.restore.step.instanceStaged'),
  applied: msg('firstStart.restore.step.instanceApplied'),
  failed: msg('firstStart.restore.step.instanceFailed'),
};

const KEY_STATES: Record<FirstStartRun['key']['state'], MessageKey> = {
  pending: msg('firstStart.restore.step.pending'),
  'set-up': msg('firstStart.restore.step.keySetUp'),
  failed: msg('firstStart.restore.step.keyFailed'),
};

/** True when a call was refused for its passphrase: the run stops there. */
function passphraseRefused(err: unknown): boolean {
  return err instanceof ApiRequestError && (err.body?.error === 'too-many-attempts' || err.body?.error === 'wrong-passphrase');
}

function useWhen() {
  const { language, formatDate } = useI18n();
  const time = new Intl.DateTimeFormat(language === 'fi' ? 'fi-FI' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  return (iso: string) => (iso ? `${formatDate(new Date(iso))} ${time.format(new Date(iso))}` : '');
}

function reasonOf(t: ReturnType<typeof useI18n>['t'], code: string | null): string {
  return t(ERROR_MESSAGES[(code ?? 'internal') as ApiErrorCode] ?? msg('workspace.error.internal'));
}

function Found({ run }: { run: FirstStartRun }) {
  const { t, formatNumber } = useI18n();
  const when = useWhen();
  const f = run.found;
  const workspaceLine = (b: FoundBackup) =>
    t('firstStart.restore.found.workspace', {
      id: b.workspaceId ?? '',
      when: when(b.createdAt),
      rows: formatNumber(b.verification?.rows ?? 0),
      files: formatNumber(b.attachments),
    });
  return (
    <div data-testid="restore-found" className="flex flex-col gap-1 rounded-md border border-line bg-surface p-3 text-sm">
      <h3 className="font-semibold">{t('firstStart.restore.found.title')}</h3>
      {f.instance ? (
        <p data-testid="restore-found-instance">
          {t('firstStart.restore.found.instance', { when: when(f.instance.createdAt), version: f.instance.appVersion })}
          {f.instance.newer ? <span className="text-danger"> {t('firstStart.restore.found.newer')}</span> : null}
        </p>
      ) : (
        <p data-testid="restore-found-no-instance" className="text-danger">
          {t('firstStart.restore.found.noInstance')}
        </p>
      )}
      {f.workspaces.length === 0 ? <p className="text-muted">{t('firstStart.restore.found.noWorkspaces')}</p> : null}
      <ul className="flex flex-col gap-0.5">
        {f.workspaces.map((b) => (
          <li key={b.name} data-testid="restore-found-workspace" data-workspace-id={b.workspaceId ?? ''} className="break-all">
            {workspaceLine(b)}
            {b.newer ? <span className="text-danger"> {t('firstStart.restore.found.newer')}</span> : null}
          </li>
        ))}
      </ul>
      {f.skipped > 0 ? <p className="text-warn">{t('firstStart.restore.found.skipped', { count: formatNumber(f.skipped) })}</p> : null}
      {!f.sameKey ? <p className="text-warn">{t('firstStart.restore.found.otherKeys')}</p> : null}
    </div>
  );
}

function Steps({ run, progress, manual }: { run: FirstStartRun; progress: Progress | null; manual: boolean }) {
  const { t } = useI18n();
  const instance = run.instance;
  const restartText =
    run.phase === 'instance-applied'
      ? t('firstStart.restore.restarted')
      : progress?.kind === 'restart' && !manual
        ? t('firstStart.restore.restarting')
        : run.phase === 'instance-staged'
          ? t('firstStart.restore.restartWaiting')
          : t('firstStart.restore.step.pending');
  const label = (s: WorkspaceStep) => s.name ?? t('firstStart.restore.workspaceId', { id: s.workspaceId });
  return (
    <div className="flex flex-col gap-1 text-sm">
      <h3 className="font-semibold">{t('firstStart.restore.steps')}</h3>
      <ol data-testid="restore-steps" aria-live="polite" className="flex flex-col gap-1">
        <li data-testid="restore-step-instance" data-state={instance.state} className={instance.state === 'failed' ? 'text-danger' : instance.state === 'pending' ? 'text-muted' : 'text-ok'}>
          {t('firstStart.restore.step.instance')}: {progress?.kind === 'instance' ? t('firstStart.restore.step.running') : t(INSTANCE_STATES[instance.state], { reason: reasonOf(t, instance.error) })}
        </li>
        <li data-testid="restore-step-restart" className={run.phase === 'instance-applied' ? 'text-ok' : 'text-muted'}>
          {t('firstStart.restore.step.restart')}: {restartText}
        </li>
        <li
          data-testid="restore-step-key"
          data-state={run.key.state}
          className={run.key.state === 'set-up' ? 'text-ok' : run.key.state === 'failed' ? 'text-warn' : 'text-muted'}
        >
          {t('firstStart.restore.step.key')}: {progress?.kind === 'key' ? t('firstStart.restore.step.running') : t(KEY_STATES[run.key.state], { reason: reasonOf(t, run.key.error) })}
        </li>
        {run.workspaces.map((s) => (
          <li
            key={s.workspaceId}
            data-testid="restore-step-workspace"
            data-workspace-id={s.workspaceId}
            data-state={s.state}
            className={`break-all ${s.state === 'restored' ? 'text-ok' : s.state === 'pending' ? 'text-muted' : s.state === 'failed' || s.state === 'no-backup' ? 'text-danger' : 'text-warn'}`}
          >
            {label(s)}: {progress?.kind === 'workspace' && progress.id === s.workspaceId ? t('firstStart.restore.step.running') : t(WORKSPACE_STATES[s.state], { reason: reasonOf(t, s.error) })}
          </li>
        ))}
      </ol>
    </div>
  );
}

function SourcePicker({ busy, onRun }: { busy: boolean; onRun(action: Action): void }) {
  const { t } = useI18n();
  const folderId = useId();
  const filesId = useId();
  const dirId = useId();
  const [dir, setDir] = useState('');
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const upload = (input: HTMLInputElement | null) => {
    const chosen = filesToUpload([...(input?.files ?? [])]);
    if (input) input.value = '';
    onRun(async (setProgress) => {
      for (const [n, file] of chosen.entries()) {
        setProgress({ kind: 'upload', n: n + 1, total: chosen.length });
        await firstStartRestoreApi.upload(file);
      }
    });
  };
  const look = (e: FormEvent) => {
    e.preventDefault();
    const value = dir.trim();
    if (value === '') return;
    onRun(async (setProgress) => {
      setProgress({ kind: 'folder' });
      await firstStartRestoreApi.folder(value);
    });
  };
  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={look} className="flex flex-col gap-1">
        <label htmlFor={folderId} className="text-sm font-semibold">
          {t('firstStart.restore.folderLabel')}
        </label>
        <div className="flex flex-wrap gap-2">
          <input
            id={folderId}
            data-testid="restore-folder"
            className={inputClass}
            value={dir}
            spellCheck={false}
            onChange={(e) => setDir(e.target.value)}
            // biome-ignore lint/a11y/noAutofocus: the first field of the restore, opened on purpose
            autoFocus
          />
          <Button type="submit" data-testid="restore-look" disabled={busy || dir.trim() === ''}>
            {t('firstStart.restore.look')}
          </Button>
        </div>
        <p className="text-xs text-muted">{t('firstStart.restore.folderHint')}</p>
      </form>
      <div className="flex flex-col gap-1">
        <label htmlFor={filesId} className="text-sm font-semibold">
          {t('firstStart.restore.uploadFiles')}
        </label>
        <input id={filesId} ref={files} data-testid="restore-upload-files" type="file" multiple accept=".vbak,.venc" disabled={busy} onChange={() => upload(files.current)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={dirId} className="text-sm font-semibold">
          {t('firstStart.restore.uploadFolder')}
        </label>
        <input
          id={dirId}
          ref={(el) => {
            folder.current = el;
            // A folder chooser: not a React attribute.
            el?.setAttribute('webkitdirectory', '');
          }}
          data-testid="restore-upload-folder"
          type="file"
          multiple
          disabled={busy}
          onChange={() => upload(folder.current)}
        />
        <p className="text-xs text-muted">{t('firstStart.restore.uploadHint')}</p>
      </div>
    </div>
  );
}

export function FirstStartRestore({ state, onBack, onFinished }: { state: FirstStartRestoreState; onBack(): void; onFinished(): void }) {
  const { t } = useI18n();
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const headingId = useId();
  const passphraseId = useId();
  const passphrase = useRef<HTMLInputElement>(null);
  const [hasPassphrase, setHasPassphrase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [manual, setManual] = useState(false);
  const run = state.run;

  const show = (next: FirstStartRestoreState) => queryClient.setQueryData(FIRST_START_RESTORE_KEY, next);
  const refresh = () => queryClient.invalidateQueries({ queryKey: FIRST_START_RESTORE_KEY });

  /** Runs one action of the screen: one at a time, its error shown, the state read again afterwards. */
  const act = (action: Action) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    void action(setProgress)
      .catch((err: unknown) => setError(err))
      .finally(() => {
        setProgress(null);
        setBusy(false);
        void refresh();
      });
  };

  /** The steps from where the run stands, with the passphrase of the field; the field is emptied at the end. */
  const restore = (e: FormEvent) => {
    e.preventDefault();
    const field = passphrase.current;
    if (!field || field.value.trim() === '') return;
    setManual(false);
    act(async (set) => {
      const secret = field.value;
      try {
        let current = state;
        if (current.run?.phase === 'chosen') {
          set({ kind: 'instance' });
          current = await firstStartRestoreApi.instance(secret);
          show(current);
        }
        if (current.run?.phase === 'instance-staged') {
          set({ kind: 'restart' });
          const { restart } = await firstStartRestoreApi.restart();
          if (restart === 'manual' || !(await waitForRestart())) {
            setManual(true);
            return;
          }
          current = await firstStartRestoreApi.state();
          show(current);
        }
        // The backup key from the same passphrase, before the workspaces. A failure other than the
        // passphrase is recorded by the server: the restore goes on, and the screen says to set up
        // backup encryption by hand.
        if (current.run?.phase === 'instance-applied' && current.run.key.state === 'pending') {
          set({ kind: 'key' });
          current = await firstStartRestoreApi.key(secret);
          show(current);
        }
        let last: unknown = null;
        for (const step of current.run?.workspaces ?? []) {
          if (step.state !== 'pending' && step.state !== 'failed') continue;
          set({ kind: 'workspace', id: step.workspaceId });
          try {
            show(await firstStartRestoreApi.workspace(step.workspaceId, secret));
          } catch (err) {
            // The next workspace is still restored; a refused passphrase stops the run.
            last = err;
            if (passphraseRefused(err)) break;
          }
        }
        if (last) throw last;
      } finally {
        field.value = '';
        setHasPassphrase(false);
      }
    });
  };

  const end = () =>
    act(async () => {
      await firstStartRestoreApi.end();
      queryClient.removeQueries({ queryKey: FIRST_START_RESTORE_KEY });
      onFinished();
    });

  const restartNow = () =>
    act(async (set) => {
      set({ kind: 'restart' });
      const { restart } = await firstStartRestoreApi.restart();
      if (restart === 'manual' || !(await waitForRestart())) setManual(true);
    });

  const phase = run?.phase;
  const steps = run?.workspaces ?? [];
  const open = steps.filter((s) => s.state === 'pending' || s.state === 'failed');
  const missing = steps.filter((s) => s.state === 'no-backup' || s.state === 'failed');
  const canStart = phase === 'chosen' && run?.found.instance !== null && !run?.found.instance?.newer;
  const keyState = run?.key.state ?? 'pending';
  const needsPassphrase = canStart || (phase === 'instance-applied' && (open.length > 0 || keyState === 'pending'));
  const canChooseSource = !busy && (!run || phase === 'chosen' || (phase === 'instance-applied' && missing.length > 0));
  const finished = phase === 'instance-applied' && open.length === 0 && keyState !== 'pending';

  return (
    <section aria-labelledby={headingId} data-testid="first-start-restore" className="flex flex-col gap-4">
      <h2 id={headingId} className="text-lg font-bold">
        {t('firstStart.restore.title')}
      </h2>
      <p className="text-muted">{t('firstStart.restore.intro')}</p>
      {canChooseSource ? <SourcePicker busy={busy} onRun={act} /> : null}
      {progress?.kind === 'upload' ? (
        <p role="status" data-testid="restore-uploading">
          {t('firstStart.restore.uploading', { n: String(progress.n), total: String(progress.total) })}
        </p>
      ) : null}
      {progress?.kind === 'folder' ? <p role="status">{t('firstStart.restore.looking')}</p> : null}
      {run && phase !== 'instance-applied' ? <Found run={run} /> : null}
      {run ? <Steps run={run} progress={progress} manual={manual} /> : null}
      {error ? (
        <p role="alert" data-testid="restore-error" className="text-danger">
          {errorText(error)}
        </p>
      ) : null}
      {run?.instance.state === 'failed' && phase === 'chosen' ? (
        <p role="status" data-testid="restore-still-empty" className="font-semibold">
          {t('firstStart.restore.stillEmpty')}
        </p>
      ) : null}
      {phase === 'instance-applied' && missing.length > 0 ? (
        <p role="status" data-testid="restore-kept" className="font-semibold">
          {t('firstStart.restore.keptSome')}
        </p>
      ) : null}
      {manual || (phase === 'instance-staged' && state.restart === 'manual') ? (
        <p role="alert" data-testid="restore-restart-manual" className="font-semibold text-warn">
          {t('firstStart.restore.restartManual')}
        </p>
      ) : null}
      {phase === 'instance-staged' && !busy && !manual && state.restart === 'automatic' ? (
        <div>
          <Button variant="primary" data-testid="restore-restart-now" onClick={restartNow}>
            {t('firstStart.restore.restartNow')}
          </Button>
        </div>
      ) : null}
      {needsPassphrase ? (
        <form onSubmit={restore} className="flex flex-col gap-1">
          <label htmlFor={passphraseId} className="text-sm font-semibold">
            {t('firstStart.restore.passphrase')}
          </label>
          <div className="flex flex-wrap gap-2">
            <input
              id={passphraseId}
              ref={passphrase}
              data-testid="restore-passphrase"
              type="password"
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              className={`${inputClass} font-mono`}
              onInput={(e) => setHasPassphrase(e.currentTarget.value.trim() !== '')}
            />
            <Button type="submit" variant="primary" data-testid="restore-start" disabled={busy || !hasPassphrase}>
              {phase === 'chosen' ? t('firstStart.restore.start') : t('firstStart.restore.continue')}
            </Button>
          </div>
          <p className="text-xs text-muted">{t('firstStart.restore.passphraseHint')}</p>
        </form>
      ) : null}
      {finished ? (
        <div data-testid="restore-finished" className="flex flex-col gap-2">
          <p role="status" className="font-semibold text-ok">
            {missing.length === 0 ? t('firstStart.restore.done') : t('firstStart.restore.doneWithout')}
          </p>
          {keyState === 'set-up' ? (
            <div data-testid="restore-key-set-up" className="flex flex-col gap-1 text-sm">
              <p>{t('firstStart.restore.keySetUp')}</p>
              {run?.found.sameKey === false ? <p className="text-warn">{t('firstStart.restore.keyOtherKeys')}</p> : null}
            </div>
          ) : (
            <p role="alert" data-testid="restore-key-failed" className="text-sm font-semibold text-warn">
              {t('firstStart.restore.keyFailed')}
            </p>
          )}
          <div>
            <Button variant="primary" data-testid="restore-finish" disabled={busy} onClick={end}>
              {t('firstStart.restore.finish')}
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!run ? (
          <Button data-testid="restore-back" disabled={busy} onClick={onBack}>
            {t('firstStart.restore.back')}
          </Button>
        ) : null}
        {run && phase !== 'instance-applied' ? (
          <Button data-testid="restore-cancel" disabled={busy} onClick={end}>
            {t('firstStart.restore.cancel')}
          </Button>
        ) : null}
        {phase === 'instance-applied' && !finished ? (
          <Button data-testid="restore-finish-without" disabled={busy} onClick={end}>
            {t('firstStart.restore.finishWithout')}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
