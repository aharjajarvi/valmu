// The HTTP contract of custom fields and links (task T-023; spec UC33, § 5 `CustomField`,
// `CustomFieldValue`, `ResourceLink`), shared by the server, the client and the tests. Both are the
// optional feature `custom-fields` (spec § 3.1 "Custom fields and links"): every route is under
// `/api/w/:workspaceId/custom-fields/` and answers 403 `feature-disabled` while the feature is off.
//
//   GET    fields                     every live field (archived ones too), in manual order
//   POST   fields                     a new field, last
//   PATCH  fields/:fieldId            rename, item types, URL template, archive or un-archive
//   POST   fields/:fieldId/move       another place in the manual order
//   DELETE fields/:fieldId            to the trash, with its live values
//   GET    values?entity=&id=         the live values of one item (or of every live task: entity=task, no id)
//   PUT    values                     set or clear (empty text) the value of one field on one item
//   GET    links?owner=<entity>:<id>  the live links of a project, area, note or meeting, in order
//   POST   links                      a new link, last
//   PATCH  links/:linkId              label or target
//   POST   links/:linkId/move         another place in the order
//   DELETE links/:linkId              to the trash
//   POST   links/:linkId/open         a file or folder link: the server opens it with the operating system
import { z } from 'zod';
import { FileRootName } from './attachment-api.ts';
import { EntityId } from './container-api.ts';
import { pathRefusal } from './core/file-names.ts';
import { RANK_PATTERN } from './core/rank.ts';

/** The path prefix of these routes under `/api/w/:workspaceId`. */
export const CUSTOM_FIELDS_PATH = '/custom-fields';

/** The item types a field can appear on (spec § 5 `CustomField.applies_to`), in their order. */
export const CUSTOM_FIELD_TYPES = ['project', 'area', 'task', 'note', 'meeting'] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
/** The items a value can be on; a project or area is a `container`. */
export const CUSTOM_FIELD_ENTITIES = ['task', 'note', 'container', 'meeting'] as const;
export type CustomFieldEntity = (typeof CUSTOM_FIELD_ENTITIES)[number];

export const CUSTOM_FIELD_NAME_MAX = 80;
export const CUSTOM_FIELD_VALUE_MAX = 1000;
export const URL_TEMPLATE_MAX = 1000;
/** The place of the value in a URL template. */
export const URL_TEMPLATE_VALUE = '{value}';

// biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
const CONTROL = /[\u0000-\u001f\u007f]/;
const HTTP = /^https?:\/\//i;

/** A field's name: trimmed, 1-80 characters, one line. Two live fields never share a name, ignoring case. */
export const CustomFieldName = z
  .string()
  .trim()
  .min(1)
  .max(CUSTOM_FIELD_NAME_MAX)
  .refine((s) => !CONTROL.test(s), 'a field name has no control characters');

/** The item types of a field: 1-5, each once; stored in `CUSTOM_FIELD_TYPES` order. */
export const CustomFieldTypes = z
  .array(z.enum(CUSTOM_FIELD_TYPES))
  .min(1)
  .max(CUSTOM_FIELD_TYPES.length)
  .refine((list) => new Set(list).size === list.length, 'an item type is listed twice')
  .transform((list) => CUSTOM_FIELD_TYPES.filter((t) => list.includes(t)));

/** Whether a URL template is accepted: `http://` or `https://`, with `{value}` in it. */
export function isUrlTemplate(value: string): boolean {
  return value.length <= URL_TEMPLATE_MAX && HTTP.test(value) && value.includes(URL_TEMPLATE_VALUE) && !CONTROL.test(value) && !/\s/.test(value);
}

export const UrlTemplate = z.string().trim().min(1).max(URL_TEMPLATE_MAX).refine(isUrlTemplate, 'a URL template starts with http:// or https:// and has {value} in it');

/** A field's value: trimmed text, 1-1000 characters. The empty text clears it. */
export const CustomFieldValueText = z
  .string()
  .trim()
  .max(CUSTOM_FIELD_VALUE_MAX)
  .refine((s) => !CONTROL.test(s), 'a value is one line without control characters');

/** A custom field as the API returns it. */
export const CustomField = z.object({
  id: EntityId,
  name: z.string(),
  appliesTo: z.array(z.enum(CUSTOM_FIELD_TYPES)),
  /** `http(s)://…{value}…`: the value, URL-encoded, replaces `{value}`; null for none. */
  urlTemplate: z.string().nullable(),
  rank: z.string().regex(RANK_PATTERN),
  /** Set while the field is archived: not offered under "add field" and not a grid column; its values are kept and shown. */
  archivedAt: z.string().nullable(),
  /** Live values on live items. */
  uses: z.number().int().nonnegative(),
  version: z.number().int().positive(),
});
export type CustomField = z.infer<typeof CustomField>;

