// Settings → Backups and Settings → Status (task T-029; T-047, `D-076`; spec § 6 "Backups & status").
// Backups starts with three status tiles: the backup encryption (set up, or not with "Set up"), where
// the backups are (another disk, or the disk of the data with "Choose folder") and the last backup (its
// time, or "Never", with "Back up now"). While a tile warns, Backups is marked in the section list
// (`useBackupWarning`). Then the backups and pre-update snapshots with date, size and verification
// result, the download of any backup, the backup and export folders (one Save), "Export every night"
// (saved at once), and the block of destructive actions: restore from a listed backup or from an
// uploaded file (a snapshot of the current state first, then verified).
// Status is its own section: app and schema version, database sizes, last backup, export and restore,
// invariants with "Check now", log folder. The row "last restore check" is not shown until that check
// exists (`D-050`). Backups are core (spec § 3.1); the backups of a workspace are its owner's.
import { msg } from '@valmu/i18n';
import type { ApiErrorCode, BackupFile, InstanceBackupStatus, JobResult, UploadResponse, WorkspaceBackupsResponse } from '@valmu/schema';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { DangerAction, DangerBlock, SavedNote, SaveRow, SettingRow, SettingRows, SettingsPage, SettingsSubheading, Switch } from '../settings/parts.tsx';
import { useActiveWorkspace, useActiveWorkspaceId } from '../workspace/active.ts';
import { workspacePath } from '../workspace/api.ts';
import { ERROR_MESSAGES, useErrorText } from '../workspace/errors.ts';
import { downloadBackup, useBackupActions, useInstanceStatus, useWorkspaceBackups } from './data.ts';

const inputClass =
  'min-h-[30px] min-w-0 flex-1 rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** The absolute folder paths the server accepts (`UpdateBackupSettingsRequest`); empty means none. */
const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/;

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

function useFormat() {
  const { language, formatDate, formatNumber } = useI18n();
  const time = new Intl.DateTimeFormat(language === 'fi' ? 'fi-FI' : 'en-GB', { hour: '2-digit', minute: '2-digit' });
  return {
    when: (iso: string) => `${formatDate(new Date(iso))} ${time.format(new Date(iso))}`,
    size: (bytes: number) => (bytes < 1024 * 1024 ? `${formatNumber(Math.max(1, Math.round(bytes / 1024)))} kB` : `${formatNumber(bytes / 1024 / 1024, { maximumFractionDigits: 1 })} MB`),
  };
}

/** The warnings of the three tiles. */
export interface BackupTiles {
  encryption: boolean;
  target: boolean;
  last: boolean;
}

/** Which tiles warn: the key is not usable; the backups are on the disk of the data; no backup yet, or the last one failed. */
export function backupTiles(status: InstanceBackupStatus | undefined, data: WorkspaceBackupsResponse | undefined): BackupTiles {
  const key = status?.key;
  return {
    encryption: key !== undefined && !(key.configured && key.confirmed && key.available),
    target: data?.warnings.includes('target-same-disk') ?? false,
    last: data !== undefined && !data.last.backup?.ok,
  };
}

/** The data of Backups: the instance status, and the backups of the active workspace for its owner. */
function useBackupData() {
  const workspace = useActiveWorkspace();
  const status = useInstanceStatus();
  const isOwner = workspace.role === 'owner';
  const backups = useWorkspaceBackups(workspace.id, isOwner);
  return { id: workspace.id, isOwner, status: status.data, data: isOwner ? backups.data : undefined };
}

/** Whether a tile of Backups warns (the mark of the section list). */
export function useBackupWarning(): boolean {
  const { status, data } = useBackupData();
  const tiles = backupTiles(status, data);
  return tiles.encryption || tiles.target || tiles.last;
}

