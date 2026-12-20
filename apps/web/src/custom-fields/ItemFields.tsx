// Custom fields and links on an item (task T-023; spec UC33): the values of the fields that appear on
// the item's type, empty ones behind "add field", a value rendered as a link when its field has a URL
// template (the value URL-encoded) or when it is itself a URL; and the links of a project, area, note
// or meeting: a URL opens in a new tab, a file or folder is opened by the server with the operating
// system (local mode), and its root and path are shown with a copy button. Nothing is shown while the
// feature `custom-fields` is off (spec § 3.1).
import { type MessageKey, msg } from '@valmu/i18n';
import {
  type CustomField,
  type CustomFieldEntity,
  type CustomFieldType,
  type CustomFieldValue,
  customFieldHref,
  RESOURCE_LINK_KINDS,
  type ResourceLink,
  type ResourceLinkKind,
  type ResourceLinkOwner,
  type ResourceLinkTarget,
} from '@valmu/schema';
import { type FormEvent, useId, useState } from 'react';
import { useFileRoots } from '../attachments/data.ts';
import { ArrowDown, ArrowUp, Check, Copy, Pencil, Trash2, X } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { customFieldErrorMessage, useCustomFieldValues, useCustomFields, useCustomFieldsEnabled, useFieldWrites, useLinks, useLinkWrites } from './data.ts';

/** A value as the item shows it: a link (new tab) when it has one, else text. */
export function FieldValue({ field, value, testId }: { field: Pick<CustomField, 'urlTemplate'>; value: string; testId: string }) {
  const href = customFieldHref(field.urlTemplate, value);
  if (href === null) return <span data-testid={testId}>{value}</span>;
  return (
    <a data-testid={testId} href={href} target="_blank" rel="noopener noreferrer" className="break-all text-accent underline">
      {value}
    </a>
  );
}

function FieldRow({
  field,
  value,
  entity,
  entityId,
  readOnly,
  onError,
}: {
  field: CustomField;
  value: CustomFieldValue;
  entity: CustomFieldEntity;
  entityId: string;
  readOnly: boolean;
  onError(key: MessageKey | null): void;
}) {
  const { t } = useI18n();
  const writes = useFieldWrites();
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value.value);
  const save = async (next: string) => {
    onError(null);
    try {
      await writes.setValue(field.id, entity, entityId, next, value);
      setEditing(false);
    } catch (err) {
      onError(customFieldErrorMessage(err));
    }
  };
  return (
    <li data-testid="cf-row" data-field-id={field.id} className="flex flex-wrap items-center gap-1.5 text-[13px]">
      <label htmlFor={inputId} className="min-w-28 text-xs font-semibold text-muted">
        {field.name}
      </label>
      {editing ? (
        <form
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void save(text);
          }}
        >
          <input id={inputId} data-testid="cf-input" className={cn(fieldClass, 'min-w-0 flex-1')} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
          <Button type="submit" size="sm" variant="primary" data-testid="cf-save">
            {t('customFields.save')}
          </Button>
          <Button size="sm" onClick={() => setEditing(false)}>
            {t('customFields.cancel')}
          </Button>
        </form>
      ) : (
        <>
          <span className="min-w-0 flex-1">
            <FieldValue field={field} value={value.value} testId="cf-value" />
          </span>
          {readOnly ? null : (
            <>
              {field.archivedAt === null ? (
                <IconButton
                  icon={Pencil}
                  data-testid="cf-edit"
                  label={t('customFields.edit', { name: field.name })}
                  onClick={() => {
                    setText(value.value);
                    setEditing(true);
                  }}
                />
              ) : null}
              <IconButton icon={X} data-testid="cf-clear" label={t('customFields.clear', { name: field.name })} onClick={() => void save('')} />
            </>
          )}
        </>
      )}
    </li>
  );
}

