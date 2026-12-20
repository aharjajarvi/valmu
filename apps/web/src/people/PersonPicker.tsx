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
  target: PickedTarget;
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

const sameTarget = (a: PickedTarget, b: PickedTarget) => (a === null ? b === null : b !== null && a.kind === b.kind && a.id === b.id);

export function PersonPicker({
  value,
  onChange,
  withOrganizations = false,
  label,
  testId,
  disabled = false,
  autoFocus = false,
}: {
  value: PickedTarget;
  onChange(target: PickedTarget): void;
  /** Also lists organizations (for "waiting on"). */
  withOrganizations?: boolean;
  label: string;
  testId: string;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const { t } = useI18n();
  const { data } = usePeople();
  const listId = useId();
  const [query, setQuery] = useState<string | null>(autoFocus ? '' : null);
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
  const matches =
    query === null
      ? []
      : [...options.filter((o) => o.name.toLocaleLowerCase().includes(needle) || o.detail.toLocaleLowerCase().includes(needle)).slice(0, 8), ...(needle === '' ? [none] : [])];

  const choose = (target: PickedTarget) => {
    setQuery(null);
    if (!sameTarget(target, value)) onChange(target);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = matches[0];
      if (first) choose(first.target);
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
          {matches.map((o) => (
            <li key={o.key}>
              <button
                type="button"
                // Out of the Tab order: the list is used by typing and `Enter`, or with the mouse.
                tabIndex={-1}
                data-testid={`${testId}-option`}
                aria-pressed={sameTarget(o.target, value)}
                className={cn('flex w-full items-baseline gap-2 px-2 py-1 text-left text-[13px] hover:bg-surface-2', sameTarget(o.target, value) && 'font-semibold')}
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