/** The passphrase field: `type="password"`, no autofill and no autocomplete; its value stays in this component. */
function PassphraseField({ value, onChange, testId }: { value: string; onChange(v: string): void; testId: string }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <label htmlFor={id} className="text-xs text-muted">
        {t('backup.passphrase')}
      </label>
      <input
        id={id}
        data-testid={testId}
        type="password"
        autoComplete="off"
        spellCheck={false}
        className={`${inputClass} font-mono`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
}

const KEYSTORE_NAMES = {
  dpapi: msg('backup.keystore.dpapi'),
  'secret-file': msg('backup.keystore.secretFile'),
  libsecret: msg('backup.keystore.libsecret'),
  session: msg('backup.keystore.session'),
  memory: msg('backup.keystore.memory'),
} as const;

/** The content of the encryption tile: set up, show the passphrase once, unlock, or ready. */
function KeyPanel({ status, run }: { status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  // The passphrase shown once is kept out of React state: in a ref, written into the page as the text
  // of one node, and dropped from both when the dialog closes. React's state keeps old values in the
  // previous render tree, where a heap search still found the passphrase after the dialog closed.
  const shown = useRef<string | null>(null);
  const code = useRef<HTMLElement>(null);
  const [showing, setShowing] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const key = status.key;
  useEffect(() => {
    if (showing && code.current) code.current.textContent = shown.current;
  }, [showing]);
  if (showing) {
    const close = () => {
      if (code.current) code.current.textContent = '';
      shown.current = null;
      setShowing(false);
    };
    return (
      <div data-testid="backup-passphrase-once" className="flex flex-col gap-2 rounded-md border border-warn bg-surface p-3">
        <p className="font-semibold">{t('backup.key.shownOnce')}</p>
        <code ref={code} data-testid="backup-passphrase" className="select-all rounded bg-surface-2 px-2 py-1 font-mono text-base" />
        <p className="text-xs text-muted">{t('backup.key.storeIt')}</p>
        <div>
          {/* The confirmation is required: no backup is written before it (the server refuses with backup-key-unconfirmed). */}
          <Button variant="primary" size="sm" onClick={() => void run(() => actions.confirmKey()).then((ok) => ok && close())}>
            {t('backup.key.stored')}
          </Button>
        </div>
      </div>
    );
  }
  if (!key.configured || !key.confirmed) {
    return (
      <div data-testid="backup-key-missing" className="flex flex-col gap-2">
        <p>{key.configured ? t('backup.key.unconfirmed') : t('backup.key.none')}</p>
        <div>
          <Button
            variant="primary"
            size="sm"
            data-testid="backup-key-set-up"
            onClick={() =>
              void run(async () => {
                const r = await actions.setUpKey();
                if (r.passphrase) {
                  shown.current = r.passphrase;
                  setShowing(true);
                }
              })
            }
          >
            {key.configured ? t('backup.key.setUpAgain') : t('backup.key.setUp')}
          </Button>
        </div>
      </div>
    );
  }
  if (!key.available) {
    const unlock = (e: FormEvent) => {
      e.preventDefault();
      void run(() => actions.unlock(passphrase)).then((ok) => ok && setPassphrase(''));
    };
    return (
      <form onSubmit={unlock} data-testid="backup-key-locked" className="flex flex-col gap-2">
        <p>{t('backup.key.locked')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <PassphraseField value={passphrase} onChange={setPassphrase} testId="backup-unlock-passphrase" />
          <Button type="submit" size="sm" disabled={passphrase.trim() === ''}>
            {t('backup.key.unlock')}
          </Button>
        </div>
      </form>
    );
  }
  const keystore = t(KEYSTORE_NAMES[key.keystore]);
  return (
    <p data-testid="backup-key-ready" className="text-muted">
      {key.persistent ? t('backup.key.ready', { keystore }) : t('backup.key.readySession', { keystore })}
    </p>
  );
}

/** A warning text of the server's `BACKUP_WARNINGS`. */
function Warning({ code }: { code: string }) {
  const { t } = useI18n();
  return (
    <p role="status" data-testid="backup-warning" data-warning={code} className="text-xs text-warn">
      {code === 'target-same-disk' ? t('backup.warning.sameDisk') : code === 'key-not-kept' ? t('backup.warning.keyNotKept') : t('backup.warning.notConfirmed')}
    </p>
  );
}

function Tile({ testId, title, warning, children }: { testId: string; title: string; warning: boolean; children: ReactNode }) {
  const { t } = useI18n();
  return (
    <section
      data-testid={testId}
      data-state={warning ? 'warning' : 'ok'}
      aria-label={title}
      className={cn('flex min-w-0 flex-col gap-2 rounded-md border bg-surface p-3 text-[13px]', warning ? 'border-warn' : 'border-line')}
    >
      <h3 className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
        {title}
        <span data-testid="backup-tile-state" className={cn('normal-case tracking-normal', warning ? 'text-warn' : 'text-ok')}>
          {warning ? t('settings.backups.tileWarning') : t('settings.backups.tileOk')}
        </span>
      </h3>
      {children}
    </section>
  );
}

function JobLine({ label, job }: { label: string; job: JobResult | null }) {
  const { t } = useI18n();
  const f = useFormat();
  const reason = job?.error ? t(ERROR_MESSAGES[job.error as ApiErrorCode] ?? msg('workspace.error.internal')) : '';
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-muted">{label}</dt>
      <dd>
        {job === null ? (
          t('status.never')
        ) : job.ok ? (
          f.when(job.finishedAt)
        ) : (
          <span className="text-danger">{t('status.failed', { when: f.when(job.finishedAt), reason })}</span>
        )}
      </dd>
    </div>
  );
}

type FolderSaved = 'folders' | 'nightly' | null;

/**
 * The backup and export folders: one Save for the two text fields; "Export every night" saves at once.
 * The form is made anew with each version of the settings, so "Saved" is kept by the section.
 */
function FolderSettings({ data, run, backupInputId, saved, setSaved }: { data: WorkspaceBackupsResponse; run: Run; backupInputId: string; saved: FolderSaved; setSaved(s: FolderSaved): void }) {
  const { t } = useI18n();
  const actions = useBackupActions(useActiveWorkspaceId());
  const exportId = useId();
  const nightlyId = useId();
  const [backupDir, setBackupDir] = useState(data.settings.backupDir ?? '');
  const [exportDir, setExportDir] = useState(data.settings.exportDir ?? '');
  // The switch shows its new position while it is saved; the form is made anew with the next version.
  const [nightly, setNightly] = useState(data.settings.exportEnabled);
  const valid = [backupDir, exportDir].every((d) => d.trim() === '' || ABSOLUTE_PATH.test(d.trim()));
  const changed = backupDir.trim() !== (data.settings.backupDir ?? '') || exportDir.trim() !== (data.settings.exportDir ?? '');
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !changed) return;
    setSaved(null);
    void run(() =>
      actions.saveSettings({
        expectedVersion: data.settings.version,
        backupDir: backupDir.trim() === '' ? null : backupDir.trim(),
        exportDir: exportDir.trim() === '' ? null : exportDir.trim(),
      }),
    ).then((ok) => ok && setSaved('folders'));
  };
  return (
    <>
      <form onSubmit={save} data-testid="backup-folders" className="flex flex-col gap-3">
        <SettingRows>
          <SettingRow label={t('backup.target')} help={data.target.isDefault ? t('backup.targetDefault', { dir: data.target.dir }) : t('settings.backups.help.target')} htmlFor={backupInputId}>
            <input
              id={backupInputId}
              data-testid="backup-target"
              className={inputClass}
              placeholder={data.settings.backupDir ? '' : data.target.dir}
              value={backupDir}
              onChange={(e) => {
                setBackupDir(e.target.value);
                setSaved(null);
              }}
            />
          </SettingRow>
          <SettingRow label={t('export.folder')} help={t('settings.backups.help.export')} htmlFor={exportId}>
            <input
              id={exportId}
              data-testid="export-folder"
              className={inputClass}
              value={exportDir}
              onChange={(e) => {
                setExportDir(e.target.value);
                setSaved(null);
              }}
            />
            {data.exportTarget?.synced ? (
              <p role="alert" data-testid="export-synced" className="text-xs text-warn">
                {t('export.syncedWarning')}
              </p>
            ) : null}
          </SettingRow>
        </SettingRows>
        {!valid ? <p className="text-xs text-danger">{t('settings.backups.folderInvalid')}</p> : null}
        <SaveRow testId="backup-save-folders" label={t('backup.saveFolders')} enabled={valid && changed}>
          <SavedNote shown={saved === 'folders'} testId="backup-folders-saved" />
        </SaveRow>
      </form>
      <SettingRows>
        <SettingRow label={t('export.nightly')} help={t('settings.backups.help.nightly')} htmlFor={nightlyId}>
          <Switch
            id={nightlyId}
            testId="export-enabled"
            checked={nightly}
            onChange={(on) => {
              setSaved(null);
              setNightly(on);
              void run(() => actions.saveSettings({ expectedVersion: data.settings.version, exportEnabled: on })).then((ok) => {
                if (ok) setSaved('nightly');
                else setNightly(!on);
              });
            }}
          />
          <SavedNote shown={saved === 'nightly'} testId="export-enabled-saved" />
          <Button size="sm" data-testid="export-now" disabled={!data.settings.exportDir} onClick={() => void run(() => actions.exportNow())}>
            {t('export.now')}
          </Button>
        </SettingRow>
      </SettingRows>
    </>
  );
}

