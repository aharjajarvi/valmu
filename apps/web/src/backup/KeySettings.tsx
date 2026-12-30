// The backup passphrase and key in Settings → Backups (task T-029; T-069, `D-104`): the content of the
// encryption tile (set up, unlock, ready), the passphrase section (check, change, where the key is
// kept) and the reset in the block of destructive actions.
//
// A passphrase is never in React state (`D-050`): React keeps old values in its previous render tree,
// where a heap search still finds them. A typed one stays in its input, is read when the form is sent
// and is cleared with it; one shown once is in a ref and in the text of one node. State holds only what a form
// may tell about it: whether it is empty, too weak, or typed differently the second time.
import { msg } from '@valmu/i18n';
import {
  type ApiErrorCode,
  type CheckPassphraseResponse,
  type InstanceBackupStatus,
  type KeyBackupResult,
  type KeyChangeResponse,
  type KeyStatus,
  type KeyStorage,
  newPassphraseProblem,
  OWN_PASSPHRASE_MIN_DIFFERENT,
  OWN_PASSPHRASE_MIN_LENGTH,
} from '@valmu/schema';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { DangerAction, SettingRow, SettingRows, SettingsSubheading } from '../settings/parts.tsx';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { fetchWorkspaces, QUERY_KEYS } from '../workspace/api.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { useBackupActions } from './data.ts';

export type Run = (action: () => Promise<unknown>) => Promise<boolean>;

const inputClass =
  'min-h-[30px] min-w-0 flex-1 rounded-md border border-line bg-surface px-2 font-mono text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

export const KEYSTORE_NAMES = {
  dpapi: msg('backup.keystore.dpapi'),
  'secret-file': msg('backup.keystore.secretFile'),
  libsecret: msg('backup.keystore.libsecret'),
  'key-file': msg('backup.keystore.keyFile'),
  session: msg('backup.keystore.session'),
  memory: msg('backup.keystore.memory'),
} as const;

const PROBLEMS = {
  'no-tool': msg('backup.problem.noTool'),
  'no-session': msg('backup.problem.noSession'),
  locked: msg('backup.problem.locked'),
  'no-answer': msg('backup.problem.noAnswer'),
  failed: msg('backup.problem.failed'),
} as const satisfies Record<NonNullable<KeyStatus['problem']>, unknown>;

const STORAGE_NAMES = { system: msg('backup.storage.system'), file: msg('backup.storage.file'), ask: msg('backup.storage.ask') } as const;
const STORAGE_HELP = { system: msg('backup.storage.systemHelp'), file: msg('backup.storage.fileHelp'), ask: msg('backup.storage.askHelp') } as const;

/** A passphrase input that no state follows; `onInput` tells the form to look at it again. */
function SecretField({ label, testId, input, onInput }: { label: string; testId: string; input: RefObject<HTMLInputElement | null>; onInput(): void }) {
  const id = useId();
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      <input id={id} ref={input} data-testid={testId} type="password" autoComplete="off" spellCheck={false} className={inputClass} onInput={onInput} />
    </span>
  );
}

const read = (input: RefObject<HTMLInputElement | null>): string => input.current?.value ?? '';
const clear = (...inputs: RefObject<HTMLInputElement | null>[]): void => {
  for (const i of inputs) if (i.current) i.current.value = '';
};

/** A form of one passphrase: unlock, check. It is cleared when it is sent and the action passed. */
function OnePassphrase({ testId, inputTestId, submit, submitTestId, onSend, children }: { testId: string; inputTestId: string; submit: string; submitTestId: string; onSend(passphrase: string): Promise<boolean>; children?: ReactNode }) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [empty, setEmpty] = useState(true);
  const [busy, setBusy] = useState(false);
  const look = () => setEmpty(read(input).trim() === '');
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (empty || busy) return;
    setBusy(true);
    void onSend(read(input)).then((ok) => {
      if (ok) clear(input);
      look();
      setBusy(false);
    });
  };
  return (
    <form onSubmit={send} data-testid={testId} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <SecretField label={t('backup.passphrase')} testId={inputTestId} input={input} onInput={look} />
        <Button type="submit" size="sm" data-testid={submitTestId} disabled={empty || busy}>
          {submit}
        </Button>
      </div>
      {children}
    </form>
  );
}

type OwnProblem = 'too-short' | 'too-few-different' | 'differs' | null;