/** The custom fields of one item. `type` is what the fields' item types are matched against. */
export function CustomFieldsSection({ entity, entityId, type, readOnly = false }: { entity: CustomFieldEntity; entityId: string; type: CustomFieldType; readOnly?: boolean }) {
  const { t } = useI18n();
  const { fields, enabled } = useCustomFields();
  const values = useCustomFieldValues(entity, entityId);
  const writes = useFieldWrites();
  const ids = { heading: useId(), add: useId(), value: useId() };
  const [adding, setAdding] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  if (!enabled || !fields) return null;
  const mine = fields.filter((f) => f.appliesTo.includes(type));
  const byField = new Map((values ?? []).map((v) => [v.fieldId, v]));
  const shown = mine.filter((f) => byField.has(f.id));
  // "add field": the fields of this type without a value; an archived field takes no new value.
  const addable = mine.filter((f) => !byField.has(f.id) && f.archivedAt === null);
  if (shown.length === 0 && (addable.length === 0 || readOnly)) return null;
  const add = async () => {
    if (adding === '' || text.trim() === '') return;
    setError(null);
    try {
      await writes.setValue(adding, entity, entityId, text, null);
      setAdding('');
      setText('');
    } catch (err) {
      setError(customFieldErrorMessage(err));
    }
  };
  return (
    <section aria-labelledby={ids.heading} data-testid="cf-section" className="flex flex-col gap-1.5">
      <h3 id={ids.heading} className="text-xs font-semibold text-muted">
        {t('customFields.title')}
      </h3>
      {shown.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {shown.map((f) => {
            const v = byField.get(f.id);
            return v ? <FieldRow key={`${f.id}:${v.version}`} field={f} value={v} entity={entity} entityId={entityId} readOnly={readOnly} onError={setError} /> : null;
          })}
        </ul>
      ) : null}
      {!readOnly && addable.length > 0 ? (
        <form
          data-testid="cf-add-form"
          className="flex flex-wrap items-center gap-1.5"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void add();
          }}
        >
          <label htmlFor={ids.add} className="sr-only">
            {t('customFields.add')}
          </label>
          <select id={ids.add} data-testid="cf-add" className={fieldClass} value={adding} onChange={(e) => setAdding(e.target.value)}>
            <option value="">{t('customFields.add')}</option>
            {addable.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
          {adding !== '' ? (
            <>
              <label htmlFor={ids.value} className="sr-only">
                {t('customFields.value')}
              </label>
              <input id={ids.value} data-testid="cf-add-value" className={cn(fieldClass, 'min-w-0 flex-1')} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
              <Button type="submit" size="sm" variant="primary" data-testid="cf-add-save" disabled={text.trim() === ''}>
                {t('customFields.save')}
              </Button>
            </>
          ) : null}
        </form>
      ) : null}
      {error ? (
        <p role="alert" data-testid="cf-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </section>
  );
}

// --- links --------------------------------------------------------------------------------------

const KIND_LABELS: Readonly<Record<ResourceLinkKind, MessageKey>> = {
  url: msg('links.kind.url'),
  file: msg('links.kind.file'),
  folder: msg('links.kind.folder'),
};

