// The page of a person and the page of an organization (task T-014; spec § 6 "People &
// organizations … linked tasks", UC13). A person is edited with its fields and saved with one
// button; it goes to the trash after a confirmation in which Cancel has the focus first (as D-032).
// The person of a user ("me") cannot go to the trash. The page lists the live tasks the person owns
// and those that wait on the person. The organization page edits the name and kind and lists its people.
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { PagePath } from '../shell/breadcrumb.tsx';
import { type MessageKey, msg } from '@valmu/i18n';
import { ORGANIZATION_KINDS, type Organization, type OrganizationKind, type Person } from '@valmu/schema';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { fieldClass } from '../tasks/fields.tsx';
import { errorMessage } from '../tasks/TaskEditor.tsx';
import { usePeople, usePeopleWrites, usePersonTasks } from './data.ts';
import { draftOf, ORGANIZATION_KIND_LABELS, organizationPath, PersonFields, type PersonDraft, personPatch, personPath } from './PersonFields.tsx';
import { TaskLinks } from './TaskPeople.tsx';

const linkClass = 'font-medium text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

function BackLink() {
  const { t } = useI18n();
  return (
    <Link to="/people" data-testid="people-back" className={cn(linkClass, 'text-[13px]')}>
      {t('person.back')}
    </Link>
  );
}