function verificationText(t: ReturnType<typeof useI18n>['t'], b: BackupFile): string {
  return b.verification ? t('backup.verified', { invariants: String(b.verification.invariants), rows: String(b.verification.rows) }) : t('backup.notVerified');
}

/** The confirmation of a restore: the passphrase when this install's key cannot read the file. */
function RestorePanel({ label, needsPassphrase, onRestore, onCancel }: { label: string; needsPassphrase: boolean; onRestore(passphrase: string | undefined): void; onCancel(): void }) {
  const { t } = useI18n();
  const [passphrase, setPassphrase] = useState('');
  return (
    <div data-testid="restore-panel" className="flex flex-col gap-2 rounded-md border border-warn bg-surface p-3 text-[13px]">
      <p className="font-semibold">{t('backup.restoreConfirm', { backup: label })}</p>
      <p className="text-muted">{t('backup.restoreExplain')}</p>
      {needsPassphrase ? <PassphraseField value={passphrase} onChange={setPassphrase} testId="restore-passphrase" /> : null}
      <div className="flex gap-2">
        <Button variant="primary" size="sm" data-testid="restore-confirm" disabled={needsPassphrase && passphrase.trim() === ''} onClick={() => onRestore(needsPassphrase ? passphrase : undefined)}>
          {t('backup.restore')}
        </Button>
        <Button size="sm" autoFocus onClick={onCancel}>
          {t('backup.cancel')}
        </Button>
      </div>
    </div>
  );
}

