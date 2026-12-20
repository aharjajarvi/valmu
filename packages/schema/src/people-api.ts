// The HTTP contract of people and organizations (task T-014; spec UC13, § 5 `Organization ─<
// Person`), shared by the server, the client and the tests. Every route is under
// `/api/w/:workspaceId/`; the task file docs/tasks/T-014.md lists them. People and organizations are
// core (spec § 3.1 "Always on"), so no route is behind a feature toggle.
import { z } from 'zod';
import { EntityId } from './container-api.ts';

export const PERSON_NAME_MAX = 200;
export const ORGANIZATION_NAME_MAX = 200;
export const PERSON_ROLE_MAX = 200;
export const PERSON_PHONE_MAX = 50;
export const PERSON_EMAIL_MAX = 254;
export const PERSON_NOTES_MAX = 100_000;

/** `organization.kind` (spec UC13: supplier, contractor, internal team). */
export const ORGANIZATION_KINDS = ['supplier', 'contractor', 'internal-team'] as const;
export type OrganizationKind = (typeof ORGANIZATION_KINDS)[number];

// biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A one-line text: trimmed, 1 to `max` characters, no control characters. */
function lineSchema(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((s) => !CONTROL.test(s), 'one line without control characters');
}

/** An optional one-line text: an empty one is stored as null. */
function optionalLine(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .refine((s) => !CONTROL.test(s), 'one line without control characters')
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .optional();
}

export const PersonName = lineSchema(PERSON_NAME_MAX);
export const OrganizationName = lineSchema(ORGANIZATION_NAME_MAX);

/** An email address: something before and after one `@`, no spaces. Empty is no address. */
const Email = z
  .string()
  .trim()
  .max(PERSON_EMAIL_MAX)
  .refine((s) => s === '' || /^[^\s@]+@[^\s@]+$/.test(s), 'expected an email address like name@example.com')
  .transform((s) => (s === '' ? null : s))
  .nullable()
  .optional();

/** Notes: any text with line breaks; an empty one is stored as null. */
const Notes = z
  .string()
  .max(PERSON_NOTES_MAX)
  .transform((s) => (s.trim() === '' ? null : s))
  .nullable()
  .optional();

/** An organization as the API returns it. */
export const Organization = z.object({
  id: EntityId,
  name: z.string(),
  kind: z.enum(ORGANIZATION_KINDS).nullable(),
  /** Optimistic-lock version; send it back as `expectedVersion`. */
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  /** Set when the organization is in the trash. */
  deletedAt: z.string().nullable(),
});
export type Organization = z.infer<typeof Organization>;

/** A person as the API returns it. */
export const Person = z.object({
  id: EntityId,
  name: z.string(),
  /** The organization; it may be in the trash. */
  organizationId: z.string().nullable(),
  role: z.string().nullable(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  notes: z.string().nullable(),
  /** The instance user this person is; set for "me" (spec § 5). */
  userId: z.string().nullable(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
  deletedAt: z.string().nullable(),
});
export type Person = z.infer<typeof Person>;

/**
 * `GET /api/w/:id/people`: every person and organization of the workspace, those in the trash
 * included (so a task can still name them), each sorted by name. `mePersonId` is the live person
 * of the current user, or null.
 */
export const PeopleResponse = z.object({
  people: z.array(Person),
  organizations: z.array(Organization),
  mePersonId: z.string().nullable(),
});
export type PeopleResponse = z.infer<typeof PeopleResponse>;

/** `GET`, `POST`, `PATCH`, `DELETE /api/w/:id/people/:personId`. */
export const PersonResponse = z.object({ person: Person });
export type PersonResponse = z.infer<typeof PersonResponse>;

/** `GET`, `POST`, `PATCH`, `DELETE /api/w/:id/organizations/:organizationId`. */
export const OrganizationResponse = z.object({ organization: Organization });
export type OrganizationResponse = z.infer<typeof OrganizationResponse>;

const ExpectedVersion = z.number().int().positive();

/** `POST /api/w/:id/people`: a person with or without an organization (C1). */
export const CreatePersonRequest = z.strictObject({
  name: PersonName,
  organizationId: EntityId.nullable().optional(),
  role: optionalLine(PERSON_ROLE_MAX),
  phone: optionalLine(PERSON_PHONE_MAX),
  email: Email,
  notes: Notes,
});
export type CreatePersonRequest = z.input<typeof CreatePersonRequest>;

/** `PATCH /api/w/:id/people/:personId`. `null` (or an empty text) clears an optional value. */
export const UpdatePersonRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: PersonName.optional(),
    organizationId: EntityId.nullable().optional(),
    role: optionalLine(PERSON_ROLE_MAX),
    phone: optionalLine(PERSON_PHONE_MAX),
    email: Email,
    notes: Notes,
  })
  .refine((r) => Object.keys(r).some((k) => k !== 'expectedVersion'), 'give at least one value to change');
export type UpdatePersonRequest = z.input<typeof UpdatePersonRequest>;

/** `POST /api/w/:id/organizations`. */
export const CreateOrganizationRequest = z.strictObject({
  name: OrganizationName,
  kind: z.enum(ORGANIZATION_KINDS).nullable().optional(),
});
export type CreateOrganizationRequest = z.input<typeof CreateOrganizationRequest>;

/** `PATCH /api/w/:id/organizations/:organizationId`. */
export const UpdateOrganizationRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: OrganizationName.optional(),
    kind: z.enum(ORGANIZATION_KINDS).nullable().optional(),
  })
  .refine((r) => Object.keys(r).some((k) => k !== 'expectedVersion'), 'give at least one value to change');
export type UpdateOrganizationRequest = z.input<typeof UpdateOrganizationRequest>;

/** `DELETE` of a person or an organization: to the trash. The person of a user is refused (409 `person-is-user`). */
export const DeletePeopleRowRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeletePeopleRowRequest = z.infer<typeof DeletePeopleRowRequest>;