/** Runs a write and reports whether it succeeded. */
type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** The form of a new link, or of a link being changed. */
function LinkForm({ initial, onSave, onCancel, testId }: { initial?: ResourceLink; onSave(label: string, target: ResourceLinkTarget): Promise<boolean>; onCancel?(): void; testId: string }) {
  const { t } = useI18n();
  const { roots } = useFileRoots();
  const ids = { label: useId(), kind: useId(), url: useId(), root: useId(), path: useId() };
  const [label, setLabel] = useState(initial?.label ?? '');
  const [kind, setKind] = useState<ResourceLinkKind>(initial?.kind ?? 'url');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [root, setRoot] = useState(initial?.fileRoot ?? '');
  const [path, setPath] = useState(initial?.path ?? '');
  const rootNames = [...new Set([...(roots ?? []).map((r) => r.name), ...(initial?.fileRoot ? [initial.fileRoot] : [])])];
  const chosenRoot = root !== '' ? root : (rootNames[0] ?? '');
  const ready = label.trim() !== '' && (kind === 'url' ? url.trim() !== '' : chosenRoot !== '' && path.trim() !== '');
  return (
    <form
      data-testid={testId}
      className="flex flex-wrap items-center gap-1.5"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!ready) return;
        const target: ResourceLinkTarget = kind === 'url' ? { kind, url: url.trim() } : { kind, root: chosenRoot, path: path.trim() };
        void onSave(label, target).then((saved) => {
          if (saved && !initial) {
            setLabel('');
            setUrl('');
            setPath('');
          }
        });
      }}
    >
      <label htmlFor={ids.label} className="text-xs text-muted">
        {t('links.label')}
      </label>
      <input id={ids.label} data-testid="link-label" className={cn(fieldClass, 'w-40')} maxLength={200} value={label} onChange={(e) => setLabel(e.target.value)} />
      <label htmlFor={ids.kind} className="sr-only">
        {t('links.kind')}
      </label>
      <select id={ids.kind} data-testid="link-kind" className={fieldClass} value={kind} onChange={(e) => setKind(RESOURCE_LINK_KINDS.find((k) => k === e.target.value) ?? 'url')}>
        {RESOURCE_LINK_KINDS.map((k) => (
          <option key={k} value={k}>
            {t(KIND_LABELS[k])}
          </option>
        ))}
      </select>
      {kind === 'url' ? (
        <>
          <label htmlFor={ids.url} className="sr-only">
            {t('links.url')}
          </label>
          <input id={ids.url} data-testid="link-url" className={cn(fieldClass, 'min-w-0 flex-1')} maxLength={2000} value={url} onChange={(e) => setUrl(e.target.value)} />
        </>
      ) : rootNames.length === 0 ? (
        <span className="text-xs text-muted">{t('links.noRoots')}</span>
      ) : (
        <>
          <label htmlFor={ids.root} className="text-xs text-muted">
            {t('links.root')}
          </label>
          <select id={ids.root} data-testid="link-root" className={fieldClass} value={chosenRoot} onChange={(e) => setRoot(e.target.value)}>
            {rootNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <label htmlFor={ids.path} className="text-xs text-muted">
            {t('links.path')}
          </label>
          <input id={ids.path} data-testid="link-path" className={cn(fieldClass, 'min-w-0 flex-1')} maxLength={1000} value={path} onChange={(e) => setPath(e.target.value)} />
        </>
      )}
      <Button type="submit" size="sm" variant="primary" data-testid="link-save" disabled={!ready}>
        {initial ? t('customFields.save') : t('links.add')}
      </Button>
      {onCancel ? (
        <Button size="sm" onClick={onCancel}>
          {t('customFields.cancel')}
        </Button>
      ) : null}
    </form>
  );
}

