// The Files tab of a project or area page (task T-016 O4; spec § 6 Project "Tabs: … Files", Area
// "Like Project"): every attachment of the item and of its live notes, log entries, tasks and
// meetings, newest first, with its name, size, where it is attached and how it is kept (a copy, or a
// reference to a file root). A file is downloaded; a reference is opened with the operating system
// (local mode); either goes to the trash. "Add file" attaches copies to the item itself, "Add
// reference" a file of a file root. The file roots of this machine are set in Settings → File folders
// (T-047); the tab links there.
import { EmptyState } from '../components/EmptyState.tsx';
import { Link, useNavigate } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import type { ContainerItem, FileListItem } from '@valmu/schema';
import { useId, useRef, useState } from 'react';
import { ExternalLink, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { useTargetName } from '../editor/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { notePath } from '../notes/labels.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';
import { useAttachmentWrites, useFileRoots, useFiles } from './data.ts';
import { settingsPath } from '../settings/sections.ts';
import { failureKey } from './errors.ts';

/** Bytes as B, kB or MB in the UI language. */
export function useFileSize(): (bytes: number) => string {
  const { t, formatNumber } = useI18n();
  return (bytes) => {
    if (bytes < 1024) return t('files.size.bytes', { size: formatNumber(bytes) });
    if (bytes < 1024 * 1024) return t('files.size.kb', { size: formatNumber(bytes / 1024, { maximumFractionDigits: 1 }) });
    return t('files.size.mb', { size: formatNumber(bytes / (1024 * 1024), { maximumFractionDigits: 1 }) });
  };
}

/** A request of a row's button. */
type Work = () => Promise<unknown>;

function Row({ item, container, onError }: { item: FileListItem; container: ContainerItem; onError(key: MessageKey): void }) {
  const { t } = useI18n();
  const writes = useAttachmentWrites();
  const navigate = useNavigate();
  const tasks = useTaskEditor();
  const name = useTargetName();
  const size = useFileSize();
  const a = item.attachment;
  const owner = a.owner;
  const ownerName =
    owner.entity === 'container'
      ? t('files.owner.item')
      : owner.entity === 'note'
        ? name({ title: item.ownerTitle, noteType: item.noteType, date: item.ownerDate })
        : (item.ownerTitle ?? '');
  const openOwner = () => {
    if (owner.entity === 'task') tasks.openEdit(owner.id);
    else if (owner.entity === 'note') void navigate({ to: notePath({ id: owner.id, type: item.noteType ?? 'note', date: item.ownerDate }) });
    else if (owner.entity === 'meeting') void navigate({ to: `/meetings/${encodeURIComponent(owner.id)}` });
  };
  const run = (work: Work, fallback: MessageKey) => () => {
    void work().catch((err: unknown) => onError(failureKey(err, fallback)));
  };
  const live = container.deletedAt === null;
  return (
    <li
      data-testid="file-row"
      data-attachment-id={a.id}
      data-storage={a.storage}
      data-state={a.state}
      data-owner={owner.entity}
      className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-1 py-1.5 text-[13px]"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <button
          type="button"
          data-testid="file-download"
          className="truncate text-left font-medium text-accent underline disabled:text-muted disabled:no-underline"
          disabled={a.state !== 'ok'}
          onClick={run(() => writes.download(a), msg('attachment.error.download'))}
        >
          {a.filename}
        </button>
        <span data-testid="file-meta" className="text-xs text-muted">
          {size(a.size)}
          {' · '}
          {a.storage === 'copy' ? t('files.storage.copy') : t('files.storage.reference', { root: a.fileRoot ?? '', path: a.path ?? '' })}
          {a.state !== 'ok' ? ` · ${a.state === 'outside' ? t('files.state.outside') : t('files.state.missing')}` : ''}
        </span>
      </span>
      <span className="text-xs text-muted">
        {owner.entity === 'container' ? (
          <span data-testid="file-owner">{ownerName}</span>
        ) : (
          <button type="button" data-testid="file-owner" className="text-fg hover:underline" onClick={openOwner}>
            {ownerName}
          </button>
        )}
      </span>
      {a.storage === 'reference' && live ? (
        <IconButton
          icon={ExternalLink}
          data-testid="file-open"
          label={t('icon.file.open', { name: a.filename })}
          disabled={a.state !== 'ok'}
          onClick={run(() => writes.open(a), msg('attachment.error.open'))}
        />
      ) : null}
      {live ? (
        <IconButton icon={Trash2} data-testid="file-trash" label={t('icon.file.trash', { name: a.filename })} onClick={run(() => writes.remove(a), msg('attachment.error.trash'))} />
      ) : null}
    </li>
  );
}

function AddReference({ item, onError, onDone }: { item: ContainerItem; onError(key: MessageKey): void; onDone(): void }) {
  const { t } = useI18n();
  const ids = { root: useId(), path: useId() };
  const { roots } = useFileRoots();
  const writes = useAttachmentWrites();
  const [root, setRoot] = useState('');
  const [path, setPath] = useState('');
  const chosen = root || roots?.[0]?.name || '';
  if (roots && roots.length === 0) return <p className="text-[13px] text-muted">{t('files.reference.noRoots')}</p>;
  return (
    <form
      data-testid="file-reference-form"
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!chosen || path.trim() === '') return;
        void writes
          .reference({ entity: 'container', id: item.id }, chosen, path.trim())
          .then(() => {
            setPath('');
            onDone();
          })
          .catch((err: unknown) => onError(failureKey(err, msg('attachment.error.reference'))));
      }}
    >
      <span className="flex flex-col gap-0.5">
        <label htmlFor={ids.root} className="text-xs text-muted">
          {t('files.reference.root')}
        </label>
        <select id={ids.root} data-testid="file-reference-root" className={fieldClass} value={chosen} onChange={(e) => setRoot(e.target.value)}>
          {(roots ?? []).map((r) => (
            <option key={r.name} value={r.name}>
              {r.name}
            </option>
          ))}
        </select>
      </span>
      <span className="flex min-w-[16rem] flex-1 flex-col gap-0.5">
        <label htmlFor={ids.path} className="text-xs text-muted">
          {t('files.reference.path')}
        </label>
        <input id={ids.path} data-testid="file-reference-path" className={fieldClass} value={path} onChange={(e) => setPath(e.target.value)} />
      </span>
      <Button type="submit" size="sm" variant="primary" data-testid="file-reference-save">
        {t('files.reference.save')}
      </Button>
    </form>
  );
}