/**
 * The form of a new passphrase: one the app generates (the default) or the user's own, typed twice.
 * `askCurrent`: a change also needs the passphrase in use. `onSend` gets the own passphrase, or undefined.
 */
function NewPassphraseForm({ testId, askCurrent = false, submit, submitTestId, disabled = false, onSend, onCancel, children }: { testId: string; askCurrent?: boolean; submit: string; submitTestId: string; disabled?: boolean; onSend(own: string | undefined, current: string): Promise<boolean>; onCancel?: () => void; children?: ReactNode }) {
  const { t } = useI18n();
  const name = useId();
  const current = useRef<HTMLInputElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const second = useRef<HTMLInputElement>(null);
  const [own, setOwn] = useState(false);
  const [noCurrent, setNoCurrent] = useState(askCurrent);
  const [problem, setProblem] = useState<OwnProblem>('too-short');
  const [typed, setTyped] = useState(false);
  const [busy, setBusy] = useState(false);
  const look = () => {
    setNoCurrent(askCurrent && read(current).trim() === '');
    setTyped(read(first) !== '');
    setProblem(newPassphraseProblem(read(first)) ?? (read(first) === read(second) ? null : 'differs'));
  };
  const ready = !busy && !disabled && !noCurrent && (!own || problem === null);
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    void onSend(own ? read(first) : undefined, read(current)).then((ok) => {
      if (ok) clear(current, first, second);
      look();
      setBusy(false);
    });
  };
  const limits = { length: String(OWN_PASSPHRASE_MIN_LENGTH), different: String(OWN_PASSPHRASE_MIN_DIFFERENT) };
  return (
    <form onSubmit={send} data-testid={testId} className="flex min-w-0 flex-col gap-2 text-[13px]">
      {askCurrent ? <SecretField label={t('backup.key.current')} testId={`${testId}-current`} input={current} onInput={look} /> : null}
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="sr-only">{t('backup.key.which')}</legend>
        {([false, true] as const).map((o) => (
          <label key={String(o)} className="flex items-center gap-2">
            <input type="radio" name={name} data-testid={`${testId}-${o ? 'own' : 'generated'}`} checked={own === o} onChange={() => setOwn(o)} />
            {o ? t('backup.key.own') : t('backup.key.generated')}
          </label>
        ))}
      </fieldset>
      {own ? (
        <>
          <p className="text-xs text-muted">{t('backup.key.ownHelp', limits)}</p>
          <SecretField label={t('backup.key.new')} testId={`${testId}-new`} input={first} onInput={look} />
          <SecretField label={t('backup.key.repeat')} testId={`${testId}-repeat`} input={second} onInput={look} />
          <p role="status" data-testid={`${testId}-problem`} className="text-xs text-warn">
            {!typed || problem === null ? '' : problem === 'too-short' ? t('backup.key.tooShort', limits) : problem === 'too-few-different' ? t('backup.key.tooFewDifferent', limits) : t('backup.key.differs')}
          </p>
        </>
      ) : null}
      {children}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" size="sm" data-testid={submitTestId} disabled={!ready}>
          {busy ? t('backup.key.working') : submit}
        </Button>
        {onCancel ? (
          <Button size="sm" onClick={onCancel}>
            {t('backup.cancel')}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The passphrase shown once: `show` opens the panel; the text is dropped when it closes. */
function useShownOnce() {
  const secret = useRef<string | null>(null);
  const [showing, setShowing] = useState(false);
  return {
    secret,
    showing,
    show: (passphrase: string) => {
      secret.current = passphrase;
      setShowing(true);
    },
    close: () => {
      secret.current = null;
      setShowing(false);
    },
  };
}

function ShownOnce({ secret, text, onStored }: { secret: RefObject<string | null>; text: string; onStored(): Promise<boolean> }) {
  const { t } = useI18n();
  const code = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  // Before the first paint: the box is never shown empty.
  useLayoutEffect(() => {
    const node = code.current;
    if (node) node.textContent = secret.current;
    return () => {
      if (node) node.textContent = '';
    };
  }, [secret]);
  return (
    <div data-testid="backup-passphrase-once" className="flex flex-col gap-2 rounded-md border border-warn bg-surface p-3">
      <p className="font-semibold">{t('backup.key.shownOnce')}</p>
      <code ref={code} data-testid="backup-passphrase" className="select-all break-all rounded bg-surface-2 px-2 py-1 font-mono text-base" />
      <p className="text-xs text-muted">{text}</p>
      <div>
        {/* The confirmation is required: no backup is written with the key before it. */}
        <Button
          variant="primary"
          size="sm"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onStored().then(() => setBusy(false));
          }}
        >
          {busy ? t('backup.key.working') : t('backup.key.stored')}
        </Button>
      </div>
    </div>
  );
}

/** Why the keyring cannot be used, what to do, and "Try again". */
function KeyringProblem({ keyStatus, run }: { keyStatus: KeyStatus; run: Run }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  const [busy, setBusy] = useState(false);
  if (!keyStatus.problem) return null;
  return (
    <div data-testid="backup-key-problem" data-problem={keyStatus.problem} className="flex flex-col gap-2">
      <p className="text-xs text-warn">{t(PROBLEMS[keyStatus.problem])}</p>
      <div>
        <Button
          size="sm"
          data-testid="backup-key-retry"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void run(() => actions.retryKeystore()).then(() => setBusy(false));
          }}
        >
          {busy ? t('backup.key.working') : t('backup.key.retry')}
        </Button>
      </div>
    </div>
  );
}