function LinkRow({
  link,
  index,
  links,
  readOnly,
  onError,
}: {
  link: ResourceLink;
  index: number;
  links: readonly ResourceLink[];
  readOnly: boolean;
  onError(key: MessageKey | null): void;
}) {
  const { t } = useI18n();
  const writes = useLinkWrites();
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const run: Run = async (action) => {
    onError(null);
    try {
      await action();
      return true;
    } catch (err) {
      onError(customFieldErrorMessage(err));
      return false;
    }
  };
  const where = link.fileRoot !== null && link.path !== null ? `${link.fileRoot}: ${link.path}` : '';
  const afterFor = (step: -1 | 1): string | null => {
    // Moving up one place puts it after the one two places up (or first); down, after the next one.
    if (step === -1) return index >= 2 ? (links[index - 2]?.id ?? null) : null;
    return links[index + 1]?.id ?? null;
  };
  if (editing) {
    return (
      <li data-testid="link-row" data-link-id={link.id}>
        <LinkForm
          initial={link}
          testId="link-edit-form"
          onCancel={() => setEditing(false)}
          onSave={(label, target) =>
            run(async () => {
              await writes.update(link, { label, target });
              setEditing(false);
            })
          }
        />
      </li>
    );
  }
  return (
    <li data-testid="link-row" data-link-id={link.id} data-kind={link.kind} className="flex flex-wrap items-center gap-1.5 text-[13px]">
      <span className="text-xs text-muted">{t(KIND_LABELS[link.kind])}</span>
      {link.kind === 'url' && link.url ? (
        <a data-testid="link-anchor" href={link.url} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline">
          {link.label}
        </a>
      ) : (
        <>
          <button
            type="button"
            data-testid="link-open"
            disabled={link.state !== 'ok'}
            title={t('links.open', { label: link.label })}
            onClick={() => void run(() => writes.open(link))}
            className="font-medium text-accent underline disabled:text-muted disabled:no-underline"
          >
            {link.label}
          </button>
          <code data-testid="link-path-text" className="break-all text-xs text-muted">
            {where}
          </code>
          <IconButton
            icon={copied ? Check : Copy}
            data-testid="link-copy"
            data-copied={copied}
            label={copied ? t('links.copied') : t('links.copy', { label: link.label })}
            onClick={() => {
              void navigator.clipboard
                ?.writeText(where)
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
          />
          {link.state !== 'ok' ? (
            <span data-testid="link-state" className="text-xs text-warn">
              {link.state === 'outside' ? t('files.state.outside') : t('files.state.missing')}
            </span>
          ) : null}
        </>
      )}
      {readOnly ? null : (
        <span className="ml-auto flex gap-1">
          <IconButton icon={ArrowUp} label={t('links.moveUp', { label: link.label })} disabled={index === 0} onClick={() => void run(() => writes.move(link, afterFor(-1)))} />
          <IconButton
            icon={ArrowDown}
            label={t('links.moveDown', { label: link.label })}
            disabled={index === links.length - 1}
            onClick={() => void run(() => writes.move(link, afterFor(1)))}
          />
          <IconButton icon={Pencil} data-testid="link-edit" label={t('icon.link.edit', { label: link.label })} onClick={() => setEditing(true)} />
          <IconButton icon={Trash2} data-testid="link-delete" label={t('links.delete', { label: link.label })} onClick={() => void run(() => writes.remove(link))} />
        </span>
      )}
    </li>
  );
}

/** The links of a project, area, note or meeting. */
export function LinksSection({ owner, readOnly = false }: { owner: ResourceLinkOwner; readOnly?: boolean }) {
  const { t } = useI18n();
  const enabled = useCustomFieldsEnabled();
  const links = useLinks(owner);
  const writes = useLinkWrites();
  const heading = useId();
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  if (!enabled || !links) return null;
  if (links.length === 0 && readOnly) return null;
  return (
    <section aria-labelledby={heading} data-testid="links-section" className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <h3 id={heading} className="text-xs font-semibold text-muted">
          {t('links.title')}
        </h3>
        {readOnly ? null : (
          <Button size="sm" data-testid="link-new" aria-expanded={adding} onClick={() => setAdding(!adding)}>
            {t('links.new')}
          </Button>
        )}
      </div>
      {links.length > 0 ? (
        <ul data-testid="link-list" className="flex flex-col gap-1">
          {links.map((l, i) => (
            <LinkRow key={`${l.id}:${l.version}`} link={l} index={i} links={links} readOnly={readOnly} onError={setError} />
          ))}
        </ul>
      ) : null}
      {adding && !readOnly ? (
        <LinkForm
          testId="link-new-form"
          onSave={async (label, target) => {
            setError(null);
            try {
              await writes.create(owner, label, target);
              return true;
            } catch (err) {
              setError(customFieldErrorMessage(err));
              return false;
            }
          }}
        />
      ) : null}
      {error ? (
        <p role="alert" data-testid="link-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </section>
  );
}

/** Fields and links of a project, area, note or meeting, in a box under its header. */
export function ItemFieldsAndLinks({
  entity,
  entityId,
  type,
  readOnly = false,
}: {
  entity: 'container' | 'note' | 'meeting';
  entityId: string;
  type: CustomFieldType;
  readOnly?: boolean;
}) {
  const enabled = useCustomFieldsEnabled();
  if (!enabled) return null;
  return (
    <div data-testid="item-fields-links" className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface px-3.5 py-2.5 empty:hidden">
      <CustomFieldsSection entity={entity} entityId={entityId} type={type} readOnly={readOnly} />
      <LinksSection owner={{ entity, id: entityId }} readOnly={readOnly} />
    </div>
  );
}