/** "Move to trash?" with Cancel first. */
function TrashConfirm({ open, name, onCancel, onConfirm, testId }: { open: boolean; name: string; onCancel(): void; onConfirm(): void; testId: string }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={open} onClose={onCancel} labelledBy={titleId} testId={testId} className="w-[min(480px,calc(100vw-32px))]">
      <div className="flex flex-col gap-3 p-4">
        <h2 id={titleId} className="font-bold">
          {t('person.trash.title', { name })}
        </h2>
        <p className="text-sm">{t('person.trash.body')}</p>
        <div className="flex gap-2">
          <Button data-testid={`${testId}-cancel`} onClick={onCancel}>
            {t('task.cancel')}
          </Button>
          <Button variant="primary" data-testid={`${testId}-yes`} onClick={onConfirm}>
            {t('person.trash.confirm')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function PersonEditor({ person, isMe }: { person: Person; isMe: boolean }) {
  const { t } = useI18n();
  const writes = usePeopleWrites();
  const navigate = useNavigate();
  const [draft, setDraft] = useState<PersonDraft>(draftOf(person));
  const [error, setError] = useState<MessageKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const readOnly = person.deletedAt !== null;
  // A newer version from elsewhere is taken over while nothing here is changed.
  const [base, setBase] = useState(person);
  useEffect(() => {
    if (person.version !== base.version && Object.keys(personPatch(draft, base)).length === 0) {
      setBase(person);
      setDraft(draftOf(person));
    }
  }, [person, base, draft]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const patch = personPatch(draft, base);
    if (Object.keys(patch).length === 0) return;
    setError(null);
    setSaved(false);
    try {
      const updated = await writes.updatePerson(base, patch);
      setBase(updated);
      setDraft(draftOf(updated));
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const remove = async () => {
    setConfirm(false);
    try {
      await writes.removePerson(base);
      await navigate({ to: '/people' });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form data-testid="person-edit-form" data-version={base.version} noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
      {readOnly ? (
        <p role="status" className="text-[13px] text-danger">
          {t('person.inTrashNote')}
        </p>
      ) : null}
      <PersonFields draft={draft} onChange={setDraft} disabled={readOnly} />
      {readOnly ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" variant="primary" data-testid="person-save">
            {t('person.save')}
          </Button>
          {isMe ? (
            <span data-testid="person-is-me" className="text-[13px] text-muted">
              {t('person.isMeNote')}
            </span>
          ) : (
            <Button size="sm" data-testid="person-trash" aria-haspopup="dialog" onClick={() => setConfirm(true)}>
              {t('person.trash.button')}
            </Button>
          )}
          {saved ? (
            <span role="status" data-testid="person-saved" className="text-[13px] text-muted">
              {t('person.saved')}
            </span>
          ) : null}
        </div>
      )}
      {error ? (
        <p role="alert" data-testid="person-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      <TrashConfirm open={confirm} name={base.name} onCancel={() => setConfirm(false)} onConfirm={() => void remove()} testId="person-trash-confirm" />
    </form>
  );
}

function PersonTasks({ personId }: { personId: string }) {
  const { t } = useI18n();
  const { data } = usePersonTasks(personId);
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section data-testid="person-owned" className="flex min-w-0 flex-col gap-1.5">
        <h2 className="text-sm font-semibold">{t('person.tasks.owned')}</h2>
        <TaskLinks tasks={data?.owned} testId="person-owned-list" empty={msg('person.tasks.none')} />
      </section>
      <section data-testid="person-waiting" className="flex min-w-0 flex-col gap-1.5">
        <h2 className="text-sm font-semibold">{t('person.tasks.waiting')}</h2>
        <TaskLinks tasks={data?.waitingOn} testId="person-waiting-list" empty={msg('person.tasks.none')} showWaiting />
      </section>
    </div>
  );
}

export function PersonPage() {
  const { t } = useI18n();
  const { personId } = useParams({ strict: false }) as { personId: string };
  const { data } = usePeople();
  const person = data?.personById.get(personId);
  if (!data) return <p className="text-sm text-muted">{t('project.loading')}</p>;
  if (!person) return <h1 className="text-xl font-bold">{t('person.notFound')}</h1>;
  const organization = person.organizationId ? data.organizationById.get(person.organizationId) : undefined;
  return (
    <div data-testid="person-page" data-person-id={person.id} className="flex flex-col gap-4">
      {/* T-044: People & organizations › name. */}
      <PagePath parts={[{ label: t('nav.people'), to: '/people' }, { label: person.name }]} nav="people" />
      <BackLink />
      <div className="flex flex-wrap items-baseline gap-2">
        <h1 data-testid="person-heading" className="text-xl font-bold">
          {person.name}
        </h1>
        {organization ? (
          <Link to={organizationPath(organization.id)} data-testid="person-page-organization" className={linkClass}>
            {organization.name}
          </Link>
        ) : null}
      </div>
      <PersonEditor key={person.id} person={person} isMe={person.id === data.mePersonId} />
      <PersonTasks personId={person.id} />
    </div>
  );
}

function OrganizationEditor({ organization, people }: { organization: Organization; people: Person[] }) {
  const { t } = useI18n();
  const writes = usePeopleWrites();
  const navigate = useNavigate();
  const ids = { name: useId(), kind: useId() };
  const [base, setBase] = useState(organization);
  const [name, setName] = useState(organization.name);
  const [kind, setKind] = useState<OrganizationKind | ''>(organization.kind ?? '');
  const [error, setError] = useState<MessageKey | null>(null);
  const [saved, setSaved] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const readOnly = organization.deletedAt !== null;
  const dirty = name.trim() !== base.name || (kind === '' ? null : kind) !== base.kind;
  useEffect(() => {
    if (organization.version !== base.version && !dirty) {
      setBase(organization);
      setName(organization.name);
      setKind(organization.kind ?? '');
    }
  }, [organization, base, dirty]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || name.trim() === '') return;
    setError(null);
    setSaved(false);
    try {
      const updated = await writes.updateOrganization(base, { name, kind: kind === '' ? null : kind });
      setBase(updated);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const remove = async () => {
    setConfirm(false);
    try {
      await writes.removeOrganization(base);
      await navigate({ to: '/people' });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <>
      <form data-testid="organization-edit-form" data-version={base.version} onSubmit={(e) => void submit(e)} className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.name} className="text-xs font-semibold text-muted">
            {t('organization.field.name')}
          </label>
          <input id={ids.name} data-testid="organization-name" disabled={readOnly} className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.kind} className="text-xs font-semibold text-muted">
            {t('organization.field.kind')}
          </label>
          <select
            id={ids.kind}
            data-testid="organization-kind"
            disabled={readOnly}
            className={fieldClass}
            value={kind}
            onChange={(e) => setKind(ORGANIZATION_KINDS.find((k) => k === e.target.value) ?? '')}
          >
            <option value="">{t('organization.kind.none')}</option>
            {ORGANIZATION_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(ORGANIZATION_KIND_LABELS[k])}
              </option>
            ))}
          </select>
        </div>
        {readOnly ? null : (
          <>
            <Button type="submit" size="sm" variant="primary" data-testid="organization-save">
              {t('person.save')}
            </Button>
            <Button size="sm" data-testid="organization-trash" aria-haspopup="dialog" onClick={() => setConfirm(true)}>
              {t('person.trash.button')}
            </Button>
          </>
        )}
        {saved ? (
          <span role="status" data-testid="organization-saved" className="text-[13px] text-muted">
            {t('person.saved')}
          </span>
        ) : null}
      </form>
      {readOnly ? <p className="text-[13px] text-danger">{t('organization.inTrashNote')}</p> : null}
      {error ? (
        <p role="alert" data-testid="organization-error" className="text-[13px] text-danger">
          {t(error)}
        </p>
      ) : null}
      <section className="flex flex-col gap-1.5">
        <h2 className="text-sm font-semibold">{t('organization.people')}</h2>
        {people.length === 0 ? <p className="text-sm text-muted">{t('person.none')}</p> : null}
        <ul data-testid="organization-people" className="flex flex-col">
          {people.map((p) => (
            <li key={p.id} className="flex items-baseline gap-2 border-b border-line py-1 text-[13px]">
              <Link to={personPath(p.id)} className={linkClass}>
                {p.name}
              </Link>
              {p.role ? <span className="text-muted">{p.role}</span> : null}
            </li>
          ))}
        </ul>
      </section>
      <TrashConfirm open={confirm} name={base.name} onCancel={() => setConfirm(false)} onConfirm={() => void remove()} testId="organization-trash-confirm" />
    </>
  );
}

export function OrganizationPage() {
  const { t } = useI18n();
  const { organizationId } = useParams({ strict: false }) as { organizationId: string };
  const { data } = usePeople();
  const organization = data?.organizationById.get(organizationId);
  if (!data) return <p className="text-sm text-muted">{t('project.loading')}</p>;
  if (!organization) return <h1 className="text-xl font-bold">{t('organization.notFound')}</h1>;
  return (
    <div data-testid="organization-page" className="flex flex-col gap-4">
      <PagePath parts={[{ label: t('nav.people'), to: '/people' }, { label: organization.name }]} nav="people" />
      <BackLink />
      <h1 data-testid="organization-heading" className="text-xl font-bold">
        {organization.name}
      </h1>
      <OrganizationEditor key={organization.id} organization={organization} people={data.people.filter((p) => p.organizationId === organization.id)} />
    </div>
  );
}
