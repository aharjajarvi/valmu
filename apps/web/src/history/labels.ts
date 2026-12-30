// The words of the History panel (task T-027 C1; spec § 6.2 "Text the app generates and stores
// (history summaries …) is stored as a code and rendered in the viewer's language"). A version's
// summary is rendered from its `summary_code` here, so switching language also changes the
// summaries of stored versions.
import { type MessageKey, type MessageParams, msg } from '@valmu/i18n';
import { type HistoryEntity, isCalendarDate, parseSummaryCode, PROJECT_STATUSES, TASK_STATUSES } from '@valmu/schema';
import { STATUS_LABELS } from '../containers/labels.tsx';
import { NOTE_TYPE_LABELS } from '../notes/labels.ts';
import { TASK_STATUS_LABELS } from '../tasks/fields.tsx';

type T = (key: MessageKey, params?: MessageParams) => string;

/** The name of each column a version can change. */
const FIELD_LABELS: Readonly<Record<string, MessageKey>> = {
  title: msg('history.field.title'),
  name: msg('history.field.name'),
  body_md: msg('history.field.text'),
  status: msg('history.field.status'),
  priority: msg('history.field.priority'),
  due_date: msg('history.field.dueDate'),
  start_date: msg('history.field.startDate'),
  done_at: msg('history.field.doneAt'),
  owner_person_id: msg('history.field.owner'),
  waiting_person_id: msg('history.field.waitingPerson'),
  waiting_organization_id: msg('history.field.waitingOrganization'),
  waiting_since: msg('history.field.waitingSince'),
  site_id: msg('history.field.site'),
  needs_presence: msg('history.field.needsPresence'),
  container_id: msg('history.field.container'),
  parent_task_id: msg('history.field.parent'),
  rank: msg('history.field.order'),
  source_ref: msg('history.field.source'),
  folder_id: msg('history.field.folder'),
  capture_code: msg('history.field.captureCode'),
  status_line: msg('history.field.statusLine'),
  review_date: msg('history.field.reviewDate'),
  kind: msg('history.field.kind'),
  type: msg('history.field.type'),
  date: msg('history.field.date'),
  series_id: msg('history.field.series'),
  attendee_ids_json: msg('history.field.attendees'),
  guest_names_json: msg('history.field.guests'),
  location: msg('history.field.location'),
  deleted_at: msg('history.field.trash'),
};

/** Columns shown as a text diff; every other column is shown as old → new. */
export const TEXT_COLUMNS: ReadonlySet<string> = new Set(['title', 'name', 'body_md', 'status_line']);

/** Columns not listed as field changes: the order in a list, and the trash (the summary says it). */
const HIDDEN_COLUMNS: ReadonlySet<string> = new Set(['rank', 'deleted_at']);

const DATE_COLUMNS: ReadonlySet<string> = new Set(['due_date', 'start_date', 'review_date', 'date']);
const TIME_COLUMNS: ReadonlySet<string> = new Set(['done_at', 'waiting_since']);
const ID_COLUMNS: ReadonlySet<string> = new Set([
  'owner_person_id',
  'waiting_person_id',
  'waiting_organization_id',
  'site_id',
  'container_id',
  'parent_task_id',
  'folder_id',
  'series_id',
  'source_ref',
]);

export function fieldLabel(t: T, column: string): string {
  const key = FIELD_LABELS[column];
  return key ? t(key) : t('history.field.other', { column });
}

/** The columns of a version in the order they are shown: text first, then the fields. */
export function shownColumns(columns: readonly string[]): string[] {
  const shown = columns.filter((c) => !HIDDEN_COLUMNS.has(c));
  return [...shown.filter((c) => TEXT_COLUMNS.has(c)), ...shown.filter((c) => !TEXT_COLUMNS.has(c))];
}

/** The one-line summary of a version in the viewer's language (UC23: "teksti muokattu, määräpäivä muutettu"). */
export function summaryText(t: T, code: string): string {
  const s = parseSummaryCode(code);
  switch (s.kind) {
    case 'create':
      return t('history.summary.create');
    case 'delete':
      return s.withEntity ? t('history.summary.deleteWith') : t('history.summary.delete');
    case 'restore':
      return t('history.summary.restore');
    case 'revert':
      return t('history.summary.revert', { n: s.versionNo });
    case 'purge':
      return t('history.summary.purge');
    case 'update': {
      const fields = shownColumns(s.columns);
      if (fields.length === 0) return t(s.columns.includes('rank') ? msg('history.summary.moved') : msg('history.summary.update'));
      return t('history.summary.changed', { fields: fields.map((c) => fieldLabel(t, c).toLocaleLowerCase()).join(', ') });
    }
    default:
      return t('history.summary.update');
  }
}

export interface ValueFormat {
  t: T;
  formatCalendarDate(date: string): string;
  formatTime(iso: string): string;
  names: Readonly<Record<string, string>>;
}

function idList(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** A stored value of a field as the viewer reads it: a status by its name, a date in the language, an ID by the name of its item. */
export function formatValue(f: ValueFormat, entity: HistoryEntity, column: string, value: string | number | null): string {
  if (value === null || value === '') return f.t('history.value.none');
  if (column === 'status' && typeof value === 'string') {
    if (entity === 'task' && (TASK_STATUSES as readonly string[]).includes(value)) return f.t(TASK_STATUS_LABELS[value as (typeof TASK_STATUSES)[number]]);
    if (entity === 'container' && (PROJECT_STATUSES as readonly string[]).includes(value)) return f.t(STATUS_LABELS[value as (typeof PROJECT_STATUSES)[number]]);
  }
  if (column === 'type' && typeof value === 'string' && value in NOTE_TYPE_LABELS) return f.t(NOTE_TYPE_LABELS[value as keyof typeof NOTE_TYPE_LABELS]);
  if (column === 'priority' && typeof value === 'number') return f.t('task.priority.short', { n: value });
  if (column === 'needs_presence') return f.t(value === 1 ? msg('history.value.yes') : msg('history.value.no'));
  if (DATE_COLUMNS.has(column) && typeof value === 'string' && isCalendarDate(value)) return f.formatCalendarDate(value);
  if (TIME_COLUMNS.has(column) && typeof value === 'string') return f.formatTime(value);
  if (ID_COLUMNS.has(column) && typeof value === 'string') return f.names[value] ?? f.t('history.value.unknown');
  if (column === 'attendee_ids_json' && typeof value === 'string') {
    const ids = idList(value);
    return ids.length === 0 ? f.t('history.value.none') : ids.map((id) => f.names[id] ?? f.t('history.value.unknown')).join(', ');
  }
  if (column === 'guest_names_json' && typeof value === 'string') return idList(value).join(', ') || f.t('history.value.none');
  return String(value);
}
