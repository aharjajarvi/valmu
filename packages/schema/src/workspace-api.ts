// The HTTP contract of the local user, the workspaces and the feature toggles (task T-007, spec
// § 3.1, UC19), shared by the server, the client and the test kit. Every request body is checked
// with these schemas on the server; the client parses the responses with them.
import { z } from 'zod';
import { isValidTimeZone } from './core/dates.ts';
import { isUlid } from './core/ulid.ts';
import { FEATURE_KEYS, FeatureKeySchema, PRESETS } from './features.ts';
import { CustomTheme, CustomThemeId } from './theme-api.ts';

/** Membership roles (spec § 3 "Multi-user later"). */
export const WORKSPACE_ROLES = ['owner', 'editor', 'viewer'] as const;
export type WorkspaceRole = (typeof WORKSPACE_ROLES)[number];

/** Default accent colour of a workspace created without one. */
export const DEFAULT_ACCENT_COLOUR = '#3b6ea5';
export const DEFAULT_CURRENCY = 'EUR';
/** 25,5 % (spec § 3.1) in hundredths of a percent. */
export const DEFAULT_VAT_BASIS_POINTS = 2550;
export const WORKSPACE_NAME_MAX = 80;

export const WorkspaceId = z.string().refine(isUlid, 'expected a workspace ID (ULID)');

/** 1–80 characters after trimming; any letters, spaces inside, emoji and quotes are allowed. No control characters. */
export const WorkspaceName = z
  .string()
  .trim()
  .min(1)
  .max(WORKSPACE_NAME_MAX)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the rule is to refuse control characters
  .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), 'a workspace name has no control characters');

/** `#rrggbb`; upper case is accepted and stored in lower case. */
export const AccentColour = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'expected a colour #rrggbb')
  .transform((s) => s.toLowerCase());

/** A capture prefix such as `tn:` (spec § 3.1): 1–10 lower-case letters or digits, then a colon. */
export const CapturePrefix = z.string().regex(/^[\p{Ll}\p{Nd}]{1,10}:$/u, 'expected 1-10 lower-case letters or digits and a colon, such as tn:');

export const TimeZoneName = z.string().refine(isValidTimeZone, 'expected an IANA time zone such as Europe/Helsinki');
export const CurrencyCode = z.string().regex(/^[A-Z]{3}$/, 'expected an ISO 4217 code such as EUR');
/** VAT in hundredths of a percent: 2550 = 25,5 %. */
export const VatBasisPoints = z.number().int().min(0).max(10_000);

const FeatureList = z.array(FeatureKeySchema).refine((a) => new Set(a).size === a.length, 'a feature is listed twice');

/** The settings of one workspace, as the API returns them. */
export const WorkspaceSettings = z.object({
  id: WorkspaceId,
  name: z.string(),
  accentColour: z.string(),
  sortOrder: z.number().int(),
  /** Set when the workspace is archived (hidden from the switcher); null otherwise. */
  archivedAt: z.string().nullable(),
  capturePrefix: z.string().nullable(),
  /** The enabled optional features, in the order of `OPTIONAL_FEATURES`. */
  features: z.array(FeatureKeySchema),
  timeZone: z.string(),
  currency: z.string(),
  vatBasisPoints: z.number().int(),
  /** Optimistic-lock version of the settings; send it back as `expectedVersion`. */
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string().nullable(),
});
export type WorkspaceSettings = z.infer<typeof WorkspaceSettings>;

/**
 * One workspace of the user. `state`: `ok`; `read-only` when its database failed an update and
 * was restored (spec § 12.1 step 6), so writes are refused; `missing` when the registered folder
 * has no database file (then `settings` is null).
 */