function BackupList({ data, run }: { data: WorkspaceBackupsResponse; run: Run }) {
  const { t } = useI18n();
  const f = useFormat();
  const id = useActiveWorkspaceId();
  return (
    <>
      <ul data-testid="backup-list" className="m-0 flex list-none flex-col rounded-md border border-line bg-surface p-0 px-2 text-[13px]">
        {data.backups.length === 0 ? <li className="py-2 text-muted">{t('backup.none')}</li> : null}
        {data.backups.map((b) => (
          <li key={b.name} data-testid="backup-row" data-backup-name={b.name} className="flex flex-wrap items-center gap-2 border-b border-line py-1.5 last:border-b-0">
            <span className="min-w-[9rem]">{f.when(b.createdAt)}</span>
            <span className="text-muted">{f.size(b.size)}</span>
            <span data-testid="backup-verification" className={b.verification ? 'flex-1 text-ok' : 'flex-1 text-warn'}>
              {verificationText(t, b)}
            </span>
            <Button size="sm" aria-label={t('backup.downloadOne', { when: f.when(b.createdAt) })} onClick={() => void run(() => downloadBackup(workspacePath(id, `/backups/${b.name}`), b.name))}>
              {t('backup.download')}
            </Button>
          </li>
        ))}
      </ul>
      {data.snapshots.length > 0 ? (
        <>
          <SettingsSubheading>{t('backup.snapshots')}</SettingsSubheading>
          <ul data-testid="snapshot-list" className="m-0 flex list-none flex-col rounded-md border border-line bg-surface p-0 px-2 text-[13px]">
            {data.snapshots.map((s) => (
              <li key={s.name} data-testid="snapshot-row" className="flex flex-wrap gap-2 border-b border-line py-1.5 last:border-b-0">
                <span className="min-w-[9rem]">{f.when(s.createdAt)}</span>
                <span className="text-muted">{f.size(s.size)}</span>
                <span className="text-muted">{s.kind === 'pre-update' ? t('backup.snapshotUpdate') : t('backup.snapshotRestore')}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

/** Restore a listed backup: choose it, then the same confirmation as an uploaded file. */
function ListedRestore({ data, status, run }: { data: WorkspaceBackupsResponse; status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const f = useFormat();
  const id = useActiveWorkspaceId();
  const actions = useBackupActions(id);
  const selectId = useId();
  const [chosen, setChosen] = useState('');
  const [restoring, setRestoring] = useState<BackupFile | null>(null);
  const name = chosen || data.backups[0]?.name || '';
  const backup = data.backups.find((b) => b.name === name);
  if (data.backups.length === 0) return <p className="text-[13px] text-muted">{t('backup.none')}</p>;
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="text-muted">
          {t('settings.backups.restoreChoose')}
        </label>
        <select id={selectId} data-testid="restore-select" className={cn(inputClass, 'flex-none')} value={name} onChange={(e) => setChosen(e.target.value)}>
          {data.backups.map((b) => (
            <option key={b.name} value={b.name}>
              {f.when(b.createdAt)}
            </option>
          ))}
        </select>
        <Button size="sm" data-testid="restore-open" disabled={data.busy || !backup} onClick={() => setRestoring(backup ?? null)}>
          {t('backup.restore')}
        </Button>
      </div>
      {restoring ? (
        <RestorePanel
          label={f.when(restoring.createdAt)}
          needsPassphrase={!(restoring.ownKey && status.key.available)}
          onCancel={() => setRestoring(null)}
          onRestore={(passphrase) =>
            void run(() => actions.restore({ workspaceId: id, file: restoring.name, ...(passphrase ? { passphrase } : {}) })).then((ok) => ok && setRestoring(null))
          }
        />
      ) : null}
    </div>
  );
}

/** "Restore from a file": upload, read its header, then the same confirmation as a listed backup. */
function UploadRestore({ status, run }: { status: InstanceBackupStatus; run: Run }) {
  const { t } = useI18n();
  const f = useFormat();
  const id = useActiveWorkspaceId();
  const actions = useBackupActions(id);
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<UploadResponse['upload'] | null>(null);
  const pick = () => {
    const file = input.current?.files?.[0];
    if (!file) return;
    void run(async () => setUpload((await actions.upload(file)).upload)).finally(() => {
      if (input.current) input.current.value = '';
    });
  };
  const fits = upload !== null && (upload.kind === 'instance' || upload.workspaceId === id);
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <label htmlFor={inputId} className="text-muted">
        {t('backup.uploadLabel')}
      </label>
      <input id={inputId} ref={input} data-testid="backup-upload" type="file" accept=".vbak" onChange={pick} />
      {upload && !fits ? (
        <p role="alert" className="text-danger">
          {t('backup.uploadOtherWorkspace')}
        </p>
      ) : null}
      {upload && fits ? (
        <RestorePanel
          label={
            upload.kind === 'instance'
              ? t('backup.uploadedInstance', { when: upload.createdAt ? f.when(upload.createdAt) : '' })
              : t('backup.uploadedWorkspace', { when: upload.createdAt ? f.when(upload.createdAt) : '' })
          }
          needsPassphrase={!(upload.ownKey && status.key.available)}
          onCancel={() => setUpload(null)}
          onRestore={(passphrase) =>
            void run(() => actions.restore({ ...(upload.kind === 'workspace' ? { workspaceId: id } : {}), upload: upload.id, ...(passphrase ? { passphrase } : {}) })).then(
              (ok) => ok && setUpload(null),
            )
          }
        />
      ) : null}
    </div>
  );
}

/** Runs an action of the section; its error or notice is shown at the top. */
function useRun() {
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const run: Run = async (action) => {
    setError(null);
    setNotice(null);
    try {
      await action();
      return true;
    } catch (err) {
      setError(err);
      return false;
    }
  };
  return { run, error, notice, setNotice };
}

function Messages({ error, notice }: { error: unknown; notice: string | null }) {
  const errorText = useErrorText();
  return (
    <>
      {error ? (
        <p role="alert" data-testid="backup-error" className="text-[13px] text-danger">
          {errorText(error)}
        </p>
      ) : null}
      {notice ? (
        <p role="status" data-testid="backup-notice" className="text-[13px] text-ok">
          {notice}
        </p>
      ) : null}
    </>
  );
}

export function BackupSettings() {
  const { t } = useI18n();
  const f = useFormat();
  const backupInputId = useId();
  const { id, isOwner, status: s, data } = useBackupData();
  const actions = useBackupActions(id);
  const { run, error, notice, setNotice } = useRun();
  const [folderSaved, setFolderSaved] = useState<FolderSaved>(null);
  const tiles = backupTiles(s, data);
  const warnings = [...new Set([...(s?.warnings ?? []), ...(data?.warnings ?? [])])];
  const canBackUp = !!s && s.key.available && s.key.confirmed;
  const last = data?.last.backup ?? null;
  return (
    <SettingsPage id="backups" testId="settings-backups">
      <Messages error={error} notice={notice} />
      <div data-testid="backup-tiles" className="grid gap-3 md:grid-cols-3">
        {s ? (
          <Tile testId="backup-tile-encryption" title={t('settings.backups.tile.encryption')} warning={tiles.encryption}>
            <KeyPanel status={s} run={run} />
            {warnings
              .filter((w) => w !== 'target-same-disk')
              .map((w) => (
                <Warning key={w} code={w} />
              ))}
          </Tile>
        ) : null}
        {data ? (
          <Tile testId="backup-tile-target" title={t('settings.backups.tile.target')} warning={tiles.target}>
            <p data-testid="backup-target-state">{tiles.target ? t('settings.backups.target.sameDisk') : t('settings.backups.target.otherDisk')}</p>
            <p className="break-all font-mono text-xs text-muted">{data.target.dir}</p>
            {tiles.target ? <Warning code="target-same-disk" /> : null}
            {tiles.target ? (
              <div>
                <Button size="sm" variant="primary" data-testid="backup-choose-folder" onClick={() => document.getElementById(backupInputId)?.focus()}>
                  {t('settings.backups.chooseFolder')}
                </Button>
              </div>
            ) : null}
          </Tile>
        ) : null}
        {data && s ? (
          <Tile testId="backup-tile-last" title={t('settings.backups.tile.last')} warning={tiles.last}>
            <p data-testid="backup-last">
              {last === null ? t('settings.backups.never') : last.ok ? f.when(last.finishedAt) : t('status.failed', { when: f.when(last.finishedAt), reason: '' })}
            </p>
            <div>
              <Button
                variant="primary"
                size="sm"
                data-testid="backup-now"
                disabled={!canBackUp || data.busy}
                onClick={() => void run(async () => setNotice(t('backup.done', { name: (await actions.backUp(id)).backup.name })))}
              >
                {t('backup.now')}
              </Button>
            </div>
          </Tile>
        ) : null}
      </div>
      {!isOwner ? <p className="text-[13px] text-muted">{t('backup.ownerOnly')}</p> : null}
      {data && s ? (
        <>
          <div>
            <Button
              size="sm"
              data-testid="backup-instance-now"
              disabled={!canBackUp}
              onClick={() => void run(async () => setNotice(t('backup.done', { name: (await actions.backUp('instance')).backup.name })))}
            >
              {t('backup.instanceNow')}
            </Button>
          </div>
          <SettingsSubheading>{t('backup.listTitle')}</SettingsSubheading>
          <BackupList data={data} run={run} />
          <SettingsSubheading>{t('backup.foldersTitle')}</SettingsSubheading>
          <FolderSettings key={data.settings.version} data={data} run={run} backupInputId={backupInputId} saved={folderSaved} setSaved={setFolderSaved} />
          {s.restartRequired ? (
            <p role="status" className="text-[13px] text-warn">
              {t('backup.restartRequired')}
            </p>
          ) : null}
          <DangerBlock>
            <DangerAction testId="restore-block" text={t('settings.backups.restoreText')}>
              <ListedRestore data={data} status={s} run={run} />
              <UploadRestore status={s} run={run} />
            </DangerAction>
          </DangerBlock>
        </>
      ) : null}
    </SettingsPage>
  );
}

/** Settings → Status. */
export function StatusSettings() {
  const { t } = useI18n();
  const f = useFormat();
  const { status, data } = useBackupData();
  const own = useActiveWorkspaceId();
  const actions = useBackupActions(own);
  const { run, error } = useRun();
  return (
    <SettingsPage id="status" testId="settings-status">
      <Messages error={error} notice={null} />
      {status ? (
        <dl data-testid="backup-status" className="m-0 grid gap-1.5 rounded-md border border-line bg-surface p-3 text-[13px]">
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">{t('status.app')}</dt>
            <dd data-testid="status-app-version">
              {t('status.appVersion', { version: status.app.version, instance: String(status.schemaVersion.instance), workspace: String(status.schemaVersion.workspace) })}
            </dd>
          </div>
          {status.databases.map((d) => (
            <div key={d.id} className="flex flex-wrap gap-x-2" data-testid="status-database" data-database={d.id}>
              <dt className="text-muted">{d.id === 'instance' ? t('status.instanceDatabase') : d.id === own ? t('status.thisWorkspace') : t('status.otherWorkspace')}</dt>
              <dd>
                {f.size(d.size)}
                {d.state === 'read-only' ? <span className="ml-2 text-warn">{t('status.readOnly', { step: d.failedStep ?? '' })}</span> : null}
                {d.state === 'missing' ? <span className="ml-2 text-danger">{t('status.missing')}</span> : null}
              </dd>
            </div>
          ))}
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">{t('status.keystore')}</dt>
            <dd data-testid="status-keystore">{t(KEYSTORE_NAMES[status.key.keystore])}</dd>
          </div>
          <JobLine label={t('status.lastBackup')} job={data?.last.backup ?? null} />
          <JobLine label={t('status.lastExport')} job={data?.last.export ?? null} />
          <JobLine label={t('status.lastRestore')} job={data?.last.restore ?? null} />
          <div className="flex flex-wrap items-center gap-x-2">
            <dt className="text-muted">{t('status.invariants')}</dt>
            <dd data-testid="status-invariants" className={status.invariants.ok ? '' : 'text-danger'}>
              {status.invariants.ok
                ? t('status.invariantsOk', { when: f.when(status.invariants.checkedAt), count: String(status.invariants.checked) })
                : t('status.invariantsFailed', { when: f.when(status.invariants.checkedAt), count: String(status.invariants.checked) })}
            </dd>
            <Button size="sm" data-testid="status-check-now" onClick={() => void run(() => actions.checkInvariants())}>
              {t('status.checkNow')}
            </Button>
          </div>
          <div className="flex flex-wrap gap-x-2">
            <dt className="text-muted">{t('status.logFolder')}</dt>
            <dd data-testid="status-log-folder" className="break-all font-mono text-xs">
              {status.logDir}
            </dd>
          </div>
          {status.restartRequired ? (
            <p role="status" className="text-warn">
              {t('backup.restartRequired')}
            </p>
          ) : null}
        </dl>
      ) : null}
    </SettingsPage>
  );
}
