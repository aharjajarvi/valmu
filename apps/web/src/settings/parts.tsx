// The parts every Settings section is built from (task T-047, `D-076`, spec § 6 "Settings"):
// - `SettingsPage`: the open section with the heading of its row of `sections.ts`, at most 720 px wide;
// - `SettingRow`: a label and one line of help, then the control;
// - `SaveRow`: the one Save button below a group of text fields, in the same place in every section;
// - `SavedNote`: "Saved" after a switch or a choice from a list was saved at once;
// - `ListRow`: the one row of the tag, site, custom field and workspace lists: name, count, an edit
//   icon button and a "more" menu with the other actions;
// - `FormDialog`: the dialog a new row (and the edit of a row) is made in;
// - `DangerBlock`: the block of destructive actions at the end of a section, each with a sentence.
import { MoreHorizontal, Pencil } from 'lucide-react';
import { type ReactNode, useId } from 'react';
import { Button, buttonVariants, IconButton } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { MenuButton, type MenuEntry } from '../components/ui/menu.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { settingsSection } from './sections.ts';

/** The width of a section's content (`D-076`: setting rows at most 720 px wide). */
export const SECTION_WIDTH = 'max-w-[720px]';

export function SettingsPage({ id, testId, intro, heading, children }: { id: string; testId: string; intro?: ReactNode; heading?: string; children: ReactNode }) {
  const { t } = useI18n();
  const headingId = useId();
  const def = settingsSection(id);
  return (
    <section aria-labelledby={headingId} data-testid={testId} data-section={id} className={cn('flex w-full flex-col gap-3', SECTION_WIDTH)}>
      <h2 id={headingId} data-testid="settings-section-heading" className="text-lg font-bold">
        {heading ?? (def ? t(def.label) : id)}
      </h2>
      {intro ? <p className="text-[13px] text-muted">{intro}</p> : null}
      {children}
    </section>
  );
}

/** A sub-heading inside a section. */
export function SettingsSubheading({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h3 id={id} className="mt-2 text-[13px] font-bold">
      {children}
    </h3>
  );
}

/**
 * One setting: its label and one line of help on the left, its control on the right. `htmlFor`
 * names the control the label is for; without it the label names the row's group.
 */