export const WorkspaceSummary = z.object({
  id: WorkspaceId,
  role: z.enum(WORKSPACE_ROLES),
  state: z.enum(['ok', 'read-only', 'missing']),
  /** The registered folder, directly inside the data directory (T-033: shown for a `missing` workspace). */
  dir: z.string(),
  settings: WorkspaceSettings.nullable(),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummary>;

/** `GET /api/workspaces`: the user's workspaces by sort order, then name, then ID. Archived ones included. */
export const WorkspaceListResponse = z.object({ workspaces: z.array(WorkspaceSummary) });
export type WorkspaceListResponse = z.infer<typeof WorkspaceListResponse>;

export const WorkspaceResponse = z.object({ workspace: WorkspaceSummary });
export type WorkspaceResponse = z.infer<typeof WorkspaceResponse>;

/**
 * `POST /api/workspaces`. The enabled features come from at most one of `features` (explicit),
 * `copyFeaturesFrom` (another workspace of the user) or `preset` (default `everything`).
 */
export const CreateWorkspaceRequest = z
  .strictObject({
    name: WorkspaceName,
    accentColour: AccentColour.optional(),
    capturePrefix: CapturePrefix.nullable().optional(),
    timeZone: TimeZoneName.optional(),
    currency: CurrencyCode.optional(),
    vatBasisPoints: VatBasisPoints.optional(),
    preset: z.enum(PRESETS).optional(),
    copyFeaturesFrom: WorkspaceId.optional(),
    features: FeatureList.optional(),
  })
  .refine(
    (r) => [r.preset, r.copyFeaturesFrom, r.features].filter((v) => v !== undefined).length <= 1,
    'give at most one of preset, copyFeaturesFrom and features',
  );
export type CreateWorkspaceRequest = z.infer<typeof CreateWorkspaceRequest>;

/** `PATCH /api/workspaces/:workspaceId`: changes the given settings. Owner only. */
export const UpdateWorkspaceRequest = z
  .strictObject({
    expectedVersion: z.number().int().positive(),
    name: WorkspaceName.optional(),
    accentColour: AccentColour.optional(),
    capturePrefix: CapturePrefix.nullable().optional(),
    timeZone: TimeZoneName.optional(),
    currency: CurrencyCode.optional(),
    vatBasisPoints: VatBasisPoints.optional(),
    features: FeatureList.optional(),
    /** true archives, false takes out of the archive. */
    archived: z.boolean().optional(),
  })
  .refine((r) => Object.keys(r).length > 1, 'give at least one setting to change');
export type UpdateWorkspaceRequest = z.infer<typeof UpdateWorkspaceRequest>;

/** `PUT /api/workspaces/order`: every workspace of the user that has a database, in the new order. */
export const ReorderWorkspacesRequest = z.strictObject({
  ids: z
    .array(WorkspaceId)
    .min(1)
    .refine((a) => new Set(a).size === a.length, 'an ID is listed twice'),
});
export type ReorderWorkspacesRequest = z.infer<typeof ReorderWorkspacesRequest>;

/**
 * `POST /api/workspaces/register`: registers a workspace folder that was copied into the data
 * directory (spec § 3.2 "Workspace files are portable"). `dir` is the folder name, directly
 * inside the data directory.
 */
export const RegisterWorkspaceRequest = z.strictObject({
  dir: z
    .string()
    .min(1)
    .max(200)
    .refine((d) => !/[\\/]/.test(d) && d !== '.' && d !== '..', 'a folder name directly inside the data directory'),
});
export type RegisterWorkspaceRequest = z.infer<typeof RegisterWorkspaceRequest>;

/**
 * `GET /api/me`. `firstStart` is true while the instance has no registered workspace: the client
 * then shows the first-start screen, which asks for the name of the first workspace
 * (`POST /api/workspaces`). The server never creates a workspace by itself.
 */
export const MeResponse = z.object({
  user: z.object({ id: z.string(), name: z.string() }),
  auth: z.literal('none'),
  firstStart: z.boolean(),
});
export type MeResponse = z.infer<typeof MeResponse>;

/** `UserSetting` (spec § 5). `language` null follows the browser (spec § 6.2). */
export const UserSettings = z.object({
  language: z.enum(['fi', 'en']).nullable(),
  /** The base of the custom theme while one is chosen (T-067). */
  theme: z.enum(['system', 'light', 'dark']),
  /** The custom theme in use, one of `customThemes`; null with a built-in theme. */
  customThemeId: CustomThemeId.nullable(),
  /** The user's own themes, oldest first. They are changed with `/api/me/themes` (theme-api.ts). */
  customThemes: z.array(CustomTheme),
  /** Action name → key combination; empty means the default bindings (spec § 6.1). */
  keyBindings: z.record(z.string(), z.string()),
});
export type UserSettings = z.infer<typeof UserSettings>;

/**
 * `PATCH /api/me/settings`. A `customThemeId` sets `theme` to the base of that theme; a `theme`
 * without one ends the use of a custom theme.
 */
export const UpdateUserSettingsRequest = z
  .strictObject({
    language: z.enum(['fi', 'en']).nullable().optional(),
    theme: z.enum(['system', 'light', 'dark']).optional(),
    customThemeId: CustomThemeId.nullable().optional(),
    keyBindings: z.record(z.string().min(1).max(64), z.string().min(1).max(64)).optional(),
  })
  .refine((r) => Object.keys(r).length > 0, 'give at least one setting to change');
export type UpdateUserSettingsRequest = z.infer<typeof UpdateUserSettingsRequest>;

/** `GET /api/features`: the optional features and what each preset ticks. */
export const FeaturesResponse = z.object({
  features: z.array(z.object({ key: FeatureKeySchema, defaultOn: z.boolean() })),
  presets: z.object({ minimal: z.array(FeatureKeySchema), everything: z.array(FeatureKeySchema) }),
});
export type FeaturesResponse = z.infer<typeof FeaturesResponse>;

/**
 * `GET /api/w/:workspaceId/feature-rows` (T-033): for every optional feature, the number of rows
 * that belong to it in this workspace, whether the feature is on or off. The client shows the
 * count before a feature with rows is switched off (spec § 3.1). A feature task registers how its
 * rows are counted with `registerFeatureRowCounter` (apps/server/src/workspaces/feature-rows.ts);
 * a feature without a counter has 0 rows.
 */
export const FeatureRowsResponse = z.object({ rows: z.record(FeatureKeySchema, z.number().int().nonnegative()) });
export type FeatureRowsResponse = z.infer<typeof FeatureRowsResponse>;

/**
 * Error codes of the API and their HTTP status. Every refused request answers
 * `{ "error": <code>, "message": <English text for the log and developers> }` plus the fields named
 * in `ApiErrorBody`. The client translates by `error`, not by `message`.
 */
export const API_ERRORS = {
  'invalid-input': 400,
  'not-a-member': 403,
  'forbidden-role': 403,
  'feature-disabled': 403,
  'not-found': 404,
  'version-conflict': 409,
  deleted: 409,
  'not-deleted': 409,
  'workspace-read-only': 409,
  'workspace-missing': 409,
  'already-registered': 409,
  'capture-prefix-taken': 409,
  // T-010: projects, areas, the Inbox and folders.
  'inbox-protected': 409,
  'folder-not-empty': 409,
  'capture-code-taken': 409,
  // T-011: tasks. A subtask cannot have subtasks, and cannot leave its parent's container (UC25);
  // completing a parent with open subtasks needs the choice of what happens to them.
  'subtask-depth': 409,
  'subtask-container': 409,
  'open-subtasks': 409,
  // T-014: people. The person of a user ("me", spec § 5) cannot go to the trash.
  'person-is-user': 409,
  // T-026: a restore whose project, area, folder or parent task is in the trash needs the choice of UC28.
  'parent-in-trash': 409,
  // T-012: a capture line with an ambiguous or duplicate token or no title; a capture whose chips
  // differ from what the server parses and resolves now.
  'capture-unresolved': 409,
  'capture-changed': 409,
  // T-015: a journal page restored from the trash to a date that has a live page again.
  'journal-date-taken': 409,
  // T-013: a site that a task or project uses cannot be deleted (UC32: archive or merge it); an
  // archived site cannot be given to a task or project.
  'site-in-use': 409,
  'site-archived': 409,
  // T-017: a topic discussed in one meeting cannot be ticked in another (it is closed there; clear that tick first).
  'topic-discussed': 409,
  // T-016: an upload over the size limit; a reference whose root is not set or whose file is not
  // there (or resolves outside its root); a file the operating system would run instead of open.
  'file-too-large': 413,
  'file-missing': 409,
  'file-not-openable': 409,
  // T-019: a tag name a live tag has (ignoring case); a built-in view is reset, not deleted; a bulk
  // edit whose selection changed since it was read (all or nothing).
  'tag-name-taken': 409,
  'view-builtin': 409,
  'bulk-stale': 409,
  // T-029: backups, restore and the export. The key is not set up, exists already, or is not in the
  // keystore (the passphrase is needed); a passphrase that does not fit; a file that is not a backup,
  // or one whose tags fail; a backup of another workspace or of a newer app; a target that is
  // missing, not a folder, not writable or full; a copy that fails its verification; a job that runs
  // already; a workspace being restored; the instance database read-only after a failed update.
  'backup-key-missing': 409,
  'backup-key-exists': 409,
  // T-029: no backup before the passphrase is confirmed as stored; too many wrong passphrases.
  'backup-key-unconfirmed': 409,
  'too-many-attempts': 429,
  'passphrase-needed': 409,
  'wrong-passphrase': 400,
  'backup-invalid': 400,
  'backup-damaged': 409,
  'backup-wrong-workspace': 409,
  'backup-newer': 409,
  'backup-target-missing': 409,
  'backup-target-not-folder': 409,
  'backup-target-not-writable': 409,
  'backup-target-full': 507,
  'backup-verification-failed': 409,
  'backup-busy': 409,
  'workspace-busy': 409,
  'instance-read-only': 409,
  'export-target-missing': 409,
  'export-target-not-writable': 409,
  // T-039: the restore on the first-start screen. A run only on an empty install (no workspace); a
  // step that does not fit the stored step of the run; a create or register while a run restores; a
  // backup folder that is missing, not a folder or unreadable, or that is the data directory, inside
  // it or around it; a source without a backup of the instance database; a workspace whose database
  // file exists (a run never overwrites one).
  'install-not-empty': 409,
  'restore-step-order': 409,
  'restore-in-progress': 409,
  'backup-folder-invalid': 400,
  'backup-folder-in-data-dir': 400,
  'no-instance-backup': 409,
  'workspace-file-exists': 409,
  // T-039 O5: the backup key from the restore passphrase, while the passphrase file of the install
  // (a Docker secret) holds another passphrase than the restored backups.
  'backup-key-file-differs': 409,
  // T-069: a new passphrase of the user's own below the minimum; a change of an install whose
  // passphrase comes from a file; a key storage that this computer does not have or whose keyring
  // cannot be used; the confirmation of a change that is not waiting any more.
  'passphrase-too-weak': 400,
  'backup-key-from-file': 409,
  'key-storage-unavailable': 409,
  'key-change-expired': 409,
  // T-027: an undo whose item changed since the action; a restore or undo that would break a data
  // rule (spec § 12.3), for example a task back in a project that is in the trash.
  'history-changed': 409,
  'history-refused': 409,
  // T-023: a custom field name a live field has (ignoring case); a value of a field that is archived,
  // or that does not appear on the item's type.
  'custom-field-name-taken': 409,
  'custom-field-not-applicable': 409,
  // T-022: a dependency that would close a cycle (a task blocking itself through others); a recurring
  // template's rule outside the supported RRULE subset; a template on the Inbox (only projects and areas).
  'dependency-cycle': 409,
  'recurrence-rule-invalid': 400,
  'template-container': 409,
  // T-020: "turn into project" is for a standalone note or meeting only (spec UC31).
  'item-linked': 409,
  // T-067: a custom theme name another theme of the user has (ignoring case); a theme whose text or
  // secondary text is below 4.5:1 on one of its backgrounds.
  'theme-name-taken': 409,
  'theme-contrast': 400,
  internal: 500,
} as const;
export type ApiErrorCode = keyof typeof API_ERRORS;

export const ApiErrorBody = z.object({
  error: z.enum(Object.keys(API_ERRORS) as [ApiErrorCode, ...ApiErrorCode[]]),
  message: z.string(),
  /** `invalid-input`: the Zod issues (path and message). */
  issues: z.array(z.object({ path: z.array(z.union([z.string(), z.number()])), message: z.string() })).optional(),
  /** `version-conflict`, `deleted`, `not-deleted`: the row as stored now. */
  current: z.unknown().optional(),
  /** `feature-disabled`: the feature. */
  feature: z.enum(FEATURE_KEYS as [string, ...string[]]).optional(),
});
export type ApiErrorBody = z.infer<typeof ApiErrorBody>;
