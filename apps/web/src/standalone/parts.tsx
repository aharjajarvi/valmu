// Parts of the note and meeting pages for standalone and linked items (task T-020; spec § 6 "Note /
// meeting page: folder path, type switch (note ↔ meeting), title, linked project with link and
// unlink, … 'turn into project'"): the link picker, the folder picker, "Turn into project", and the
// type icon of a note or meeting (spec UC30; T-046).
import { useNavigate } from '@tanstack/react-router';
import type { EntryEntity } from '@valmu/schema';
import { useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { folderOptions, useTree } from '../containers/data.ts';
import { ItemTypeIcon, itemPath } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { errorMessage, useLinkableItems } from '../meetings/parts.tsx';
import { fieldClass } from '../tasks/fields.tsx';
import { useStandaloneWrites } from './data.ts';

/** The icon of a note or a meeting (spec UC30, T-046); the type is its accessible name. */
export function EntryMarker({ entity, className }: { entity: EntryEntity; className?: string | undefined }) {
  return <ItemTypeIcon type={entity === 'meeting' ? 'meeting' : 'note'} className={className} />;
}

/**
 * The project or area an item is linked to (spec UC31 "linked project with link and unlink"): "Not
 * linked" stands the item alone. A note in the Inbox shows the Inbox as its current value.
 */
export function LinkSelect({
  value,
  inboxId,
  onChange,
  disabled = false,
  testId,
}: {
  value: string | null;
  inboxId?: string | null;
  onChange(containerId: string | null): void;
  disabled?: boolean;
  testId: string;
}) {
  const { t } = useI18n();
  const items = useLinkableItems();
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="text-muted">
        {t('notes.standalone.link')}
      </label>
      <select
        id={id}
        data-testid={testId}
        className={cn(fieldClass, 'max-w-64')}
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      >
        <option value="">{t('notes.standalone.none')}</option>
        {inboxId && value === inboxId ? <option value={inboxId}>{t('nav.inbox')}</option> : null}
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </select>
    </>
  );
}

/** The folder of a standalone item (spec UC30 "sits in one folder or at the top level, and can be moved at any time"). */
export function FolderSelect({ value, onChange, disabled = false, testId }: { value: string | null; onChange(folderId: string | null): void; disabled?: boolean; testId: string }) {
  const { t } = useI18n();
  const { tree } = useTree();
  const id = useId();
  return (
    <>
      <label htmlFor={id} className="text-muted">
        {t('notes.standalone.folder')}
      </label>
      <select
        id={id}
        data-testid={testId}
        className={cn(fieldClass, 'max-w-64')}
        value={value ?? ''}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      >
        <option value="">{t('tree.topLevel')}</option>
        {folderOptions(tree?.folders ?? []).map(({ folder, depth }) => (
          <option key={folder.id} value={folder.id}>
            {`${'  '.repeat(depth)}${folder.name}`}
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * "Turn into project" (spec UC31) on a standalone note or meeting, after a confirmation: a project in
 * the same folder named from the title, the item linked to it, its open action items as tasks. Then
 * the project opens. `current` reads the item's version just before the write (the text may have saved).
 */
export function TurnIntoProjectButton({ entity, id, current, onError }: { entity: EntryEntity; id: string; current(): Promise<number>; onError(text: string | null): void }) {
  const { t } = useI18n();
  const writes = useStandaloneWrites();
  const navigate = useNavigate();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setOpen(false);
    setBusy(true);
    onError(null);
    try {
      const { project } = await writes.turnIntoProject(entity, id, await current());
      await navigate({ to: itemPath(project) });
    } catch (err) {
      onError(t(errorMessage(err)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" data-testid="turn-into-project" aria-haspopup="dialog" disabled={busy} onClick={() => setOpen(true)}>
        {t('items.convert.button')}
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId} testId="turn-into-project-confirm" className="w-[min(480px,calc(100vw-32px))]">
        <div className="flex flex-col gap-3 p-4">
          <h2 id={titleId} className="font-bold">
            {t('items.convert.title')}
          </h2>
          <p className="text-[13px]">{t('items.convert.text')}</p>
          <div className="flex gap-2">
            <Button data-testid="turn-into-project-cancel" onClick={() => setOpen(false)}>
              {t('note.cancel')}
            </Button>
            <Button variant="primary" data-testid="turn-into-project-yes" onClick={() => void run()}>
              {t('items.convert.confirm')}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
