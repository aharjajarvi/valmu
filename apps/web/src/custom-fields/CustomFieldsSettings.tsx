// Settings → Custom fields (task T-023; spec UC33 "Settings → Custom fields: add, rename, reorder,
// archive, delete, and choose which item types a field appears on", § 6 Settings "custom fields").
// The section is shown while the feature `custom-fields` is on in the active workspace.
// T-047 (`D-076`): a row shows the field's name, its item types and count, an edit button and a
// "more" menu with move up, move down, archive and delete; a new field and an edit are made in a dialog.
import { type MessageKey, msg } from '@valmu/i18n';
import { CUSTOM_FIELD_TYPES, type CustomField, type CustomFieldType, isUrlTemplate } from '@valmu/schema';
import { Plus } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useRowWrites } from '../lib/row-writes.ts';
import { cn } from '../lib/utils.ts';
import { DialogButtons, FormDialog, ListRow, ListRows, SettingsPage } from '../settings/parts.tsx';
import { fieldClass } from '../tasks/fields.tsx';
import { customFieldErrorMessage, useCustomFields, useFieldWrites } from './data.ts';

export const FIELD_TYPE_LABELS: Readonly<Record<CustomFieldType, MessageKey>> = {
  project: msg('tree.kind.project'),
  area: msg('tree.kind.area'),
  task: msg('trash.type.task'),
  note: msg('note.type.note'),
  meeting: msg('meeting.type'),
};

/** Whether a URL template field is acceptable: empty (none) or `http(s)://…{value}…`. */
function templateOk(value: string): boolean {
  return value.trim() === '' || isUrlTemplate(value.trim());
}

/** The fields of one field's form: name, item types and URL template. */
function FieldForm({
  initial,
  submitLabel,
  testId,
  onSave,
  onCancel,
}: {
  initial?: CustomField;
  submitLabel: string;
  testId: string;
  onSave(body: { name: string; appliesTo: CustomFieldType[]; urlTemplate: string | null }): Promise<boolean>;
  onCancel(): void;
}) {
  const { t } = useI18n();
  const ids = { name: useId(), template: useId(), types: useId() };
  const [name, setName] = useState(initial?.name ?? '');
  const [types, setTypes] = useState<CustomFieldType[]>(initial?.appliesTo ?? ['task']);
  const [template, setTemplate] = useState(initial?.urlTemplate ?? '');
  const ready = name.trim() !== '' && types.length > 0 && templateOk(template);
  return (
    <form
      data-testid={testId}
      className="flex flex-col gap-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ready) void onSave({ name, appliesTo: types, urlTemplate: template.trim() === '' ? null : template.trim() });
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className="text-xs font-semibold text-muted">
          {t('customFields.settings.name')}
        </label>
        <input id={ids.name} data-testid="cf-field-name" className={fieldClass} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.template} className="text-xs font-semibold text-muted">
          {t('customFields.settings.template')}
        </label>
        <input
          id={ids.template}
          data-testid="cf-field-template"
          placeholder={t('customFields.settings.templatePlaceholder')}
          className={cn(fieldClass, 'min-w-0')}
          maxLength={1000}
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
        />
      </div>
      <fieldset aria-labelledby={ids.types} className="flex flex-wrap items-center gap-2 text-[13px]">
        <span id={ids.types} className="text-xs font-semibold text-muted">
          {t('customFields.settings.types')}
        </span>
        {CUSTOM_FIELD_TYPES.map((type) => (
          <label key={type} className="flex items-center gap-1">
            <input
              type="checkbox"
              data-testid={`cf-field-type-${type}`}
              checked={types.includes(type)}
              onChange={(e) => setTypes(e.target.checked ? CUSTOM_FIELD_TYPES.filter((x) => x === type || types.includes(x)) : types.filter((x) => x !== type))}
            />
            {t(FIELD_TYPE_LABELS[type])}
          </label>
        ))}
      </fieldset>
      {!templateOk(template) ? (
        <p role="alert" className="text-xs text-danger">
          {t('customFields.settings.templateInvalid')}
        </p>
      ) : null}
      <DialogButtons onCancel={onCancel} submitLabel={submitLabel} submitTestId="cf-field-save" disabled={!ready} />
    </form>
  );
}

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** A write of a field row, given the version to send. */
type SendAt = (version: number) => Promise<CustomField>;