export function FilesTab({ item }: { item: ContainerItem }) {
  const { t } = useI18n();
  const { files, isError } = useFiles(item.id);
  const writes = useAttachmentWrites();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [referencing, setReferencing] = useState(false);
  const live = item.deletedAt === null;

  const upload = async (list: File[]) => {
    setError(null);
    setNotice(null);
    try {
      for (const file of list) await writes.upload({ entity: 'container', id: item.id }, file);
      setNotice(t('attachment.uploaded', { count: list.length }));
    } catch (err) {
      setError(failureKey(err, msg('attachment.error.upload')));
    }
  };

  return (
    <div data-testid="files-tab" className="flex flex-col gap-3">
      {live ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" data-testid="files-add" onClick={() => input.current?.click()}>
            {t('files.add')}
          </Button>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            data-testid="files-add-input"
            aria-label={t('files.add')}
            onChange={(e) => {
              const list = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              void upload(list);
            }}
          />
          <Button size="sm" data-testid="files-add-reference" aria-pressed={referencing} onClick={() => setReferencing(!referencing)}>
            {t('files.addReference')}
          </Button>
        </div>
      ) : null}
      {referencing && live ? <AddReference item={item} onError={setError} onDone={() => setReferencing(false)} /> : null}
      {notice ? (
        <p role="status" data-testid="files-notice" className="text-[13px] text-muted">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="files-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      {isError ? <p className="text-sm text-danger">{t('files.error.load')}</p> : null}
      {files && files.length === 0 ? (
        <EmptyState
          testId="files-empty"
          level={3}
          heading={t('empty.tabFiles.heading')}
          text={t('empty.tabFiles.text')}
          action={
            live ? (
              <Button size="sm" data-testid="empty-files-add" onClick={() => input.current?.click()}>
                {t('files.add')}
              </Button>
            ) : undefined
          }
        />
      ) : null}
      {files && files.length > 0 ? (
        <ul data-testid="files-list" className={cn('flex flex-col')} aria-label={t('files.list')}>
          {files.map((f) => (
            <Row key={f.attachment.id} item={f} container={item} onError={setError} />
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted">
        <Link to={settingsPath('folders')} data-testid="files-roots-settings" className="text-accent hover:underline">
          {t('settings.folders.link')}
        </Link>
      </p>
    </div>
  );
}
