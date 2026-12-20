// Settings → Tags (task T-019; spec UC24 "Settings has rename, recolour, merge two tags, and delete
// (removes the label, not the items)", § 6 Settings "tags (rename, merge)"). Tags are core: the
// section is always shown. A tag's colour is its light variant and must meet 4.5:1 in the light theme
// as it is; the dark variant is derived, like a workspace accent (spec § 6.2).
// T-047 (`D-076`): a row shows the chip, its count, an edit button (name and colour, in a dialog) and
// a "more" menu with merge and delete; a new tag is made in a dialog.
import { DEFAULT_TAG_COLOUR, type Tag, TagColour } from '@valmu/schema';
import { Plus } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useRowWrites } from '../lib/row-writes.ts';
import { DialogButtons, FormDialog, ListRow, ListRows, SettingsPage } from '../settings/parts.tsx';
import { accentStyle, checkAccent, safeColour } from '../theme/accent.ts';
import { useTheme } from '../theme/theme.tsx';
import { ACCENT_SUGGESTIONS } from '../theme/tokens.ts';
import { tagErrorMessage, useTags, useTagWrites } from './data.ts';
import { TagChip } from './TagParts.tsx';

const inputClass =
  'min-h-[30px] min-w-0 rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** Whether a tag colour is accepted: `#rrggbb` that meets 4.5:1 on every surface in the light theme. */
export function tagColourAccepted(value: string): boolean {
  return TagColour.safeParse(value).success && checkAccent(value).ok;
}

/** The colour field: the suggested colours as buttons, and the value as text; a colour below 4.5:1 is refused. */
function ColourField({ value, onChange, testId }: { value: string; onChange(v: string): void; testId: string }) {
  const { t } = useI18n();
  const theme = useTheme();
  const id = useId();
  const valid = TagColour.safeParse(value).success;
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-testid={testId}>
      <label htmlFor={id} className="text-xs font-semibold text-muted">
        {t('tag.settings.colour')}
      </label>
      <input id={id} data-testid={`${testId}-text`} className={`${inputClass} w-24 font-mono`} maxLength={7} value={value} onChange={(e) => onChange(e.target.value.trim())} />
      {ACCENT_SUGGESTIONS.map((colour) => (
        <button
          key={colour}
          type="button"
          aria-label={t('tag.settings.suggestion', { colour: colour.toLowerCase() })}
          className="h-6 w-6 rounded-full border border-line bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-fg"
          style={accentStyle(colour, theme)}
          onClick={() => onChange(colour.toLowerCase())}
        />
      ))}
      {valid && !checkAccent(value).ok ? (
        <span role="alert" data-testid={`${testId}-refused`} className="text-xs text-danger">
          {t('tag.settings.colourRefused')}
        </span>
      ) : null}
      {!valid ? (
        <span role="alert" className="text-xs text-danger">
          {t('tag.settings.colourInvalid')}
        </span>
      ) : null}
      {valid ? <span aria-hidden="true" className="h-4 w-8 rounded border border-line bg-accent" style={accentStyle(safeColour(value), theme)} /> : null}
    </span>
  );
}

/** Runs a tag write and reports whether it succeeded. */
type Run = (action: () => Promise<unknown>) => Promise<boolean>;

type Mode = 'view' | 'edit' | 'merge';

/** A write of one row's form, given the tag's ID and the version the form started from. */
type TagWriteAt = (at: Pick<Tag, 'id' | 'version'>) => Promise<Tag>;