function FieldRow({ field, index, fields, run }: { field: CustomField; index: number; fields: readonly CustomField[]; run: Run }) {
  const { t } = useI18n();
  const writes = useFieldWrites();
  const [editing, setEditing] = useState(false);
  // As a tag row (TagsSettings.tsx): the writes of the row are chained, so a click sent before the
  // previous click's answer has arrived goes after it, with its version (CI run 43630581068); the
  // edit form starts from the field as it is when it opens and is not rebuilt by a refetch (it was
  // keyed by the version), and its save sends that version, so a change made elsewhere meanwhile is
  // refused as a conflict. A save closes only the form it was sent from.
  const rowWrites = useRowWrites();
  const [base, setBase] = useState(field.version);
  const opened = useRef(0);
  const at = (version: number) => ({ id: field.id, version });
  const send = (seen: number, action: SendAt) => rowWrites.write(field.id, seen, action);
  const openEdit = () => {
    opened.current++;
    setBase(rowWrites.version(field.id, field.version));
    setEditing(true);
  };
  const close = () => {
    opened.current++;
    setEditing(false);
  };
  const afterFor = (step: -1 | 1): string | null => (step === -1 ? (index >= 2 ? (fields[index - 2]?.id ?? null) : null) : (fields[index + 1]?.id ?? null));
  return (
    <ListRow
      testId="cf-field-row"
      data={{ 'field-id': field.id }}
      name={
        <>
          <span data-testid="cf-field-row-name" className="font-semibold">
            {field.name}
          </span>
          <span data-testid="cf-field-row-types" className="text-xs text-muted">
            {field.appliesTo.map((x) => t(FIELD_TYPE_LABELS[x])).join(', ')}
          </span>
        </>
      }
      marks={field.archivedAt ? <span className="text-xs text-warn">{t('customFields.settings.archived')}</span> : null}
      count={<span data-testid="cf-field-row-uses">{t('customFields.settings.uses', { count: field.uses })}</span>}
      editLabel={t('settings.customFields.edit', { name: field.name })}
      editTestId="cf-field-edit"
      onEdit={openEdit}
      moreLabel={t('settings.customFields.more', { name: field.name })}
      moreTestId="cf-field-more"
      entries={[
        { id: 'up', label: t('settings.moveUp'), testId: 'cf-field-up', disabled: index === 0, onSelect: () => void run(() => send(field.version, (v) => writes.move(at(v), afterFor(-1)))) },
        {
          id: 'down',
          label: t('settings.moveDown'),
          testId: 'cf-field-down',
          disabled: index === fields.length - 1,
          onSelect: () => void run(() => send(field.version, (v) => writes.move(at(v), afterFor(1)))),
        },
        {
          id: 'archive',
          label: field.archivedAt === null ? t('customFields.settings.archive') : t('customFields.settings.unarchive'),
          testId: 'cf-field-archive',
          onSelect: () => void run(() => send(field.version, (v) => writes.update(at(v), { archived: field.archivedAt === null }))),
        },
        { id: 'delete', label: t('customFields.settings.delete'), testId: 'cf-field-delete', onSelect: () => void run(() => send(field.version, (v) => writes.remove(at(v)))) },
      ]}
    >
      <FormDialog open={editing} onClose={close} title={t('settings.customFields.edit', { name: field.name })} testId="cf-field-edit-dialog">
        {editing ? (
          <FieldForm
            initial={field}
            testId="cf-field-edit-form"
            submitLabel={t('customFields.save')}
            onCancel={close}
            onSave={(body) => {
              const form = opened.current;
              return run(async () => {
                await send(base, (v) => writes.update(at(v), body));
                if (opened.current === form) close();
              });
            }}
          />
        ) : null}
      </FormDialog>
    </ListRow>
  );
}

export function CustomFieldsSettings() {
  const { t } = useI18n();
  const { fields, enabled } = useCustomFields();
  const writes = useFieldWrites();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  if (!enabled) return null;
  const run: Run = async (action) => {
    setError(null);
    setStatus(null);
    try {
      await action();
      setStatus(t('customFields.settings.saved'));
      return true;
    } catch (err) {
      setError(t(customFieldErrorMessage(err)));
      return false;
    }
  };
  const list = fields ?? [];
  return (
    <SettingsPage id="custom-fields" testId="settings-custom-fields" intro={t('customFields.settings.intro')}>
      <div>
        <Button size="sm" variant="primary" data-testid="cf-field-new-open" onClick={() => setCreating(true)}>
          <Plus aria-hidden="true" size={14} />
          {t('customFields.settings.new')}
        </Button>
      </div>
      {error ? (
        <p role="alert" data-testid="cf-settings-error" className="text-[13px] text-danger">
          {error}
        </p>
      ) : null}
      <p role="status" data-testid="cf-settings-status" className={status ? 'text-xs text-muted' : 'sr-only'}>
        {status ?? ''}
      </p>
      {fields && fields.length === 0 ? <p className="text-[13px] text-muted">{t('customFields.settings.empty')}</p> : null}
      <ListRows testId="cf-field-list">
        {list.map((f, i) => (
          <FieldRow key={f.id} field={f} index={i} fields={list} run={run} />
        ))}
      </ListRows>
      <FormDialog open={creating} onClose={() => setCreating(false)} title={t('customFields.settings.new')} testId="cf-field-new-dialog">
        {creating ? (
          <FieldForm
            testId="cf-field-new-form"
            submitLabel={t('customFields.settings.create')}
            onCancel={() => setCreating(false)}
            onSave={(body) =>
              run(() => writes.create(body)).then((ok) => {
                if (ok) setCreating(false);
                return ok;
              })
            }
          />
        ) : null}
      </FormDialog>
    </SettingsPage>
  );
}