/** The content of the encryption tile: set up, show the passphrase once, unlock, or ready. */
export function KeyPanel({ status, run }: { status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  const once = useShownOnce();
  const [remember, setRemember] = useState(false);
  const key = status.key;
  if (once.showing) {
    return (
      <ShownOnce
        secret={once.secret}
        text={t('backup.key.storeIt')}
        onStored={async () => {
          const ok = await run(() => actions.confirmKey());
          if (ok) once.close();
          return ok;
        }}
      />
    );
  }
  const notAllowed = <p className="text-xs text-muted">{t('backup.key.ownerOfAll')}</p>;
  if (!key.configured || !key.confirmed) {
    return (
      <div data-testid="backup-key-missing" className="flex flex-col gap-2">
        <p>{key.configured ? t('backup.key.unconfirmed') : t('backup.key.none')}</p>
        {!status.keyActions ? (
          notAllowed
        ) : key.external ? (
          <div>
            <Button variant="primary" size="sm" data-testid="backup-key-set-up" onClick={() => void run(() => actions.setUpKey())}>
              {t('backup.key.setUp')}
            </Button>
          </div>
        ) : (
          <NewPassphraseForm
            testId="backup-key-new"
            submit={key.configured ? t('backup.key.setUpAgain') : t('backup.key.setUp')}
            submitTestId="backup-key-set-up"
            onSend={(own) =>
              run(async () => {
                const r = await actions.setUpKey(own);
                if (r.passphrase) once.show(r.passphrase);
              })
            }
          />
        )}
      </div>
    );
  }
  const file = key.fileDiffers ? <FileDiffers status={status} run={run} /> : null;
  if (!key.available) {
    return (
      <div data-testid="backup-key-locked" className="flex flex-col gap-2">
        {file ?? <p>{t('backup.key.locked')}</p>}
        {key.external ? null : !status.keyActions ? (
          notAllowed
        ) : (
          <>
            <OnePassphrase testId="backup-unlock" inputTestId="backup-unlock-passphrase" submit={t('backup.key.unlock')} submitTestId="backup-unlock-send" onSend={(p) => run(() => actions.unlock(p, remember))}>
              {key.storageChoices.includes('file') && key.storage !== 'file' ? (
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" data-testid="backup-unlock-remember" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
                  <span>
                    {t('backup.storage.file')}
                    <span className="block text-muted">{t('backup.storage.fileHelp')}</span>
                  </span>
                </label>
              ) : null}
            </OnePassphrase>
            <KeyringProblem keyStatus={key} run={run} />
          </>
        )}
      </div>
    );
  }
  const keystore = t(KEYSTORE_NAMES[key.keystore]);
  return (
    <>
      <p data-testid="backup-key-ready" className="text-muted">
        {key.persistent ? t('backup.key.ready', { keystore }) : t('backup.key.readySession', { keystore })}
      </p>
      {file}
      {status.keyActions ? <KeyringProblem keyStatus={key} run={run} /> : null}
    </>
  );
}

/** Docker: the passphrase file holds another passphrase than the key in use. */
function FileDiffers({ status, run }: { status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  return (
    <div data-testid="backup-file-differs" className="flex flex-col gap-2">
      <p className="text-warn">{t('backup.key.fileDiffers')}</p>
      {status.keyActions ? (
        <div>
          <Button size="sm" variant="primary" data-testid="backup-use-file" onClick={() => void run(() => actions.applyPassphraseFile())}>
            {t('backup.key.useFile')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The name of a database: a workspace by its name, or the instance database. */
function useScopeName(): (scope: string) => string {
  const { t } = useI18n();
  const workspaces = useQuery({ queryKey: QUERY_KEYS.workspaces, queryFn: fetchWorkspaces });
  return (scope) => (scope === 'instance' ? t('status.instanceDatabase') : (workspaces.data?.find((w) => w.id === scope)?.settings?.name ?? t('status.otherWorkspace')));
}

/** The backups made right after a change of the key: all written, or which one failed and why. */
function NewBackups({ results }: { results: readonly KeyBackupResult[] }) {
  const { t } = useI18n();
  const nameOf = useScopeName();
  const failed = results.filter((r) => !r.ok);
  return (
    <div role="status" data-testid="backup-key-changed" className="flex flex-col gap-1">
      <p className="text-ok">{t('backup.key.changed')}</p>
      {failed.length === 0 ? <p className="text-ok">{t('backup.key.newBackups', { count: String(results.length) })}</p> : null}
      {failed.map((r) => (
        <p key={r.scope} data-testid="backup-key-backup-failed" className="text-danger">
          {t('backup.key.backupFailed', { name: nameOf(r.scope), reason: t(ERROR_MESSAGES[r.error as ApiErrorCode] ?? msg('workspace.error.internal')) })}
        </p>
      ))}
    </div>
  );
}

const CHECK_RESULTS = {
  ok: msg('backup.check.ok'),
  damaged: msg('backup.check.damaged'),
  'other-passphrase': msg('backup.check.other'),
  none: msg('backup.check.none'),
} as const;

/** The answer of a check: what the passphrase is, then the newest backup of each database. */
function CheckResult({ result }: { result: CheckPassphraseResponse }) {
  const { t } = useI18n();
  const nameOf = useScopeName();
  const untested = result.backups.every((b) => b.result === 'none');
  return (
    <div role="status" data-testid="backup-check-result" data-passphrase={result.passphrase} className="flex flex-col gap-1 text-xs">
      <p className={result.passphrase === 'current' ? 'text-ok' : 'text-warn'}>{result.passphrase === 'current' ? t('backup.check.current') : t('backup.check.older')}</p>
      {untested ? (
        <p data-testid="backup-check-untested" className="text-warn">
          {t('backup.check.untested')}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {result.backups.map((b) => (
            <li key={b.scope} data-testid="backup-check-row" data-result={b.result} className={b.result === 'ok' ? 'text-ok' : b.result === 'damaged' ? 'text-danger' : 'text-warn'}>
              {nameOf(b.scope)}: {t(CHECK_RESULTS[b.result])}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type SendChange = () => Promise<KeyChangeResponse>;

/** Runs a change or a reset: the passphrase shown once until it is confirmed, then the new backups. */
function useReplacement(run: Run) {
  const actions = useBackupActions(useActiveWorkspaceId());
  const once = useShownOnce();
  const change = useRef<string | null>(null);
  const [backups, setBackups] = useState<KeyBackupResult[] | null>(null);
  const take = (r: KeyChangeResponse) => {
    if (r.passphrase !== null) {
      change.current = r.change;
      once.show(r.passphrase);
    } else setBackups(r.backups ?? []);
  };
  return {
    once,
    backups,
    start: (send: SendChange) => {
      setBackups(null);
      return run(async () => take(await send()));
    },
    confirm: async () => {
      const ok = await run(async () => {
        const r = await actions.confirmKey(change.current ?? undefined);
        setBackups(r.backups ?? []);
      });
      if (ok) once.close();
      return ok;
    },
  };
}

/** "Passphrase and key": check, change, and where the key is kept. Shown once the key is confirmed. */
export function KeySection({ status, run }: { status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  const storageName = useId();
  const [checked, setChecked] = useState<CheckPassphraseResponse | null>(null);
  const [changing, setChanging] = useState(false);
  const [moving, setMoving] = useState(false);
  const replacement = useReplacement(run);
  const key = status.key;
  if (!key.configured || !key.confirmed || !status.keyActions) return null;
  return (
    <>
      <SettingsSubheading>{t('backup.key.section')}</SettingsSubheading>
      <SettingRows testId="backup-key-settings">
        <SettingRow label={t('backup.check.label')} help={t('backup.check.help')}>
          <OnePassphrase
            testId="backup-check"
            inputTestId="backup-check-passphrase"
            submit={t('backup.check.run')}
            submitTestId="backup-check-run"
            onSend={(p) => {
              setChecked(null);
              return run(async () => setChecked(await actions.checkPassphrase(p)));
            }}
          />
          {checked ? <CheckResult result={checked} /> : null}
        </SettingRow>
        <SettingRow label={t('backup.key.change')} help={key.external ? t('backup.key.changeInFile') : t('backup.key.changeHelp')}>
          {key.external ? null : replacement.once.showing ? (
            <ShownOnce secret={replacement.once.secret} text={t('backup.key.storeNew')} onStored={replacement.confirm} />
          ) : changing ? (
            <NewPassphraseForm
              testId="backup-change"
              askCurrent
              submit={t('backup.key.change')}
              submitTestId="backup-change-send"
              onCancel={() => setChanging(false)}
              onSend={async (own, current) => {
                const ok = await replacement.start(() => actions.changeKey({ current, ...(own === undefined ? {} : { passphrase: own }) }));
                if (ok) setChanging(false);
                return ok;
              }}
            />
          ) : (
            <Button size="sm" data-testid="backup-change-open" onClick={() => setChanging(true)}>
              {t('backup.key.change')}
            </Button>
          )}
          {replacement.backups ? <NewBackups results={replacement.backups} /> : null}
        </SettingRow>
        {key.storageChoices.length > 0 ? (
          <SettingRow label={t('backup.storage.label')} help={t('backup.storage.help')} testId="backup-storage">
            <fieldset disabled={moving || !key.available} className="m-0 flex flex-col gap-1.5 border-0 p-0 text-[13px]">
              <legend className="sr-only">{t('backup.storage.label')}</legend>
              {key.storageChoices.map((s: KeyStorage) => (
                <label key={s} className="flex items-start gap-2">
                  <input
                    type="radio"
                    name={storageName}
                    data-testid={`backup-storage-${s}`}
                    checked={key.storage === s}
                    onChange={() => {
                      setMoving(true);
                      void run(() => actions.setKeyStorage(s)).then(() => setMoving(false));
                    }}
                  />
                  <span>
                    {t(STORAGE_NAMES[s])}
                    <span className="block text-xs text-muted">{t(STORAGE_HELP[s])}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          </SettingRow>
        ) : null}
      </SettingRows>
    </>
  );
}

/** "Reset the passphrase", in the block of destructive actions: without the old one, after a confirmation. */
export function KeyReset({ status, run }: { status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  const [open, setOpen] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const replacement = useReplacement(run);
  const key = status.key;
  if (!key.configured || !key.confirmed || !status.keyActions || key.external) return null;
  const close = () => {
    setOpen(false);
    setUnderstood(false);
  };
  return (
    <DangerAction testId="backup-reset-block" text={t('backup.reset.text')}>
      {replacement.once.showing ? (
        <ShownOnce secret={replacement.once.secret} text={t('backup.key.storeNew')} onStored={replacement.confirm} />
      ) : open ? (
        <NewPassphraseForm
          testId="backup-reset"
          submit={t('backup.reset.run')}
          submitTestId="backup-reset-send"
          disabled={!understood}
          onCancel={close}
          onSend={async (own) => {
            const ok = await replacement.start(() => actions.resetKey({ understood: true, ...(own === undefined ? {} : { passphrase: own }) }));
            if (ok) close();
            return ok;
          }}
        >
          <label className="flex items-start gap-2">
            <input type="checkbox" data-testid="backup-reset-understood" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            {t('backup.reset.understood')}
          </label>
        </NewPassphraseForm>
      ) : (
        <div>
          <Button size="sm" data-testid="backup-reset-open" onClick={() => setOpen(true)}>
            {t('backup.reset.run')}
          </Button>
        </div>
      )}
      {replacement.backups ? <NewBackups results={replacement.backups} /> : null}
    </DangerAction>
  );
}
