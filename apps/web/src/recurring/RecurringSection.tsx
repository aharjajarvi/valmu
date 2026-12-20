// The recurring tasks of a project or area (task T-022 O4; spec UC11, § 7 "Recurrence: RRULE (RFC
// 5545) plus helpers: n-th weekday of month, first working day, ISO week N. Finnish public holidays
// are taken into account"). Each template shows its rule as text and its next dates; the editor
// offers the three helpers or a raw RRULE, the start date, a time of day, the lead days, "skip public
// holidays" and the instruction note (a note of the same project or area). The next dates come from
// the same rule functions the server's generator uses (core/recurrence.ts). Nothing is shown while
// the feature `recurring-tasks` is off (spec § 3.1).
import { type MessageKey, msg } from '@valmu/i18n';
import {
  type CalendarDate,
  calendarDate,
  DEFAULT_LEAD_DAYS,
  FIRST_WORKING_DAY_RRULE,
  isoWeekRrule,
  isValidRrule,
  nextOccurrences,
  nthWeekdayRrule,
  type RecurringTemplate,
  type RruleHelper,
  rruleHelper,
  WEEKDAY_CODES,
  type WeekdayCode,
} from '@valmu/schema';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { ApiFailure } from '../containers/data.ts';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useNotes } from '../notes/data.ts';
import { fieldClass, useDateLabel, useToday } from '../tasks/fields.tsx';
import { ERROR_MESSAGES } from '../workspace/errors.ts';
import { type TemplateFields, useTemplates, useTemplateWrites } from './data.ts';

type HelperKind = RruleHelper['kind'];

const KIND_LABELS: Readonly<Record<HelperKind, MessageKey>> = {
  'nth-weekday': msg('tasks.recurrence.kind.nthWeekday'),
  'first-working-day': msg('tasks.recurrence.kind.firstWorkingDay'),
  'iso-week': msg('tasks.recurrence.kind.isoWeek'),
  rrule: msg('tasks.recurrence.kind.rrule'),
};

const WEEKDAY_LABELS: Readonly<Record<WeekdayCode, MessageKey>> = {
  MO: msg('journal.weekday.1'),
  TU: msg('journal.weekday.2'),
  WE: msg('journal.weekday.3'),
  TH: msg('journal.weekday.4'),
  FR: msg('journal.weekday.5'),
  SA: msg('journal.weekday.6'),
  SU: msg('journal.weekday.7'),
};

const ORDINALS: readonly { n: number; label: MessageKey }[] = [
  { n: 1, label: msg('tasks.recurrence.ordinal.first') },
  { n: 2, label: msg('tasks.recurrence.ordinal.second') },
  { n: 3, label: msg('tasks.recurrence.ordinal.third') },
  { n: 4, label: msg('tasks.recurrence.ordinal.fourth') },
  { n: 5, label: msg('tasks.recurrence.ordinal.fifth') },
  { n: -1, label: msg('tasks.recurrence.ordinal.last') },
];

function errorKey(err: unknown): MessageKey {
  return err instanceof ApiFailure && err.code !== 'unknown' ? ERROR_MESSAGES[err.code] : msg('tasks.recurrence.error.generic');
}

/** The rule of a template as a sentence in the UI language. */
function useRuleText(): (template: Pick<RecurringTemplate, 'rrule' | 'skipHolidays' | 'timeOfDay'>) => string {
  const { t } = useI18n();
  return (template) => {
    const helper = rruleHelper(template.rrule);
    let text: string;
    switch (helper.kind) {
      case 'nth-weekday': {
        const ordinal = t(ORDINALS.find((o) => o.n === helper.n)?.label ?? msg('tasks.recurrence.ordinal.first'));
        const weekday = t(WEEKDAY_LABELS[helper.weekday]);
        text = helper.months > 1 ? t('tasks.recurrence.describe.nthWeekdayMonths', { ordinal, weekday, months: helper.months }) : t('tasks.recurrence.describe.nthWeekday', { ordinal, weekday });
        break;
      }
      case 'first-working-day':
        text = t('tasks.recurrence.describe.firstWorkingDay');
        break;
      case 'iso-week':
        text = t('tasks.recurrence.describe.isoWeek', { weekday: t(WEEKDAY_LABELS[helper.weekday]), week: helper.week });
        break;
      case 'rrule':
        text = t('tasks.recurrence.describe.rrule', { rrule: template.rrule });
        break;
    }
    const parts = [text];
    if (template.timeOfDay) parts.push(t('tasks.recurrence.describe.time', { time: template.timeOfDay }));
    if (template.skipHolidays) parts.push(t('tasks.recurrence.describe.skipHolidays'));
    return parts.join(', ');
  };
}

