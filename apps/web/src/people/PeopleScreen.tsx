// The People & organizations screen (task T-014; spec § 6 "People & organizations: contacts, call
// orders, linked tasks and meetings", UC13): the list of people and the list of organizations, a
// name filter, and the forms that create them. A name opens the page of that person or organization
// (PersonPage.tsx), where it is edited, moved to the trash and its linked tasks are listed.
import { EmptyState } from '../components/EmptyState.tsx';
import { Link } from '@tanstack/react-router';
import type { MessageKey } from '@valmu/i18n';
import { ORGANIZATION_KINDS, type OrganizationKind } from '@valmu/schema';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { errorMessage } from '../tasks/TaskEditor.tsx';
import { usePeople, usePeopleWrites } from './data.ts';
import { ORGANIZATION_KIND_LABELS, organizationPath, PersonFields, type PersonDraft, personBody, personPath } from './PersonFields.tsx';

const linkClass = 'font-medium text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function NewPerson({ onDone }: { onDone(): void }) {
  const { t } = useI18n();
  const writes = usePeopleWrites();
  const [draft, setDraft] = useState<PersonDraft>({ name: '', organizationId: '', role: '', phone: '', email: '', notes: '' });
  const [error, setError] = useState<MessageKey | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (draft.name.trim() === '') return;
    setError(null);
    try {
      await writes.createPerson(personBody(draft));
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form data-testid="person-create-form" noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 rounded-md border border-line bg-surface p-3">
      <PersonFields draft={draft} onChange={setDraft} autoFocus />
      <div className="flex gap-1.5">
        <Button type="submit" size="sm" variant="primary" data-testid="person-create">
          {t('person.create')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t('task.cancel')}
        </Button>
      </div>
      {error ? (
        <p role="alert" data-testid="person-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}

function NewOrganization({ onDone }: { onDone(): void }) {
  const { t } = useI18n();
  const writes = usePeopleWrites();
  const ids = { name: useId(), kind: useId() };
  const [name, setName] = useState('');
  const [kind, setKind] = useState<OrganizationKind | ''>('');
  const [error, setError] = useState<MessageKey | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === '') return;
    setError(null);
    try {
      await writes.createOrganization({ name, kind: kind === '' ? null : kind });
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <form data-testid="organization-create-form" onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-2 rounded-md border border-line bg-surface p-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className="text-xs font-semibold text-muted">
          {t('organization.field.name')}
        </label>
        {/* biome-ignore lint/a11y/noAutofocus: the form opens to type the name */}
        <input id={ids.name} data-testid="organization-name" autoFocus className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.kind} className="text-xs font-semibold text-muted">
          {t('organization.field.kind')}
        </label>
        <select id={ids.kind} data-testid="organization-kind" className={fieldClass} value={kind} onChange={(e) => setKind(ORGANIZATION_KINDS.find((k) => k === e.target.value) ?? '')}>
          <option value="">{t('organization.kind.none')}</option>
          {ORGANIZATION_KINDS.map((k) => (
            <option key={k} value={k}>
              {t(ORGANIZATION_KIND_LABELS[k])}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" size="sm" variant="primary" data-testid="organization-create">
        {t('organization.create')}
      </Button>
      <Button size="sm" variant="ghost" onClick={onDone}>
        {t('task.cancel')}
      </Button>
      {error ? (
        <p role="alert" data-testid="organization-error" className="w-full text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
    </form>
  );
}

export function PeopleScreen() {
  const { t } = useI18n();
  const { data, isError } = usePeople();
  const filterId = useId();
  const [filter, setFilter] = useState('');
  const [adding, setAdding] = useState<'person' | 'organization' | null>(null);
  const needle = filter.trim().toLocaleLowerCase();
  const people = useMemo(() => {
    if (!data) return [];
    return data.people.filter((p) => {
      const organization = p.organizationId ? (data.organizationById.get(p.organizationId)?.name ?? '') : '';
      return [p.name, organization, p.role ?? '', p.email ?? ''].some((v) => v.toLocaleLowerCase().includes(needle));
    });
  }, [data, needle]);
  const organizations = useMemo(() => (data ? data.organizations.filter((o) => o.name.toLocaleLowerCase().includes(needle)) : []), [data, needle]);
  const members = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of data?.people ?? []) if (p.organizationId) counts.set(p.organizationId, (counts.get(p.organizationId) ?? 0) + 1);
    return counts;
  }, [data]);

  return (
    <div data-testid="people-screen" className="flex flex-col gap-4">
      <h1 className="text-xl font-bold">{t('nav.people')}</h1>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={filterId} className="text-xs text-muted">
          {t('person.filter')}
        </label>
        <input id={filterId} data-testid="people-filter" className={cn(fieldClass, 'w-64')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Button size="sm" variant="primary" data-testid="person-new" onClick={() => setAdding('person')}>
          {t('person.new')}
        </Button>
        <Button size="sm" data-testid="organization-new" onClick={() => setAdding('organization')}>
          {t('organization.new')}
        </Button>
      </div>
      {adding === 'person' ? <NewPerson onDone={() => setAdding(null)} /> : null}
      {adding === 'organization' ? <NewOrganization onDone={() => setAdding(null)} /> : null}
      {isError ? <p className="text-sm text-danger">{t('person.error.load')}</p> : null}

      <section aria-labelledby="people-heading" className="flex flex-col gap-1.5">
        <h2 id="people-heading" className="text-sm font-semibold">
          {t('person.heading', { count: people.length })}
        </h2>
        {/* T-043: "me" is always a person, so the list counts as empty while it has no one else. */}
        {data && needle === '' && people.every((p) => p.id === data.mePersonId) ? (
          <EmptyState
            testId="people-empty"
            level={3}
            heading={t('empty.people.heading')}
            text={t('empty.people.text')}
            action={
              <Button size="sm" data-testid="empty-person-new" onClick={() => setAdding('person')}>
                {t('person.new')}
              </Button>
            }
          />
        ) : data && people.length === 0 ? (
          <p className="text-sm text-muted">{t('person.none')}</p>
        ) : null}
        <ul data-testid="people-list" className="flex flex-col rounded-md border border-line">
          {people.map((p) => (
            <li key={p.id} data-testid="person-row" className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line bg-surface px-2 py-1 text-[13px]">
              <Link to={personPath(p.id)} data-testid="person-row-name" className={linkClass}>
                {p.name}
              </Link>
              {p.id === data?.mePersonId ? <span className="text-xs text-muted">{t('person.me')}</span> : null}
              {p.organizationId ? (
                <span data-testid="person-row-organization" className="text-muted">
                  {data?.organizationById.get(p.organizationId)?.name}
                </span>
              ) : null}
              {p.role ? <span className="text-muted">{p.role}</span> : null}
              {p.phone ? <span className="text-muted">{p.phone}</span> : null}
              {p.email ? <span className="text-muted">{p.email}</span> : null}
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="organizations-heading" className="flex flex-col gap-1.5">
        <h2 id="organizations-heading" className="text-sm font-semibold">
          {t('organization.heading', { count: organizations.length })}
        </h2>
        {data && organizations.length === 0 ? <p className="text-sm text-muted">{t('organization.none')}</p> : null}
        <ul data-testid="organizations-list" className="flex flex-col rounded-md border border-line">
          {organizations.map((o) => (
            <li key={o.id} data-testid="organization-row" className="flex flex-wrap items-baseline gap-x-3 border-b border-line bg-surface px-2 py-1 text-[13px]">
              <Link to={organizationPath(o.id)} data-testid="organization-row-name" className={linkClass}>
                {o.name}
              </Link>
              {o.kind ? <span className="text-muted">{t(ORGANIZATION_KIND_LABELS[o.kind])}</span> : null}
              <span className="text-muted">{t('organization.peopleCount', { count: members.get(o.id) ?? 0 })}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