function TagRow({ tag, others, run }: { tag: Tag; others: Tag[]; run: Run }) {
  const { t } = useI18n();
  const writes = useTagWrites();
  const nameId = useId();
  const mergeId = useId();
  const [mode, setMode] = useState<Mode>('view');
  const [name, setName] = useState(tag.name);
  const [colour, setColour] = useState(tag.colour);
  const [into, setInto] = useState(others[0]?.id ?? '');
  // The name and colour the edit form opened with: only what the user changed is sent, so a refetch
  // that arrives while the form is open does not make an unchanged value look changed.
  const [openedWith, setOpenedWith] = useState({ name: tag.name, colour: tag.colour });
  // The row is keyed by the tag's ID alone, so a refetch of the list (after this row's own save, or
  // a change in another tab) keeps an open form and what was typed in it; a key with the version
  // remounted the row and closed a form opened just after a save (T-018 F2). Each form starts from
  // the tag as it is when it opens, and its write sends that version, or the newer one of this row's
  // own last write: the writes of the row are chained (`useRowWrites`), so a form opened before the
  // answer to the previous save has arrived is sent after it, with its version. A change made
  // elsewhere meanwhile is still refused as a conflict.
  const rowWrites = useRowWrites();
  const [base, setBase] = useState(tag.version);
  // Which form is open: a write closes its own form when it succeeds, never a form opened after it
  // was sent (CI run 43630581068: a form opened before the previous answer arrived was closed by it).
  const opened = useRef(0);
  const openForm = (next: Mode) => {
    opened.current++;
    setName(tag.name);
    setColour(tag.colour);
    setOpenedWith({ name: tag.name, colour: tag.colour });
    setInto(others.some((o) => o.id === into) ? into : (others[0]?.id ?? ''));
    setBase(rowWrites.version(tag.id, tag.version));
    setMode(next);
  };
  const close = () => {
    opened.current++;
    setMode('view');
  };
  const write = (action: TagWriteAt) => {
    const form = opened.current;
    void run(() => rowWrites.write(tag.id, base, (version) => action({ id: tag.id, version }))).then((ok) => {
      if (ok && opened.current === form) close();
    });
  };
  const saveEdit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === '' || !tagColourAccepted(colour)) return;
    const patch: { name?: string; colour?: string } = {};
    if (name !== openedWith.name) patch.name = name;
    if (colour !== openedWith.colour) patch.colour = colour;
    if (Object.keys(patch).length === 0) return close();
    write((at) => writes.update(at, patch));
  };
  return (
    <ListRow
      testId="tag-row"
      data={{ 'tag-id': tag.id }}
      name={<TagChip tag={tag} testId="tag-row-chip" />}
      count={<span data-testid="tag-row-uses">{t('tag.settings.uses', { count: tag.uses })}</span>}
      editLabel={t('settings.tags.edit', { name: tag.name })}
      editTestId="tag-edit"
      onEdit={() => openForm('edit')}
      moreLabel={t('settings.tags.more', { name: tag.name })}
      moreTestId="tag-more"
      entries={[
        { id: 'merge', label: t('tag.settings.merge'), testId: 'tag-merge', disabled: others.length === 0, onSelect: () => openForm('merge') },
        {
          id: 'delete',
          label: t('tag.settings.delete'),
          testId: 'tag-delete',
          onSelect: () => void run(() => rowWrites.write(tag.id, tag.version, (version) => writes.remove({ id: tag.id, version }))),
        },
      ]}
    >
      <FormDialog open={mode === 'edit'} onClose={close} title={t('settings.tags.editTitle', { name: tag.name })} testId="tag-edit-dialog">
        <form className="flex flex-col gap-3" data-testid="tag-edit-form" onSubmit={saveEdit}>
          <div className="flex flex-col gap-1">
            <label htmlFor={nameId} className="text-xs font-semibold text-muted">
              {t('tag.settings.name')}
            </label>
            <input id={nameId} data-testid="tag-rename-name" className={inputClass} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <ColourField value={colour} onChange={setColour} testId="tag-colour" />
          <DialogButtons onCancel={close} submitLabel={t('tag.settings.save')} submitTestId="tag-edit-save" disabled={name.trim() === '' || !tagColourAccepted(colour)} />
        </form>
      </FormDialog>
      <FormDialog open={mode === 'merge'} onClose={close} title={t('settings.tags.mergeTitle', { name: tag.name })} testId="tag-merge-dialog">
        <form
          className="flex flex-col gap-3"
          data-testid="tag-merge-form"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (into !== '') write((at) => writes.merge(at, into));
          }}
        >
          <p className="text-[13px] text-muted">{t('settings.tags.mergeText')}</p>
          <div className="flex flex-col gap-1">
            <label htmlFor={mergeId} className="text-xs font-semibold text-muted">
              {t('tag.settings.mergeInto')}
            </label>
            <select id={mergeId} data-testid="tag-merge-into" className={inputClass} value={into} onChange={(e) => setInto(e.target.value)}>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
          <DialogButtons onCancel={close} submitLabel={t('tag.settings.mergeConfirm')} submitTestId="tag-merge-confirm" disabled={into === ''} />
        </form>
      </FormDialog>
    </ListRow>
  );
}

export function TagsSettings() {
  const { t } = useI18n();
  const nameId = useId();
  const { tags } = useTags();
  const writes = useTagWrites();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [colour, setColour] = useState(DEFAULT_TAG_COLOUR);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const run: Run = async (action) => {
    setError(null);
    setStatus(null);
    try {
      await action();
      setStatus(t('tag.settings.saved'));
      return true;
    } catch (err) {
      setError(t(tagErrorMessage(err)));
      return false;
    }
  };

  return (
    <SettingsPage id="tags" testId="settings-tags" intro={t('settings.tags.intro')}>
      <div>
        <Button
          size="sm"
          variant="primary"
          data-testid="tag-new-open"
          onClick={() => {
            setName('');
            setColour(DEFAULT_TAG_COLOUR);
            setCreating(true);
          }}
        >
          <Plus aria-hidden="true" size={14} />
          {t('tag.settings.new')}
        </Button>
      </div>
      {error ? (
        <p role="alert" data-testid="tag-settings-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      <p role="status" data-testid="tag-settings-status" className={status ? 'text-xs text-muted' : 'sr-only'}>
        {status ?? ''}
      </p>
      {tags && tags.length === 0 ? <p className="text-[13px] text-muted">{t('tag.settings.empty')}</p> : null}
      <ListRows testId="tag-list">
        {(tags ?? []).map((tag) => (
          <TagRow key={tag.id} tag={tag} others={(tags ?? []).filter((o) => o.id !== tag.id)} run={run} />
        ))}
      </ListRows>
      <FormDialog open={creating} onClose={() => setCreating(false)} title={t('tag.settings.new')} testId="tag-new-dialog">
        <form
          data-testid="tag-new-form"
          className="flex flex-col gap-3"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            if (name.trim() === '' || !tagColourAccepted(colour)) return;
            void run(() => writes.create({ name, colour })).then((ok) => {
              if (ok) setCreating(false);
            });
          }}
        >
          <div className="flex flex-col gap-1">
            <label htmlFor={nameId} className="text-xs font-semibold text-muted">
              {t('tag.settings.name')}
            </label>
            <input id={nameId} data-testid="tag-new-name" className={inputClass} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <ColourField value={colour} onChange={setColour} testId="tag-new-colour" />
          <DialogButtons
            onCancel={() => setCreating(false)}
            submitLabel={t('tag.settings.create')}
            submitTestId="tag-new-create"
            disabled={name.trim() === '' || !tagColourAccepted(colour)}
          />
        </form>
      </FormDialog>
    </SettingsPage>
  );
}
