// Small parts shared by the meeting screens (task T-017): the paths of a series and a meeting, the
// outcome labels, the project picker of a meeting, a topic and a decision, and the attendee list.
import { type MessageKey, msg } from '@valmu/i18n';
import { type AgendaOutcome, GuestName, guestNameKey } from '@valmu/schema';
import { useMemo } from 'react';
import { UserPlus, X } from 'lucide-react';
import { IconButton } from '../components/ui/button.tsx';
import { ApiFailure, useTree } from '../containers/data.ts';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { usePeople } from '../people/data.ts';
import { PersonPicker, targetName } from '../people/PersonPicker.tsx';
import { fieldClass } from '../tasks/fields.tsx';

/** A refused request of the meeting screens as a message key (the codes of `ERROR_MESSAGES`). */
export function errorMessage(err: unknown): MessageKey {
  if (err instanceof ApiFailure && err.code !== 'unknown') return ERROR_MESSAGES[err.code];
  return msg('task.error.generic');
}

export const seriesPath = (id: string): string => `/meetings/series/${encodeURIComponent(id)}`;
export const meetingPath = (id: string): string => `/meetings/${encodeURIComponent(id)}`;

/** The outcome of a topic in a meeting (spec UC5 "Puhuttu / Ei puhuttu"), as a label and a symbol that does not rely on colour. */
export const OUTCOME_LABELS: Readonly<Record<AgendaOutcome | 'open', MessageKey>> = {
  discussed: msg('agenda.outcome.discussed'),
  carried: msg('agenda.outcome.carried'),
  open: msg('agenda.outcome.open'),
};
export const OUTCOME_SYMBOLS: Readonly<Record<AgendaOutcome | 'open', string>> = { discussed: '✓', carried: '→', open: '○' };

/** The live projects and areas, by name: what a meeting, a topic or a decision can be linked to (never the Inbox). */
export function useLinkableItems() {
  const { tree } = useTree();
  return useMemo(
    () =>
      (tree?.items ?? [])
        .filter((i) => i.kind !== 'inbox' && i.name !== null)
        .map((i) => ({ id: i.id, name: i.name ?? '', kind: i.kind }))
        .sort((a, b) => a.name.localeCompare(b.name, 'fi')),
    [tree],
  );
}

/** The name of a project or area, or null when it is none of the live ones. */
export function useItemName(): (id: string | null) => string | null {
  const items = useLinkableItems();
  return (id) => (id === null ? null : (items.find((i) => i.id === id)?.name ?? null));
}

/** A native select of "No project" and the live projects and areas. */
export function ProjectSelect({
  value,
  onChange,
  label,
  testId,
  disabled = false,
  id,
}: {
  value: string | null;
  onChange(containerId: string | null): void;
  label: string;
  testId: string;
  disabled?: boolean;
  id?: string;
}) {
  const { t } = useI18n();
  const items = useLinkableItems();
  return (
    <select
      id={id}
      aria-label={id ? undefined : label}
      data-testid={testId}
      className={cn(fieldClass, 'max-w-64')}
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
    >
      <option value="">{t('meeting.project.none')}</option>
      {items.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </select>
  );
}

/** The free-text attendees of one meeting (T-066, `D-100`): names that are not in People. */
export interface Guests {
  names: readonly string[];
  onAdd(name: string): void;
  onRemove(name: string): void;
  /** "Add to People": the name becomes a person, who takes its place in the meeting. */
  onAddToPeople(name: string): void;
}

/**
 * The attendees of a meeting or the default attendees of a series: names with a remove button, and
 * the person picker to add one. With `guests` the picker also adds the typed name as free text.
 */
export function AttendeeList({
  ids,
  onChange,
  guests,
  disabled = false,
  testId,
}: {
  ids: readonly string[];
  onChange(ids: string[]): void;
  guests?: Guests;
  disabled?: boolean;
  testId: string;
}) {
  const { t } = useI18n();
  const { data } = usePeople();
  return (
    <div className="flex flex-col gap-1.5" data-testid={testId}>
      <ul className="flex flex-wrap gap-1.5" aria-label={t('meeting.attendees')}>
        {ids.map((id) => (
          <li key={id} data-testid={`${testId}-person`} className="flex items-center gap-1 rounded-md border border-line bg-surface-2 px-2 py-0.5 text-[13px]">
            <span>{targetName(data, { kind: 'person', id }, t('person.inTrash'), t('person.me'))}</span>
            {disabled ? null : (
              <IconButton
                icon={X}
                iconSize={14}
                className="h-5 w-5"
                label={t('meeting.attendees.remove')}
                data-testid={`${testId}-remove`}
                onClick={() => onChange(ids.filter((x) => x !== id))}
              />
            )}
          </li>
        ))}
        {guests?.names.map((name) => (
          <li key={`guest-${name}`} data-testid={`${testId}-guest`} className="flex items-center gap-1 rounded-md border border-dashed border-muted bg-surface px-2 py-0.5 text-[13px]">
            <span>{name}</span>
            <span className="text-xs text-muted">{t('meeting.guest.mark')}</span>
            {disabled ? null : (
              <>
                <IconButton
                  icon={UserPlus}
                  iconSize={14}
                  className="h-5 w-5"
                  label={t('meeting.guest.addToPeople', { name })}
                  data-testid={`${testId}-guest-to-person`}
                  onClick={() => guests.onAddToPeople(name)}
                />
                <IconButton icon={X} iconSize={14} className="h-5 w-5" label={t('meeting.guest.remove', { name })} data-testid={`${testId}-guest-remove`} onClick={() => guests.onRemove(name)} />
              </>
            )}
          </li>
        ))}
        {ids.length === 0 && !guests?.names.length ? <li className="text-[13px] text-muted">{t('meeting.attendees.none')}</li> : null}
      </ul>
      {disabled ? null : (
        <div className="w-64">
          <PersonPicker
            value={null}
            label={t('meeting.attendees.add')}
            testId={`${testId}-picker`}
            onChange={(target) => {
              if (target?.kind === 'person' && !ids.includes(target.id)) onChange([...ids, target.id]);
            }}
            {...(guests
              ? {
                  freeText: {
                    label: (text: string) =>
                      GuestName.safeParse(text).success && !guests.names.some((n) => guestNameKey(n) === guestNameKey(text)) ? t('meeting.guest.add', { name: text }) : null,
                    onAdd: guests.onAdd,
                  },
                }
              : {})}
          />
        </div>
      )}
    </div>
  );
}
