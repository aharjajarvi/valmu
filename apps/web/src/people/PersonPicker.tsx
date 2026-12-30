// The type-to-search picker of people (task T-014; spec UC13 "picked as task owners, meeting
// attendees and contractor contacts", § 6 Task editor "owner, waiting on", § 6.1 `w`). The same
// list serves the owner (people only) and "waiting on" (people and organizations). Typing filters by
// name, organization and role; `Enter` takes the first match; "None" clears the choice.
import type { WaitingOn } from '@valmu/schema';
import { type KeyboardEvent, useId, useMemo, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { type PeopleData, usePeople } from './data.ts';

export type PickedTarget = { kind: 'person'; id: string } | { kind: 'organization'; id: string } | null;

interface Option {
  key: string;
  /** `text`: the typed text itself (T-066). */
  target: PickedTarget | { kind: 'text'; text: string };
  name: string;
  detail: string;
}

/** The name of a person or an organization, with a mark when it is in the trash. */
export function targetName(data: PeopleData | undefined, target: PickedTarget, inTrash: string, me: string): string {
  if (!data || !target) return '';
  const row = target.kind === 'person' ? data.personById.get(target.id) : data.organizationById.get(target.id);
  if (!row) return '';
  const name = target.kind === 'person' && target.id === data.mePersonId ? `${row.name} (${me})` : row.name;
  return row.deletedAt === null ? name : `${name} (${inTrash})`;
}

export function waitingTarget(task: { waitingPersonId: string | null; waitingOrganizationId: string | null }): PickedTarget {
  if (task.waitingPersonId) return { kind: 'person', id: task.waitingPersonId };
  if (task.waitingOrganizationId) return { kind: 'organization', id: task.waitingOrganizationId };
  return null;
}

export function toWaitingOn(target: PickedTarget): WaitingOn | null {
  if (!target) return null;
  return target.kind === 'person' ? { personId: target.id } : { organizationId: target.id };
}

const sameTarget = (a: Option['target'], b: PickedTarget) => (a === null ? b === null : b !== null && a.kind === b.kind && a.id === b.id);

/** T-066: a picker that also takes a name that is not in People, as the last option of its list. */
export interface FreeText {
  /** The text of the option for the typed name; null when the name cannot be added. */
  label(text: string): string | null;
  onAdd(text: string): void;
}

export function PersonPicker({
  value,
  onChange,
  withOrganizations = false,
  label,
  testId,
  disabled = false,
  autoFocus = false,
  freeText,
}: {
  value: PickedTarget;
  onChange(target: PickedTarget): void;
  /** Also lists organizations (for "waiting on"). */
  withOrganizations?: boolean;
  label: string;
  testId: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /**
   * Offers the typed text itself. `Enter` still takes the first option; the arrow keys choose another
   * one, so a name that is part of a person's name can be added with the keyboard too.
   */
  freeText?: FreeText;
}) {
  const { t } = useI18n();
  const { data } = usePeople();
  const listId = useId();
  const [query, setTyped] = useState<string | null>(autoFocus ? '' : null);
  // The option `Enter` takes; the arrow keys move it in a picker with free text.
  const [active, setActive] = useState(0);
  const setQuery = (text: string | null) => {
    setTyped(text);
    setActive(0);
  };
  const options = useMemo<Option[]>(() => {
    if (!data) return [];
    const people: Option[] = data.people.map((p) => ({
      key: `person-${p.id}`,
      target: { kind: 'person', id: p.id },
      name: p.id === data.mePersonId ? `${p.name} (${t('person.me')})` : p.name,
      detail: [p.organizationId ? data.organizationById.get(p.organizationId)?.name : undefined, p.role].filter(Boolean).join(' · '),
    }));
    const organizations: Option[] = withOrganizations
      ? data.organizations.map((o) => ({ key: `organization-${o.id}`, target: { kind: 'organization', id: o.id }, name: o.name, detail: t('organization.one') }))
      : [];
    return [...people, ...organizations];
  }, [data, withOrganizations, t]);
  const none: Option = { key: 'none', target: null, name: t('person.picker.none'), detail: '' };
  const current = targetName(data, value, t('person.inTrash'), t('person.me'));
  const needle = (query ?? '').trim().toLocaleLowerCase();
  const typed = (query ?? '').trim();
  const freeLabel = typed === '' ? null : (freeText?.label(typed) ?? null);
  const matches: Option[] =
    query === null
      ? []
      : [...options.filter((o) => o.name.toLocaleLowerCase().includes(needle) || o.detail.toLocaleLowerCase().includes(needle)).slice(0, 8), ...(needle === '' ? [none] : []), ...(freeLabel === null ? [] : [{ key: 'text', target: { kind: 'text' as const, text: typed }, name: freeLabel, detail: '' }])];

  const choose = (target: Option['target']) => {
    setQuery(null);
    if (target?.kind === 'text') freeText?.onAdd(target.text);
    else if (!sameTarget(target, value)) onChange(target);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const option = matches[active] ?? matches[0];
      if (option) choose(option.target);
    } else if (freeText && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && matches.length > 0) {
      e.preventDefault();
      setActive((active + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length);
    } else if (e.key === 'Escape' && query !== null) {
      // The first Esc closes the list; the next one closes the editor dialog.
      e.stopPropagation();
      setQuery(null);
    }
  };

  return (
    <div className="relative flex flex-col">
      <input
        aria-controls={listId}
        aria-activedescendant={freeText && matches.length > 0 ? `${listId}-${active}` : undefined}
        aria-label={label}
        data-testid={testId}
        // biome-ignore lint/a11y/noAutofocus: the editor opens on the field the shortcut asked for (spec § 6.1 `w`)
        autoFocus={autoFocus}
        disabled={disabled}
        placeholder={t('person.picker.placeholder')}
        className={fieldClass}
        value={query ?? current}
        onFocus={(e) => {
          e.currentTarget.select();
          if (query === null) setQuery('');
        }}
        // A click on the field that has the focus already (after a choice) opens the list again.
        onClick={() => {
          if (query === null) setQuery('');
        }}
        onChange={(e) => setQuery(e.target.value)}
        onBlur={() => setTimeout(() => setQuery(null), 150)}
        onKeyDown={onKeyDown}
      />
      {matches.length > 0 ? (
        <ul id={listId} data-testid={`${testId}-options`} className="mt-1 flex flex-col rounded-md border border-line bg-surface py-1">
          {matches.map((o, i) => (
            <li key={o.key}>
              <button
                type="button"
                // Out of the Tab order: the list is used by typing and `Enter`, or with the mouse.
                tabIndex={-1}
                id={`${listId}-${i}`}
                data-testid={o.key === 'text' ? `${testId}-free-text` : `${testId}-option`}
                data-active={freeText && i === active ? 'true' : undefined}
                aria-pressed={sameTarget(o.target, value)}
                className={cn('flex w-full items-baseline gap-2 px-2 py-1 text-left text-[13px] hover:bg-surface-2', sameTarget(o.target, value) && 'font-semibold', freeText && i === active && 'bg-surface-2')}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(o.target)}
              >
                <span className="text-fg">{o.name}</span>
                {o.detail ? <span className="truncate text-xs text-muted">{o.detail}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
