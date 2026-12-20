// The fields of a person (task T-014; spec UC13: name, organization, role, phone, email, notes),
// shared by the create form of the People screen and the person page, and the labels and paths of
// people and organizations.
import { type MessageKey, msg } from '@valmu/i18n';
import type { CreatePersonRequest, OrganizationKind, Person } from '@valmu/schema';
import { type ReactNode, useId } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { usePeople } from './data.ts';

export const ORGANIZATION_KIND_LABELS: Readonly<Record<OrganizationKind, MessageKey>> = {
  supplier: msg('organization.kind.supplier'),
  contractor: msg('organization.kind.contractor'),
  'internal-team': msg('organization.kind.internal-team'),
};

export const personPath = (id: string) => `/people/${id}`;
export const organizationPath = (id: string) => `/organizations/${id}`;

/** The text of the form; an empty text is "none". */
export interface PersonDraft {
  name: string;
  organizationId: string;
  role: string;
  phone: string;
  email: string;
  notes: string;
}

export function draftOf(p: Person): PersonDraft {
  return { name: p.name, organizationId: p.organizationId ?? '', role: p.role ?? '', phone: p.phone ?? '', email: p.email ?? '', notes: p.notes ?? '' };
}

/** The request body of a draft; the server stores an empty text as null. */
export function personBody(d: PersonDraft): CreatePersonRequest {
  return { name: d.name, organizationId: d.organizationId === '' ? null : d.organizationId, role: d.role, phone: d.phone, email: d.email, notes: d.notes };
}

/** The fields that differ from the stored person, as a patch. */
export function personPatch(d: PersonDraft, p: Person): Record<string, unknown> {
  const body = personBody(d);
  const before = personBody(draftOf(p));
  return Object.fromEntries(Object.entries(body).filter(([k, v]) => (typeof v === 'string' ? v.trim() : v) !== (before as Record<string, unknown>)[k]));
}

function Field({ label, children, htmlFor }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={htmlFor} className="text-xs font-semibold text-muted">
        {label}
      </label>
      {children}
    </div>
  );
}

export function PersonFields({ draft, onChange, autoFocus = false, disabled = false }: { draft: PersonDraft; onChange(d: PersonDraft): void; autoFocus?: boolean; disabled?: boolean }) {
  const { t } = useI18n();
  const { data } = usePeople();
  const ids = { name: useId(), organization: useId(), role: useId(), phone: useId(), email: useId(), notes: useId() };
  const set = (key: keyof PersonDraft) => (e: { target: { value: string } }) => onChange({ ...draft, [key]: e.target.value });
  const current = draft.organizationId ? data?.organizationById.get(draft.organizationId) : undefined;
  // A person in an organization that is in the trash keeps it, so it is offered too.
  const organizations = [...(data?.organizations ?? []), ...(current && current.deletedAt !== null ? [current] : [])];
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label={t('person.field.name')} htmlFor={ids.name}>
        {/* biome-ignore lint/a11y/noAutofocus: the form opens to type the name */}
        <input id={ids.name} data-testid="person-name" autoFocus={autoFocus} disabled={disabled} className={fieldClass} value={draft.name} onChange={set('name')} />
      </Field>
      <Field label={t('person.field.organization')} htmlFor={ids.organization}>
        <select id={ids.organization} data-testid="person-organization" disabled={disabled} className={fieldClass} value={draft.organizationId} onChange={set('organizationId')}>
          <option value="">{t('person.organization.none')}</option>
          {organizations.map((o) => (
            <option key={o.id} value={o.id}>
              {o.deletedAt === null ? o.name : `${o.name} (${t('person.inTrash')})`}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('person.field.role')} htmlFor={ids.role}>
        <input id={ids.role} data-testid="person-role" disabled={disabled} className={fieldClass} value={draft.role} onChange={set('role')} />
      </Field>
      <Field label={t('person.field.phone')} htmlFor={ids.phone}>
        <input id={ids.phone} type="tel" data-testid="person-phone" disabled={disabled} className={fieldClass} value={draft.phone} onChange={set('phone')} />
      </Field>
      <Field label={t('person.field.email')} htmlFor={ids.email}>
        <input id={ids.email} type="email" data-testid="person-email" disabled={disabled} className={fieldClass} value={draft.email} onChange={set('email')} />
      </Field>
      <div className="sm:col-span-2">
        <Field label={t('person.field.notes')} htmlFor={ids.notes}>
          <textarea id={ids.notes} data-testid="person-notes" rows={4} disabled={disabled} className={cn(fieldClass, 'py-1.5')} value={draft.notes} onChange={set('notes')} />
        </Field>
      </div>
    </div>
  );
}