/** `GET fields`: every live field of the workspace, archived ones included, in manual order. */
export const CustomFieldsResponse = z.object({ fields: z.array(CustomField) });
export type CustomFieldsResponse = z.infer<typeof CustomFieldsResponse>;

export const CustomFieldResponse = z.object({ field: CustomField });
export type CustomFieldResponse = z.infer<typeof CustomFieldResponse>;

const ExpectedVersion = z.number().int().positive();

/** `POST fields`: a new field, last in the manual order. */
export const CreateCustomFieldRequest = z.strictObject({
  name: CustomFieldName,
  appliesTo: CustomFieldTypes,
  urlTemplate: UrlTemplate.nullable().optional(),
});
export type CreateCustomFieldRequest = z.input<typeof CreateCustomFieldRequest>;

/** `PATCH fields/:fieldId`: rename, item types, URL template (`null` clears it), archive (`true`) or un-archive (`false`). */
export const UpdateCustomFieldRequest = z
  .strictObject({
    expectedVersion: ExpectedVersion,
    name: CustomFieldName.optional(),
    appliesTo: CustomFieldTypes.optional(),
    urlTemplate: UrlTemplate.nullable().optional(),
    archived: z.boolean().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one value to change');
export type UpdateCustomFieldRequest = z.input<typeof UpdateCustomFieldRequest>;

/** `POST fields/:fieldId/move` and `links/:linkId/move`: right after `afterId`; `null` first; left out, last. */
export const MoveCustomFieldRequest = z.strictObject({ expectedVersion: ExpectedVersion, afterId: EntityId.nullable().optional() });
export type MoveCustomFieldRequest = z.infer<typeof MoveCustomFieldRequest>;

/** `DELETE fields/:fieldId` and `links/:linkId`: to the trash. A field takes its live values along; restoring it brings them back. */
export const DeleteCustomFieldRequest = z.strictObject({ expectedVersion: ExpectedVersion });
export type DeleteCustomFieldRequest = z.infer<typeof DeleteCustomFieldRequest>;

/** The value of one field on one item. */
export const CustomFieldValue = z.object({
  id: EntityId,
  fieldId: EntityId,
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
  entityId: EntityId,
  value: z.string(),
  version: z.number().int().positive(),
});
export type CustomFieldValue = z.infer<typeof CustomFieldValue>;

/**
 * `GET values?entity=<entity>&id=<id>`: the live values of live fields on one item, whatever its
 * type allows now (a value on a type the field no longer appears on is kept but not answered).
 * `GET values?entity=task` without an ID: the same for every live task (the grid's columns and filters).
 */
export const CustomFieldValuesResponse = z.object({ values: z.array(CustomFieldValue) });
export type CustomFieldValuesResponse = z.infer<typeof CustomFieldValuesResponse>;

/**
 * `PUT values`: sets the value of a live, not archived field on a live item whose type the field
 * appears on (409 `custom-field-not-applicable` otherwise). Empty text clears it (the row goes to the
 * trash). `expectedVersion` is the version of the live value the client read, or null when it read
 * none; another answers 409 `version-conflict` with the current value.
 */
export const SetCustomFieldValueRequest = z.strictObject({
  fieldId: EntityId,
  entity: z.enum(CUSTOM_FIELD_ENTITIES),
  entityId: EntityId,
  value: CustomFieldValueText,
  expectedVersion: ExpectedVersion.nullable(),
});
export type SetCustomFieldValueRequest = z.infer<typeof SetCustomFieldValueRequest>;

/** The answer of `PUT values`: the live value after the write, or null when it was cleared. */
export const SetCustomFieldValueResponse = z.object({ value: CustomFieldValue.nullable() });
export type SetCustomFieldValueResponse = z.infer<typeof SetCustomFieldValueResponse>;

/**
 * The link of a value: the field's URL template with the value URL-encoded in place of `{value}`, or
 * the value itself when it is an `http(s)://` URL; null when it is neither.
 */
export function customFieldHref(urlTemplate: string | null, value: string): string | null {
  if (urlTemplate !== null && isUrlTemplate(urlTemplate)) return urlTemplate.split(URL_TEMPLATE_VALUE).join(encodeURIComponent(value));
  return isHttpUrl(value) ? value : null;
}

/** Whether a text is one `http://` or `https://` URL that a browser can open. */
export function isHttpUrl(value: string): boolean {
  if (!HTTP.test(value) || /\s/.test(value) || CONTROL.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
  } catch {
    return false;
  }
}

// --- links -----------------------------------------------------------------------------------

/** The items a link can be on: a project or area (`container`), a note, a meeting. */
export const RESOURCE_LINK_OWNERS = ['container', 'note', 'meeting'] as const;
export type ResourceLinkOwnerEntity = (typeof RESOURCE_LINK_OWNERS)[number];
export const RESOURCE_LINK_KINDS = ['url', 'file', 'folder'] as const;
export type ResourceLinkKind = (typeof RESOURCE_LINK_KINDS)[number];

export const RESOURCE_LINK_LABEL_MAX = 200;
export const RESOURCE_LINK_URL_MAX = 2000;

export const ResourceLinkOwner = z.strictObject({ entity: z.enum(RESOURCE_LINK_OWNERS), id: EntityId });
export type ResourceLinkOwner = z.infer<typeof ResourceLinkOwner>;

export const ResourceLinkLabel = z
  .string()
  .trim()
  .min(1)
  .max(RESOURCE_LINK_LABEL_MAX)
  .refine((s) => !CONTROL.test(s), 'a label has no control characters');

/** A link's target: an `http(s)://` URL, or a file or folder as a file root and a path relative to it. */
export const ResourceLinkTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('url'), url: z.string().trim().min(1).max(RESOURCE_LINK_URL_MAX).refine(isHttpUrl, 'a link URL starts with http:// or https://') }),
  z.strictObject({
    kind: z.enum(['file', 'folder']),
    root: FileRootName,
    /** Relative to the root, `/` or `\` between parts; stored with `/`. */
    path: z
      .string()
      .min(1)
      .max(1000)
      .refine((p) => pathRefusal(p) === null, 'the path must be relative to the file root, without .. or a drive, and with safe names'),
  }),
]);
export type ResourceLinkTarget = z.infer<typeof ResourceLinkTarget>;