interface Draft {
  title: string;
  kind: HelperKind;
  n: number;
  weekday: WeekdayCode;
  months: number;
  week: number;
  rrule: string;
  startsOn: string;
  timeOfDay: string;
  leadDays: number;
  skipHolidays: boolean;
  instructionNoteId: string;
}

function draftOf(template: RecurringTemplate | null, today: string): Draft {
  const base: Draft = {
    title: '',
    kind: 'nth-weekday',
    n: 1,
    weekday: 'MO',
    months: 1,
    week: 1,
    rrule: 'FREQ=WEEKLY;BYDAY=MO',
    startsOn: today,
    timeOfDay: '',
    leadDays: DEFAULT_LEAD_DAYS,
    skipHolidays: false,
    instructionNoteId: '',
  };
  if (!template) return base;
  const helper = rruleHelper(template.rrule);
  return {
    ...base,
    title: template.title,
    kind: helper.kind,
    ...(helper.kind === 'nth-weekday' ? { n: helper.n, weekday: helper.weekday, months: helper.months } : {}),
    ...(helper.kind === 'iso-week' ? { week: helper.week, weekday: helper.weekday } : {}),
    rrule: template.rrule,
    startsOn: template.startsOn,
    timeOfDay: template.timeOfDay ?? '',
    leadDays: template.leadDays,
    skipHolidays: template.skipHolidays,
    instructionNoteId: template.instructionNoteId ?? '',
  };
}

function rruleOf(d: Draft): string {
  switch (d.kind) {
    case 'nth-weekday':
      return nthWeekdayRrule(d.n, d.weekday, d.months);
    case 'first-working-day':
      return FIRST_WORKING_DAY_RRULE;
    case 'iso-week':
      return isoWeekRrule(d.week, d.weekday);
    case 'rrule':
      return d.rrule.trim();
  }
}

function nextDates(rrule: string, startsOn: string, skipHolidays: boolean, today: string): CalendarDate[] {
  if (!isValidRrule(rrule)) return [];
  const start = calendarDate(startsOn);
  const from = calendarDate(today > startsOn ? today : startsOn);
  return nextOccurrences({ rrule, startsOn: start, skipHolidays }, from, 3);
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: every caller passes the input, select or textarea as the child, which the label wraps
    <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
      {label}
      {children}
    </label>
  );
}

