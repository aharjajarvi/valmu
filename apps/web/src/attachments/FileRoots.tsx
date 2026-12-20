// The file roots of the active workspace on this machine (task T-016 O3; spec § 3.1 "per-machine
// settings: file roots", § 3.2 "the root's actual location is set per machine, so references survive
// a move from `C:\Users\…\OneDrive` to `/mnt/onedrive`"). Every member sees them; the owner sets and
// removes them. A reference names the root, so changing a root's folder moves every reference with it.
// T-047 (`D-076`): the section Settings → File folders (group "This installation"); it was a part of
// a project's Files tab.
import { type MessageKey, msg } from '@valmu/i18n';
import { useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { SettingsPage } from '../settings/parts.tsx';
import { fieldClass } from '../tasks/fields.tsx';
import { useActiveWorkspace } from '../workspace/active.ts';
import { useAttachmentWrites, useFileRoots } from './data.ts';
import { failureKey } from './errors.ts';

export function FileRoots() {
  const { t } = useI18n();
  const ids = { name: useId(), path: useId() };
  const { roots } = useFileRoots();
  const writes = useAttachmentWrites();
  const owner = useActiveWorkspace().role === 'owner';
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const save = (rootName: string, rootPath: string) => {
    setError(null);
    void writes
      .setRoot(rootName, rootPath)
      .then(() => {
        setName('');
        setPath('');
      })
      .catch((err: unknown) => setError(failureKey(err, msg('files.roots.error'))));
  };
  return (
    <SettingsPage id="folders" testId="file-roots" intro={t('files.roots.intro')}>
      <div className="flex flex-col gap-3">
        {roots && roots.length === 0 ? <p className="text-[13px] text-muted">{t('files.roots.none')}</p> : null}
        <ul className="m-0 flex list-none flex-col rounded-md border border-line bg-surface p-0 px-2 empty:hidden">
          {(roots ?? []).map((r) => (
            <li key={r.name} data-testid="file-root" data-name={r.name} data-exists={r.exists} className="flex min-h-9 flex-wrap items-center gap-2 border-b border-line py-1 text-[13px] last:border-b-0">
              <span className="font-semibold">{r.name}</span>
              <span className="min-w-0 flex-1 truncate text-muted">{r.path}</span>
              {r.exists ? null : <span className="text-xs text-danger">{t('files.roots.missingFolder')}</span>}
              {owner ? (
                <Button size="sm" variant="ghost" data-testid="file-root-remove" onClick={() => void writes.removeRoot(r.name).catch((err: unknown) => setError(failureKey(err, msg('files.roots.error'))))}>
                  {t('files.roots.remove')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {owner ? (
          <form
            data-testid="file-root-form"
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() !== '' && path.trim() !== '') save(name.trim(), path.trim());
            }}
          >
            <span className="flex flex-col gap-0.5">
              <label htmlFor={ids.name} className="text-xs text-muted">
                {t('files.roots.name')}
              </label>
              <input id={ids.name} data-testid="file-root-name" className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
            </span>
            <span className="flex min-w-[16rem] flex-1 flex-col gap-0.5">
              <label htmlFor={ids.path} className="text-xs text-muted">
                {t('files.roots.path')}
              </label>
              <input id={ids.path} data-testid="file-root-path" className={fieldClass} value={path} onChange={(e) => setPath(e.target.value)} />
            </span>
            <Button type="submit" size="sm" data-testid="file-root-save">
              {t('files.roots.save')}
            </Button>
          </form>
        ) : null}
        {error ? (
          <p role="alert" data-testid="file-roots-error" className="text-[13px] text-danger">
            {t(error)}
          </p>
        ) : null}
      </div>
    </SettingsPage>
  );
}