/**
 * Whether a file or folder link can be opened now: `ok`; `missing` (its root is not set on this
 * machine, or nothing of its kind is there); `outside` (it resolves outside its root through a link).
 * Null for a URL.
 */
export const RESOURCE_LINK_STATES = ['ok', 'missing', 'outside'] as const;

/** A link as the API returns it. */
export const ResourceLink = z.object({
  id: EntityId,
  owner: ResourceLinkOwner,
  label: z.string(),
  kind: z.enum(RESOURCE_LINK_KINDS),
  /** The URL of a `url` link; null otherwise. */
  url: z.string().nullable(),
  /** The file root and the path in it (with `/`) of a file or folder link; null for a URL. */
  fileRoot: z.string().nullable(),
  path: z.string().nullable(),
  state: z.enum(RESOURCE_LINK_STATES).nullable(),
  rank: z.string().regex(RANK_PATTERN),
  version: z.number().int().positive(),
  deletedAt: z.string().nullable(),
});
export type ResourceLink = z.infer<typeof ResourceLink>;

/** `GET links?owner=`: the live links of one item, in order. */
export const ResourceLinksResponse = z.object({ links: z.array(ResourceLink) });
export type ResourceLinksResponse = z.infer<typeof ResourceLinksResponse>;

export const ResourceLinkResponse = z.object({ link: ResourceLink });
export type ResourceLinkResponse = z.infer<typeof ResourceLinkResponse>;

/** `POST links`: a new link of a live item, last. A file or folder need not exist yet: its state says whether it does. */
export const CreateResourceLinkRequest = z.strictObject({ owner: ResourceLinkOwner, label: ResourceLinkLabel, target: ResourceLinkTarget });
export type CreateResourceLinkRequest = z.infer<typeof CreateResourceLinkRequest>;

/** `PATCH links/:linkId`: another label or target. */
export const UpdateResourceLinkRequest = z
  .strictObject({ expectedVersion: ExpectedVersion, label: ResourceLinkLabel.optional(), target: ResourceLinkTarget.optional() })
  .refine((r) => r.label !== undefined || r.target !== undefined, 'give a label or a target');
export type UpdateResourceLinkRequest = z.infer<typeof UpdateResourceLinkRequest>;

/**
 * `POST links/:linkId/open`: the server opens the file or folder of a stored link with the operating
 * system (local mode). The request names the link by its ID only: a body other than `{}` and any
 * query parameter are refused (400 `invalid-input`), so no path from a request is ever opened.
 */
export const OpenResourceLinkResponse = z.object({ opened: z.literal(true) });
export type OpenResourceLinkResponse = z.infer<typeof OpenResourceLinkResponse>;
