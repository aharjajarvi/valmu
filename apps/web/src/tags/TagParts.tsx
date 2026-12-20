// Tag chips and the tag picker (task T-019; spec UC24: "Tags are chosen from a picker (which can
// create a new one on the spot), never typed as free text inside content, so a typo can't create a
// near-duplicate"; § 6.3 "tags as chips and filters"). A chip has the tag's colour as a scoped accent
// (`accentStyle`), so its text meets 4.5:1 in both themes and the colour audit sees a token.
import type { Tag, TagLinkEntity } from '@valmu/schema';
import { type KeyboardEvent, useId, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { accentStyle } from '../theme/accent.ts';
import { useTheme } from '../theme/theme.tsx';
import { hasTagNamed, matchTags, tagErrorMessage as errorMessage, useTags, useTagWrites } from './data.ts';

/** Putting a tag on an item or taking it off. */
type LinkAction = () => Promise<void>;

const chipClass = 'inline-flex max-w-full min-h-5 items-center gap-1 rounded-full border border-accent bg-surface px-1.5 text-xs text-accent';

/** One tag as a chip in its colour; `onRemove` adds a button that takes it off. */
export function TagChip({ tag, onRemove, removeLabel, testId = 'tag-chip' }: { tag: Tag; onRemove?: () => void; removeLabel?: string; testId?: string }) {
  const theme = useTheme();
  return (
    <span data-testid={testId} data-tag-id={tag.id} className={chipClass} style={accentStyle(tag.colour, theme)}>
      <span className="min-w-0 truncate">{tag.name}</span>
      {onRemove ? (
        <button
          type="button"
          aria-label={removeLabel}
          title={removeLabel}
          data-testid={`${testId}-remove`}
          onClick={onRemove}
          className="inline-flex items-center rounded-full px-0.5 text-accent hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          <X aria-hidden="true" size={12} />
        </button>
      ) : null}
    </span>
  );
}

/** The chips of an item's tags, by name; nothing when it has none. */
export function TagChips({ tagIds, byId, testId = 'tag-chip' }: { tagIds: readonly string[] | undefined; byId: ReadonlyMap<string, Tag>; testId?: string }) {
  const tags = (tagIds ?? []).flatMap((id) => byId.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'fi'));
  if (tags.length === 0) return null;
  return (
    <span className="inline-flex min-w-0 flex-wrap gap-1">
      {tags.map((t) => (
        <TagChip key={t.id} tag={t} testId={testId} />
      ))}
    </span>
  );
}

/**
 * The tag picker: type to search the tags, `↑ ↓` to choose, `Enter` to take one. When no tag has
 * the typed name, the last option is "Create tag xyz": a new tag is made only when that option is
 * taken (a click or `Enter` on it), never by typing alone.
 */
export function TagPicker({
  selected,
  onPick,
  label,
  testId = 'tag-picker',
  autoFocus = false,
  disabled = false,
}: {
  /** Tags not to offer (the item has them). */
  selected: readonly string[];
  onPick(tag: Tag): void;
  label: string;
  testId?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const { tags } = useTags();
  const writes = useTagWrites();
  const listId = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const options = useMemo(() => matchTags(tags ?? [], query).filter((x) => !selected.includes(x.id)), [tags, query, selected]);
  const canCreate = query.trim() !== '' && !hasTagNamed(tags ?? [], query);
  const count = options.length + (canCreate ? 1 : 0);
  const current = count === 0 ? -1 : Math.min(active, count - 1);

  const take = async (index: number) => {
    setError(null);
    const tag = options[index];
    if (tag) {
      onPick(tag);
      setQuery('');
      setActive(0);
      return;
    }
    if (canCreate && index === options.length) {
      try {
        const created = await writes.create({ name: query.trim() });
        onPick(created);
        setQuery('');
        setActive(0);
      } catch (err) {
        setError(t(errorMessage(err)));
      }
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setOpen(true);
      if (count > 0) setActive((current + (e.key === 'ArrowDown' ? 1 : count - 1)) % count);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (current >= 0) void take(current);
    } else if (e.key === 'Escape' && (open || query !== '')) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setQuery('');
    }
  };
  const optionId = (i: number) => `${listId}-${i}`;
  const shown = open && count > 0;

  return (
    <div className="relative flex flex-col gap-1" data-testid={testId}>
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={shown && current >= 0 ? optionId(current) : undefined}
        data-testid={`${testId}-input`}
        // biome-ignore lint/a11y/noAutofocus: the editor opens on the tags when `l` asked for them (spec § 6.1)
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={t('tag.picker.placeholder')}
        autoComplete="off"
        spellCheck={false}
        className="min-h-[30px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        value={query}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {shown ? (
        <div id={listId} role="listbox" aria-label={label} data-testid={`${testId}-options`} className="flex flex-col rounded-md border border-line bg-surface p-1">
          {options.slice(0, 12).map((tag, i) => (
            <div
              key={tag.id}
              id={optionId(i)}
              role="option"
              tabIndex={-1}
              aria-selected={i === current}
              data-testid={`${testId}-option`}
              onMouseDown={(e) => {
                e.preventDefault();
                void take(i);
              }}
              className={cn('flex min-h-7 cursor-pointer items-center rounded px-2 text-[13px]', i === current ? 'bg-surface-2 font-semibold text-fg' : 'text-fg hover:bg-surface-2')}
            >
              {tag.name}
            </div>
          ))}
          {canCreate ? (
            <div
              id={optionId(options.length)}
              role="option"
              tabIndex={-1}
              aria-selected={current === options.length}
              data-testid={`${testId}-create`}
              onMouseDown={(e) => {
                e.preventDefault();
                void take(options.length);
              }}
              className={cn(
                'flex min-h-7 cursor-pointer items-center rounded px-2 text-[13px]',
                current === options.length ? 'bg-surface-2 font-semibold text-fg' : 'text-fg hover:bg-surface-2',
              )}
            >
              {t('tag.picker.create', { name: query.trim() })}
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" data-testid={`${testId}-error`} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The tags of one item in an editor (the task editor): its chips with a remove button each, and the
 * picker. Every change is saved at once as a link of its own (no version of the item changes).
 */
export function ItemTagsField({
  entity,
  entityId,
  disabled = false,
  autoFocus = false,
  testId = 'task-tags',
}: {
  entity: TagLinkEntity;
  entityId: string;
  disabled?: boolean;
  autoFocus?: boolean;
  testId?: string;
}) {
  const { t } = useI18n();
  const { byItem, byId } = useTags();
  const writes = useTagWrites();
  const [error, setError] = useState<string | null>(null);
  const ids = byItem.get(entityId) ?? [];
  const tags = ids.flatMap((id) => byId.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name, 'fi'));
  const run = async (action: LinkAction) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(t(errorMessage(err)));
    }
  };
  return (
    <div data-testid={testId} className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-muted">{t('tag.field.label')}</span>
      {tags.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {tags.map((tag) => (
            <TagChip
              key={tag.id}
              tag={tag}
              testId={`${testId}-chip`}
              removeLabel={t('tag.field.remove', { name: tag.name })}
              {...(disabled ? {} : { onRemove: () => void run(() => writes.take(tag.id, entity, entityId)) })}
            />
          ))}
        </div>
      ) : null}
      {disabled ? null : (
        <TagPicker
          selected={ids}
          label={t('tag.field.add')}
          testId={`${testId}-picker`}
          autoFocus={autoFocus}
          onPick={(tag) => void run(() => writes.add(tag.id, entity, entityId))}
        />
      )}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