function TemplateForm({ containerId, template, onDone }: { containerId: string; template: RecurringTemplate | null; onDone(): void }) {
  const { t } = useI18n();
  const today = useToday();
  const dateLabel = useDateLabel();
  const writes = useTemplateWrites();
  const { notes } = useNotes(containerId, 'notes');
  const [d, setD] = useState<Draft>(() => draftOf(template, today));
  const [error, setError] = useState<MessageKey | null>(null);
  const set = (patch: Partial<Draft>) => setD((x) => ({ ...x, ...patch }));
  const rrule = rruleOf(d);
  const valid = isValidRrule(rrule);
  const preview = valid && d.startsOn ? nextDates(rrule, d.startsOn, d.skipHolidays, today) : [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (d.title.trim() === '' || !valid) return;
    setError(null);
    const fields: TemplateFields = {
      title: d.title.trim(),
      rrule,
      startsOn: calendarDate(d.startsOn),
      skipHolidays: d.skipHolidays,
      timeOfDay: d.timeOfDay === '' ? null : d.timeOfDay,
      leadDays: d.leadDays,
      instructionNoteId: d.instructionNoteId === '' ? null : d.instructionNoteId,
    };
    try {
      if (template) await writes.update(template, fields);
      else await writes.create(containerId, fields);
      onDone();
    } catch (err) {
      setError(errorKey(err));
    }
  };

  return (
    <form data-testid="template-form" onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 rounded-md border border-line p-2.5">
      <Field label={t('tasks.recurrence.field.title')}>
        <input data-testid="template-title" className={fieldClass} value={d.title} onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <Field label={t('tasks.recurrence.field.kind')}>
        <select
          data-testid="template-kind"
          className={fieldClass}
          value={d.kind}
          onChange={(e) => {
            const kind = e.target.value as HelperKind;
            // A first working day leaves out the public holidays unless the user says otherwise.
            set(kind === 'first-working-day' ? { kind, skipHolidays: true } : { kind });
          }}
        >
          {(Object.keys(KIND_LABELS) as HelperKind[]).map((k) => (
            <option key={k} value={k}>
              {t(KIND_LABELS[k])}
            </option>
          ))}
        </select>
      </Field>
      {d.kind === 'nth-weekday' ? (
        <div className="flex flex-wrap gap-2">
          <Field label={t('tasks.recurrence.field.ordinal')}>
            <select data-testid="template-ordinal" className={fieldClass} value={d.n} onChange={(e) => set({ n: Number(e.target.value) })}>
              {ORDINALS.map((o) => (
                <option key={o.n} value={o.n}>
                  {t(o.label)}
                </option>
              ))}
            </select>
          </Field>
          <WeekdaySelect value={d.weekday} onChange={(weekday) => set({ weekday })} />
          <Field label={t('tasks.recurrence.field.months')}>
            <input type="number" min={1} max={12} data-testid="template-months" className={cn(fieldClass, 'w-20')} value={d.months} onChange={(e) => set({ months: Math.max(1, Number(e.target.value) || 1) })} />
          </Field>
        </div>
      ) : d.kind === 'iso-week' ? (
        <div className="flex flex-wrap gap-2">
          <Field label={t('tasks.recurrence.field.week')}>
            <input type="number" min={1} max={53} data-testid="template-week" className={cn(fieldClass, 'w-20')} value={d.week} onChange={(e) => set({ week: Math.min(53, Math.max(1, Number(e.target.value) || 1)) })} />
          </Field>
          <WeekdaySelect value={d.weekday} onChange={(weekday) => set({ weekday })} />
        </div>
      ) : d.kind === 'rrule' ? (
        <Field label={t('tasks.recurrence.field.rrule')}>
          <input data-testid="template-rrule" className={cn(fieldClass, 'font-mono')} value={d.rrule} onChange={(e) => set({ rrule: e.target.value })} />
        </Field>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Field label={t('tasks.recurrence.field.startsOn')}>
          <input type="date" data-testid="template-starts" className={cn(fieldClass, 'w-44')} value={d.startsOn} onChange={(e) => set({ startsOn: e.target.value })} />
        </Field>
        <Field label={t('tasks.recurrence.field.time')}>
          <input type="time" data-testid="template-time" className={cn(fieldClass, 'w-28')} value={d.timeOfDay} onChange={(e) => set({ timeOfDay: e.target.value })} />
        </Field>
        <Field label={t('tasks.recurrence.field.leadDays')}>
          <input
            type="number"
            min={0}
            max={365}
            data-testid="template-lead"
            className={cn(fieldClass, 'w-20')}
            value={d.leadDays}
            onChange={(e) => set({ leadDays: Math.min(365, Math.max(0, Number(e.target.value) || 0)) })}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" data-testid="template-skip-holidays" checked={d.skipHolidays} onChange={(e) => set({ skipHolidays: e.target.checked })} />
        {t('tasks.recurrence.field.skipHolidays')}
      </label>
      <Field label={t('tasks.recurrence.field.instruction')}>
        <select data-testid="template-instruction" className={fieldClass} value={d.instructionNoteId} onChange={(e) => set({ instructionNoteId: e.target.value })}>
          <option value="">{t('tasks.recurrence.field.noInstruction')}</option>
          {(notes ?? []).map((n) => (
            <option key={n.id} value={n.id}>
              {n.title}
            </option>
          ))}
        </select>
      </Field>
      <p data-testid="template-preview" className="text-[13px] text-muted">
        {valid ? t('tasks.recurrence.next', { dates: preview.map((x) => dateLabel(x)).join(', ') || '–' }) : t('tasks.recurrence.error.rule')}
      </p>
      <div className="flex gap-1.5">
        <Button type="submit" size="sm" variant="primary" data-testid="template-save" disabled={!valid || d.title.trim() === ''}>
          {t('tasks.recurrence.save')}
        </Button>
        <Button type="button" size="sm" data-testid="template-cancel" onClick={onDone}>
          {t('tasks.recurrence.cancel')}
        </Button>
      </div>
      {error ? (
        <p role="alert" data-testid="template-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}

function WeekdaySelect({ value, onChange }: { value: WeekdayCode; onChange(w: WeekdayCode): void }) {
  const { t } = useI18n();
  return (
    <Field label={t('tasks.recurrence.field.weekday')}>
      <select data-testid="template-weekday" className={fieldClass} value={value} onChange={(e) => onChange(e.target.value as WeekdayCode)}>
        {WEEKDAY_CODES.map((w) => (
          <option key={w} value={w}>
            {t(WEEKDAY_LABELS[w])}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** The recurring tasks of a project or area, on its page. */
export function RecurringSection({ containerId, readOnly }: { containerId: string; readOnly: boolean }) {
  const { t } = useI18n();
  const today = useToday();
  const dateLabel = useDateLabel();
  const ruleText = useRuleText();
  const { templates, enabled } = useTemplates(containerId);
  const writes = useTemplateWrites();
  const headingId = useId();
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  if (!enabled) return null;
  return (
    <section data-testid="recurring-section" aria-labelledby={headingId} className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3.5 py-3">
      <div className="flex items-center gap-2">
        <h2 id={headingId} className="text-sm font-semibold">
          {t('tasks.recurrence.title')}
        </h2>
        {readOnly || editing !== null ? null : (
          <Button size="sm" data-testid="template-add" onClick={() => setEditing('new')}>
            {t('tasks.recurrence.add')}
          </Button>
        )}
      </div>
      {editing === 'new' ? <TemplateForm containerId={containerId} template={null} onDone={() => setEditing(null)} /> : null}
      {templates && templates.length === 0 && editing !== 'new' ? <p className="text-[13px] text-muted">{t('tasks.recurrence.none')}</p> : null}
      <ul className="flex flex-col gap-1.5">
        {templates?.map((template) =>
          editing === template.id ? (
            <li key={template.id}>
              <TemplateForm containerId={containerId} template={template} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={template.id} data-testid="template-row" data-template-id={template.id} className="flex flex-wrap items-center gap-1.5 text-[13px]">
              <span className="font-semibold">{template.title}</span>
              <span data-testid="template-rule" className="text-muted">
                {ruleText(template)}
              </span>
              <span data-testid="template-next" className="text-muted">
                {t('tasks.recurrence.next', {
                  dates:
                    nextDates(template.rrule, template.startsOn, template.skipHolidays, today)
                      .map((x) => dateLabel(x))
                      .join(', ') || '–',
                })}
              </span>
              {readOnly ? null : (
                <span className="ml-auto flex gap-1">
                  <IconButton icon={Pencil} data-testid="template-edit" label={t('icon.template.edit', { title: template.title })} onClick={() => setEditing(template.id)} />
                  <IconButton
                    icon={Trash2}
                    data-testid="template-delete"
                    label={t('icon.template.delete', { title: template.title })}
                    onClick={() => {
                      setError(null);
                      writes.remove(template).catch((err: unknown) => setError(errorKey(err)));
                    }}
                  />
                </span>
              )}
            </li>
          ),
        )}
      </ul>
      {error ? (
        <p role="alert" data-testid="recurring-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </section>
  );
}