export function SettingRow({ label, help, htmlFor, testId, children }: { label: ReactNode; help?: ReactNode; htmlFor?: string; testId?: string; children: ReactNode }) {
  const helpId = useId();
  return (
    <div data-testid={testId} data-setting-row="" className="grid gap-x-4 gap-y-1 border-b border-line py-2.5 last:border-b-0 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] sm:items-center">
      <div className="flex min-w-0 flex-col gap-0.5">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-[13px] font-semibold text-fg">
            {label}
          </label>
        ) : (
          <span className="text-[13px] font-semibold text-fg">{label}</span>
        )}
        {help ? (
          <p id={helpId} data-testid="setting-help" className="text-xs text-muted">
            {help}
          </p>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** The rows of a section in one framed list. */
export function SettingRows({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId} className="flex flex-col rounded-md border border-line bg-surface px-3">
      {children}
    </div>
  );
}

/** The one Save button of a group of text fields: enabled while a value differs and every value is valid. */
export function SaveRow({ enabled, testId, label, children }: { enabled: boolean; testId: string; label?: string; children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <div data-testid="settings-save-row" className="flex flex-wrap items-center gap-3">
      <Button type="submit" variant="primary" size="sm" data-testid={testId} disabled={!enabled}>
        {label ?? t('settings.save')}
      </Button>
      {children}
    </div>
  );
}

/** "Saved", shown after a change that saves at once. */
export function SavedNote({ shown, testId }: { shown: boolean; testId: string }) {
  const { t } = useI18n();
  return (
    <span role="status" data-testid={testId} className={shown ? 'text-xs text-ok' : 'sr-only'}>
      {shown ? t('settings.saved') : ''}
    </span>
  );
}

/** A switch: a checkbox with the switch role. */
export function Switch({ checked, onChange, label, testId, disabled, id }: { checked: boolean; onChange(on: boolean): void; label?: string; testId: string; disabled?: boolean; id?: string }) {
  return (
    <input
      id={id}
      type="checkbox"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      className="h-4 w-4 accent-accent"
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}

export interface ListRowProps {
  testId: string;
  /** Extra `data-*` attributes of the row, such as the row's ID. */
  data?: Readonly<Record<string, string>>;
  name: ReactNode;
  /** The count of the row (uses, open tasks), where one exists. */
  count?: ReactNode;
  /** Marks after the name (archived, read-only). */
  marks?: ReactNode;
  /** The accessible name and tooltip of the edit button; no edit button without `onEdit`. */
  editLabel: string;
  editTestId: string;
  onEdit?: (() => void) | undefined;
  /** The accessible name of the "more" button and of its menu. */
  moreLabel: string;
  moreTestId: string;
  entries: readonly MenuEntry[];
  /** Below the row: an open form, a message, the locations of a site. */
  children?: ReactNode;
  className?: string;
}

/** The one row form of the lists of Settings (`D-076` "Lists"). */
export function ListRow({ testId, data, name, count, marks, editLabel, editTestId, onEdit, moreLabel, moreTestId, entries, children, className }: ListRowProps) {
  const attributes = Object.fromEntries(Object.entries(data ?? {}).map(([k, v]) => [`data-${k}`, v]));
  return (
    <li data-testid={testId} {...attributes} className={cn('flex flex-col gap-1 border-b border-line py-1.5 last:border-b-0', className)}>
      <div className="flex min-h-8 items-center gap-2 text-[13px]">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          {name}
          {marks}
        </span>
        {count !== undefined ? <span className="flex-none text-xs text-muted">{count}</span> : null}
        {onEdit ? <IconButton label={editLabel} icon={Pencil} data-testid={editTestId} onClick={onEdit} /> : null}
        <MenuButton
          testId={moreTestId}
          menuTestId={`${moreTestId}-menu`}
          label={moreLabel}
          buttonLabel={moreLabel}
          buttonClassName={cn(buttonVariants({ variant: 'ghost', size: 'icon' }))}
          entries={entries}
          disabled={entries.length === 0}
        >
          <MoreHorizontal aria-hidden="true" size={16} />
        </MenuButton>
      </div>
      {children}
    </li>
  );
}

/** A list of `ListRow`s. */
export function ListRows({ testId, label, children }: { testId: string; label?: string; children: ReactNode }) {
  return (
    <ul data-testid={testId} aria-label={label} className="m-0 flex list-none flex-col rounded-md border border-line bg-surface px-2 p-0 empty:hidden">
      {children}
    </ul>
  );
}

/**
 * A centred dialog with a heading, in which a row is made or edited. Every row keeps its closed
 * dialogs in the page; only the open one carries the test ID.
 */
export function FormDialog({ open, onClose, title, testId, children }: { open: boolean; onClose(): void; title: string; testId: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onClose} labelledBy={titleId} {...(open ? { testId } : {})} className="w-[min(520px,calc(100vw-32px))]">
      <div className="flex flex-col gap-3 p-4">
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        {children}
      </div>
    </Dialog>
  );
}

/** The buttons at the foot of a dialog form: Cancel, then the primary button. */
export function DialogButtons({ onCancel, submitLabel, submitTestId, disabled }: { onCancel(): void; submitLabel: string; submitTestId: string; disabled?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex justify-end gap-1.5">
      <Button size="sm" data-testid="settings-dialog-cancel" onClick={onCancel}>
        {t('settings.cancel')}
      </Button>
      <Button type="submit" size="sm" variant="primary" data-testid={submitTestId} disabled={disabled}>
        {submitLabel}
      </Button>
    </div>
  );
}

/** The block of destructive actions at the end of a section (`D-076`). */
export function DangerBlock({ children, testId = 'settings-danger' }: { children: ReactNode; testId?: string }) {
  const { t } = useI18n();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-testid={testId} className="mt-2 flex flex-col gap-2 rounded-md border border-danger p-3">
      <h3 id={headingId} className="text-[13px] font-bold text-danger">
        {t('settings.danger.title')}
      </h3>
      {children}
    </section>
  );
}

/** One destructive action: what it replaces or removes, then its control. */
export function DangerAction({ text, children, testId }: { text: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId} className="flex flex-col gap-2 border-t border-line pt-2 first-of-type:border-t-0 first-of-type:pt-0">
      <p data-testid="danger-text" className="text-[13px] text-fg">
        {text}
      </p>
      <div className="flex flex-col gap-2">{children}</div>
    </div>
  );
}
