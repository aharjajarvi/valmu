// Drizzle table definitions (spec § 9). The migrations in `./migrations/` create the tables; these
// definitions describe them for queries. The migration suite checks that both agree
// (apps/server/test/migration/schema-equivalence.test.ts), so a table change needs both edits.
import { sql } from 'drizzle-orm';
import { index, integer, primaryKey, sqliteTable, text, unique, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { commonColumns } from './columns.ts';

export type { SQLiteTable } from 'drizzle-orm/sqlite-core';
export { COMMON_COLUMNS, type CommonColumn, commonColumns, describeTable } from './columns.ts';

/** `container.kind` (spec § 5). */
export const CONTAINER_KINDS = ['project', 'area', 'inbox'] as const;
/** `audit_log.action` (spec § 5). */
export const AUDIT_ACTIONS = ['create', 'update', 'delete', 'restore', 'purge'] as const;

// --- instance database (`<data dir>/instance.db`, spec § 3.1) ------------------------------

export const user = sqliteTable('user', {
  id: text('id').primaryKey().notNull(),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull(),
});

/** Registry of workspace databases. `dir` is relative to the data directory. */
export const workspace = sqliteTable('workspace', {
  id: text('id').primaryKey().notNull(),
  dir: text('dir').notNull().unique(),
  registeredAt: text('registered_at').notNull(),
});

export const membership = sqliteTable(
  'membership',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id),
    role: text('role', { enum: ['owner', 'editor', 'viewer'] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.workspaceId] }), index('membership_workspace').on(t.workspaceId)],
);

/** Per-machine settings, a single row (`id` = 1): the user a `VALMU_AUTH=none` install acts as (T-007). */
export const instanceSettings = sqliteTable('instance_settings', {
  id: integer('id').primaryKey().notNull(),
  localUserId: text('local_user_id')
    .notNull()
    .references(() => user.id),
  createdAt: text('created_at').notNull(),
});

/** `CustomTheme` (spec § 5, `D-102`; instance migration 4, T-067): a user's own colour theme, its five base colours only. */
export const customTheme = sqliteTable(
  'custom_theme',
  {
    id: text('id').primaryKey().notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id),
    name: text('name').notNull(),
    base: text('base', { enum: ['light', 'dark'] }).notNull(),
    background: text('background').notNull(),
    panel: text('panel').notNull(),
    line: text('line').notNull(),
    text: text('text').notNull(),
    secondaryText: text('secondary_text').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('custom_theme_name').on(t.userId, t.name)],
);

/** `UserSetting` (spec § 5). `language` null follows the browser (spec § 6.2). */
export const userSetting = sqliteTable('user_setting', {
  userId: text('user_id')
    .primaryKey()
    .notNull()
    .references(() => user.id),
  language: text('language', { enum: ['fi', 'en'] }),
  theme: text('theme', { enum: ['system', 'light', 'dark'] }).notNull(),
  keyBindingsJson: text('key_bindings_json').notNull(),
  updatedAt: text('updated_at').notNull(),
  /** The custom theme in use (T-067); `theme` is then its base. */
  customThemeId: text('custom_theme_id').references(() => customTheme.id, { onDelete: 'set null' }),
});

/**
 * The named file roots of a workspace on this machine (spec § 3.1, § 3.2; instance migration 3,
 * T-016): `name` → `path` (absolute, or relative to the data directory). A reference attachment
 * names a root and a path inside it.
 */
export const fileRoot = sqliteTable(
  'file_root',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id),
    name: text('name').notNull(),
    path: text('path').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.name] })],
);

export const instanceTables = { user, workspace, membership, instanceSettings, customTheme, userSetting, fileRoot } as const;

// --- workspace database (`<data dir>/<workspace dir>/data.db`, spec § 3.1) ------------------

/**
 * The workspace's own settings (spec § 3.1, `Workspace` of § 5), exactly one row (`id` = 1).
 * `created_by` and `updated_by` are instance user IDs. `version` is the optimistic-lock counter
 * of the settings; `vat_basis_points` is the VAT in hundredths of a percent (2550 = 25,5 %).
 */
export const workspaceSettings = sqliteTable('workspace_settings', {
  id: integer('id').primaryKey().notNull(),
  workspaceId: text('workspace_id').notNull(),
  name: text('name').notNull(),
  createdAt: text('created_at').notNull(),
  createdBy: text('created_by').notNull(),
  accentColour: text('accent_colour').notNull(),
  sortOrder: integer('sort_order').notNull(),
  archivedAt: text('archived_at'),
  capturePrefix: text('capture_prefix'),
  enabledFeaturesJson: text('enabled_features_json').notNull(),
  timeZone: text('time_zone').notNull(),
  currency: text('currency').notNull(),
  vatBasisPoints: integer('vat_basis_points').notNull(),
  version: integer('version').notNull(),
  updatedAt: text('updated_at'),
  updatedBy: text('updated_by'),
  // T-029 (workspace schema 12): the backup target, the export folder and the export switch.
  backupDir: text('backup_dir'),
  exportDir: text('export_dir'),
  exportEnabled: integer('export_enabled').notNull().default(0),
  // T-021 (workspace schema 14): the thresholds of the rules engine (spec § 7).
  priorityOneLimit: integer('priority_one_limit').notNull().default(3),
  waitingNudgeDays: integer('waiting_nudge_days').notNull().default(14),
  staleDays: integer('stale_days').notNull().default(30),
  dueSoonDays: integer('due_soon_days').notNull().default(7),
  attentionListSize: integer('attention_list_size').notNull().default(6),
});

/** Project statuses (spec UC15). */
export const PROJECT_STATUS_VALUES = ['next', 'active', 'waiting', 'done', 'dropped'] as const;

/**
 * The folder tree of a workspace (spec UC30): any depth; it organises projects and areas (and,
 * with later tasks, standalone notes and meetings). `rank` is the manual order among siblings
 * (`rankBetween` of `@valmu/schema`). Workspace migration 4 (T-010).
 */
export const folder = sqliteTable(
  'folder',
  {
    ...commonColumns(),
    name: text('name').notNull(),
    parentFolderId: text('parent_folder_id'),
    rank: text('rank').notNull(),
  },
  (t) => [index('folder_parent').on(t.parentFolderId)],
);

/**
 * One row per project and per area, plus one Inbox row per workspace (spec § 5). Tasks, notes,
 * issue lists, order lines and cost lines point here with a NOT NULL `container_id`. Changing
 * project ↔ area changes `kind` and keeps the `id`. The columns after `kind` are those of Project
 * and Area that the MVP uses (workspace migration 4, T-010); `status` is a project's and is kept,
 * hidden, while the item is an area. The Inbox has no name, folder, rank or capture code.
 */
export const container = sqliteTable(
  'container',
  {
    ...commonColumns(),
    kind: text('kind', { enum: CONTAINER_KINDS }).notNull(),
    name: text('name'),
    folderId: text('folder_id'),
    rank: text('rank'),
    captureCode: text('capture_code'),
    status: text('status', { enum: PROJECT_STATUS_VALUES }),
    statusLine: text('status_line'),
    reviewDate: text('review_date'),
    // Workspace migration 8 (T-013): the default site of a project's new tasks (spec § 5 Project `site_id?`).
    siteId: text('site_id'),
  },
  (t) => [
    uniqueIndex('container_one_inbox').on(t.kind).where(sql`kind = 'inbox'`),
    uniqueIndex('container_capture_code').on(t.captureCode),
    index('container_folder').on(t.folderId),
    index('container_site').on(t.siteId),
  ],
);

/** A user's pinned project or area (spec UC30, § 5 `Pin (user_id, entity)`). Unpinning moves the row to the trash. */
export const pin = sqliteTable(
  'pin',
  {
    ...commonColumns(),
    userId: text('user_id').notNull(),
    containerId: text('container_id').notNull(),
    rank: text('rank').notNull(),
  },
  (t) => [unique().on(t.userId, t.containerId)],
);

/** `task.status` (spec § 5). */
export const TASK_STATUS_VALUES = ['todo', 'doing', 'waiting', 'done', 'dropped'] as const;

/**
 * A task (spec § 5 `Task`, UC25; workspace migration 5, T-011). `container_id` is NOT NULL: every
 * task is in a project, an area or the Inbox. `parent_task_id` makes it a subtask, one level deep,
 * in the container of its parent. `rank` is the manual order among its siblings; `done_at` is set
 * exactly while `status` is `done`; `priority` is 1, 2, 3 or none.
 */
export const task = sqliteTable(
  'task',
  {
    ...commonColumns(),
    containerId: text('container_id').notNull(),
    parentTaskId: text('parent_task_id'),
    rank: text('rank').notNull(),
    title: text('title').notNull(),
    bodyMd: text('body_md'),
    status: text('status', { enum: TASK_STATUS_VALUES }).notNull(),
    priority: integer('priority'),
    dueDate: text('due_date'),
    startDate: text('start_date'),
    doneAt: text('done_at'),
    sourceRef: text('source_ref'),
    // Workspace migration 6 (T-014): the owner, and who a `waiting` task waits on since when.
    ownerPersonId: text('owner_person_id'),
    waitingPersonId: text('waiting_person_id'),
    waitingOrganizationId: text('waiting_organization_id'),
    waitingSince: text('waiting_since'),
    // Workspace migration 8 (T-013): the one site of the task (UC32) and "needs presence at site" (UC6).
    siteId: text('site_id'),
    // 0 or 1 as stored; the API gives a boolean.
    needsPresence: integer('needs_presence').notNull().default(0),
    // Workspace migration 16 (T-022): the occurrence of a recurring template the task was created for.
    recurringTemplateId: text('recurring_template_id'),
    occurrenceDate: text('occurrence_date'),
  },
  (t) => [
    index('task_container').on(t.containerId),
    index('task_parent').on(t.parentTaskId),
    index('task_owner').on(t.ownerPersonId),
    index('task_waiting_person').on(t.waitingPersonId),
    index('task_waiting_organization').on(t.waitingOrganizationId),
    index('task_site').on(t.siteId),
    uniqueIndex('task_occurrence').on(t.recurringTemplateId, t.occurrenceDate),
  ],
);

/**
 * A dependency between two tasks (spec § 5 `TaskDependency`, § 7; workspace migration 16, T-022):
 * `blockerTaskId` blocks `taskId`. One row per pair; removing it moves the row to the trash.
 */
export const taskDependency = sqliteTable(
  'task_dependency',
  {
    ...commonColumns(),
    taskId: text('task_id').notNull(),
    blockerTaskId: text('blocker_task_id').notNull(),
  },
  (t) => [unique().on(t.taskId, t.blockerTaskId), index('task_dependency_blocker').on(t.blockerTaskId)],
);

/**
 * A recurring task template of a project or area (spec UC11, § 5 `RecurringTemplate`, § 7;
 * workspace migration 16, T-022): the rule (`rrule`, `startsOn`, `skipHolidays`, `timeOfDay`), how
 * many days ahead an occurrence is created (`leadDays`), and what each occurrence gets.
 */
export const recurringTemplate = sqliteTable(
  'recurring_template',
  {
    ...commonColumns(),
    containerId: text('container_id').notNull(),
    title: text('title').notNull(),
    bodyMd: text('body_md'),
    rrule: text('rrule').notNull(),
    startsOn: text('starts_on').notNull(),
    // 0 or 1 as stored; the API gives a boolean.
    skipHolidays: integer('skip_holidays').notNull().default(0),
    timeOfDay: text('time_of_day'),
    leadDays: integer('lead_days').notNull(),
    generateFrom: text('generate_from').notNull(),
    ownerPersonId: text('owner_person_id'),
    instructionNoteId: text('instruction_note_id'),
  },
  (t) => [index('recurring_template_container').on(t.containerId)],
);

/**
 * A site (spec UC6, UC32, § 5 `Site`; workspace migration 8, T-013): a place where work belongs.
 * `capture_code` is what `+code` names in capture (unique among the sites, the trash included);
 * `rank` the manual order; an archived site (`archived_at`) is hidden from pickers and capture and
 * stays on the tasks that have it.
 */
export const site = sqliteTable(
  'site',
  {
    ...commonColumns(),
    name: text('name').notNull(),
    captureCode: text('capture_code'),
    rank: text('rank').notNull(),
    archivedAt: text('archived_at'),
  },
  (t) => [uniqueIndex('site_capture_code').on(t.captureCode)],
);

/** A location of a site: a department or hall (spec UC32 "Locations under a site", § 5 `Location`; workspace migration 8, T-013). */
export const location = sqliteTable(
  'location',
  {
    ...commonColumns(),
    siteId: text('site_id').notNull(),
    name: text('name').notNull(),
    rank: text('rank').notNull(),
    archivedAt: text('archived_at'),
  },
  (t) => [index('location_site').on(t.siteId)],
);

/** `organization.kind` (spec UC13: supplier, contractor, internal team); a kind is optional. */
export const ORGANIZATION_KIND_VALUES = ['supplier', 'contractor', 'internal-team'] as const;

/** An organization (spec UC13, § 5; workspace migration 6, T-014). */
export const organization = sqliteTable('organization', {
  ...commonColumns(),
  name: text('name').notNull(),
  kind: text('kind', { enum: ORGANIZATION_KIND_VALUES }),
});

/**
 * A person (spec UC13, § 5 `Organization ─< Person (optional user_id → instance User)`; workspace
 * migration 6, T-014). `user_id` links the person to an instance user; "me" is the person whose
 * `user_id` is the current user, and no two people share a user.
 */
export const person = sqliteTable(
  'person',
  {
    ...commonColumns(),
    name: text('name').notNull(),
    organizationId: text('organization_id'),
    role: text('role'),
    phone: text('phone'),
    email: text('email'),
    notes: text('notes'),
    userId: text('user_id'),
  },
  (t) => [index('person_organization').on(t.organizationId), uniqueIndex('person_user').on(t.userId)],
);

/** `note.type` (spec § 5 `Note`): a note, a dated log entry, a reference note, a journal page. */
export const NOTE_TYPE_VALUES = ['note', 'log', 'reference', 'journal'] as const;

/**
 * A note, log entry, reference note or journal page (spec § 5 `Note`, UC2, UC12, UC14; workspace
 * migration 7, T-015). A log entry has a container and a date; a journal page has a date and no
 * container, folder or title, one live page per date. `folder_id` is a standalone note's folder.
 */
export const note = sqliteTable(
  'note',
  {
    ...commonColumns(),
    containerId: text('container_id'),
    folderId: text('folder_id'),
    type: text('type', { enum: NOTE_TYPE_VALUES }).notNull(),
    date: text('date'),
    title: text('title'),
    bodyMd: text('body_md').notNull(),
    /** T-020 (workspace migration 17): set while the item is a meeting; the row then keeps only the note's own fields, hidden. */
    switchedAwayAt: text('switched_away_at'),
  },
  (t) => [
    index('note_container').on(t.containerId, t.type, t.date),
    index('note_folder').on(t.folderId),
    uniqueIndex('note_journal_date').on(t.date).where(sql`type = 'journal' AND deleted_at IS NULL`),
  ],
);

/**
 * A recurring meeting (spec UC5, § 5 `MeetingSeries`; workspace migration 9, T-017): its name, an
 * optional cadence in words, and its default attendees (a JSON array of person IDs).
 */
export const meetingSeries = sqliteTable('meeting_series', {
  ...commonColumns(),
  name: text('name').notNull(),
  cadence: text('cadence'),
  defaultAttendeeIdsJson: text('default_attendee_ids_json').notNull().default('[]'),
  /** T-066 (workspace migration 18): the location a new meeting of the series starts with. */
  defaultLocation: text('default_location'),
});

/**
 * A meeting (spec UC5, § 5 `Meeting`; workspace migration 9, T-017): its series, the project or area
 * it is linked to, the folder of a standalone meeting (`T-020`), its date, title, notes (Markdown)
 * and attendees (a JSON array of person IDs).
 */
export const meeting = sqliteTable(
  'meeting',
  {
    ...commonColumns(),
    seriesId: text('series_id'),
    containerId: text('container_id'),
    folderId: text('folder_id'),
    date: text('date').notNull(),
    title: text('title').notNull(),
    bodyMd: text('body_md').notNull(),
    attendeeIdsJson: text('attendee_ids_json').notNull().default('[]'),
    /** T-020 (workspace migration 17): set while the item is a note; the row then keeps only the meeting's own fields, hidden. */
    switchedAwayAt: text('switched_away_at'),
    /** T-066 (workspace migration 18): the free-text attendees of this meeting, a JSON array of names. */
    guestNamesJson: text('guest_names_json').notNull().default('[]'),
    /** T-066: one line of free text; not a site or location of UC32. */
    location: text('location'),
  },
  (t) => [
    index('meeting_series_date').on(t.seriesId, t.date),
    index('meeting_container').on(t.containerId),
    index('meeting_folder').on(t.folderId),
    index('meeting_date').on(t.date),
  ],
);

/** `agenda_topic.state` (spec § 5): queued in the backlog, or closed once discussed. */
export const AGENDA_TOPIC_STATE_VALUES = ['queued', 'closed'] as const;
/** `agenda_topic_outcome.outcome` (spec § 5). */
export const AGENDA_OUTCOME_VALUES = ['discussed', 'carried'] as const;

/** A topic of a series' backlog (spec UC5, § 5 `AgendaTopic`; workspace migration 9, T-017), in manual order (`rank`). */
export const agendaTopic = sqliteTable(
  'agenda_topic',
  {
    ...commonColumns(),
    seriesId: text('series_id').notNull(),
    text: text('text').notNull(),
    containerId: text('container_id'),
    state: text('state', { enum: AGENDA_TOPIC_STATE_VALUES }).notNull(),
    rank: text('rank').notNull(),
  },
  (t) => [index('agenda_topic_series').on(t.seriesId, t.state), index('agenda_topic_container').on(t.containerId)],
);

/** What became of a topic in one meeting (spec § 5 `AgendaTopicOutcome`: one row per meeting the topic was on). */
export const agendaTopicOutcome = sqliteTable(
  'agenda_topic_outcome',
  {
    ...commonColumns(),
    topicId: text('topic_id').notNull(),
    meetingId: text('meeting_id').notNull(),
    outcome: text('outcome', { enum: AGENDA_OUTCOME_VALUES }).notNull(),
  },
  (t) => [unique().on(t.topicId, t.meetingId), index('agenda_topic_outcome_meeting').on(t.meetingId)],
);

/** A decision recorded in a meeting (spec § 5 `Decision`; workspace migration 9, T-017). */
export const decision = sqliteTable(
  'decision',
  {
    ...commonColumns(),
    meetingId: text('meeting_id').notNull(),
    text: text('text').notNull(),
    containerId: text('container_id'),
  },
  (t) => [index('decision_meeting').on(t.meetingId), index('decision_container').on(t.containerId)],
);

/** The tables a link may come from, and point to (`link.from_entity`, `link.to_entity`); `meeting` since workspace migration 9 (T-017). */
export const LINK_FROM_VALUES = ['note', 'task', 'meeting'] as const;
export const LINK_TO_VALUES = ['container', 'task', 'note', 'person', 'organization'] as const;

/**
 * An entity link or mention in a note's or a task's Markdown (spec § 5 `Link`: "mentions,
 * back-links; resolved by ID, survives renames"; workspace migration 7, T-015). One live row per
 * target of a source; kept equal to the Markdown by the note and task routes.
 */
export const link = sqliteTable(
  'link',
  {
    ...commonColumns(),
    fromEntity: text('from_entity', { enum: LINK_FROM_VALUES }).notNull(),
    fromId: text('from_id').notNull(),
    toEntity: text('to_entity', { enum: LINK_TO_VALUES }).notNull(),
    toId: text('to_id').notNull(),
  },
  (t) => [unique().on(t.fromId, t.toId), index('link_to').on(t.toId)],
);

/** The owners an attachment can have (`attachment.owner_entity`, T-016). */
export const ATTACHMENT_OWNER_VALUES = ['container', 'note', 'task', 'meeting'] as const;
/** How an attachment is kept: a copy in the attachment folder, or a reference to a file root (spec § 3). */
export const ATTACHMENT_STORAGE_VALUES = ['copy', 'reference'] as const;

/**
 * A file attached to a project, area, note, log entry, task or meeting (spec § 5 `Attachment`;
 * workspace migration 10, T-016). A copy is stored once per `sha256` in the attachment folder; a
 * reference keeps a named file root and a path inside it.
 */
export const attachment = sqliteTable(
  'attachment',
  {
    ...commonColumns(),
    ownerEntity: text('owner_entity', { enum: ATTACHMENT_OWNER_VALUES }).notNull(),
    ownerId: text('owner_id').notNull(),
    filename: text('filename').notNull(),
    mime: text('mime').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256'),
    storage: text('storage', { enum: ATTACHMENT_STORAGE_VALUES }).notNull(),
    fileRoot: text('file_root'),
    path: text('path'),
  },
  (t) => [index('attachment_owner').on(t.ownerId), index('attachment_sha256').on(t.sha256)],
);

/**
 * A tag (spec UC24, § 5 `Tag`; workspace migration 11, T-019): a free label of the workspace with a
 * colour (`#rrggbb`, the light variant). No two live tags share a name, ignoring case.
 */
export const tag = sqliteTable('tag', {
  ...commonColumns(),
  name: text('name').notNull(),
  colour: text('colour').notNull(),
});

/** The items a tag can be on (`tag_link.entity`, T-019): a task, a note, a project or an area. */
export const TAG_LINK_ENTITY_VALUES = ['task', 'note', 'container'] as const;

/**
 * One tag on one item (spec § 5 `TagLink`; workspace migration 11, T-019). One row per tag and item;
 * removing the tag moves the row to the trash, and adding it again restores the row.
 */
export const tagLink = sqliteTable(
  'tag_link',
  {
    ...commonColumns(),
    tagId: text('tag_id').notNull(),
    entity: text('entity', { enum: TAG_LINK_ENTITY_VALUES }).notNull(),
    entityId: text('entity_id').notNull(),
  },
  (t) => [unique().on(t.tagId, t.entityId), index('tag_link_entity').on(t.entityId)],
);

/** The screens a saved view can belong to (spec UC26). The MVP has views of the Tasks screen only. */
export const SAVED_VIEW_SCREEN_VALUES = ['tasks', 'calendar', 'time-journal', 'issue-list', 'people'] as const;
/** The keys of the built-in views (spec UC26: `Omat tehtävät`, `Odottaa muita`, `Myöhässä`, `Inbox`, `Tällä viikolla`). */
export const BUILTIN_VIEW_KEY_VALUES = ['my-tasks', 'waiting', 'overdue', 'inbox', 'this-week'] as const;

/**
 * A saved view (spec UC26, § 5 `SavedView`; workspace migration 11, T-019): filters, sort, grouping,
 * columns and mode of one screen as JSON. A built-in view has a `builtin_key`; its name is null until
 * the user renames it, and is rendered in the viewer's language. `rank` is the manual order (§ 5
 * `sort_order`).
 */
export const savedView = sqliteTable(
  'saved_view',
  {
    ...commonColumns(),
    name: text('name'),
    screen: text('screen', { enum: SAVED_VIEW_SCREEN_VALUES }).notNull(),
    ownerUserId: text('owner_user_id').notNull(),
    shared: integer('shared').notNull().default(0),
    pinned: integer('pinned').notNull().default(0),
    onOverview: integer('on_overview').notNull().default(0),
    rank: text('rank').notNull(),
    definitionJson: text('definition_json').notNull(),
    builtinKey: text('builtin_key', { enum: BUILTIN_VIEW_KEY_VALUES }),
  },
  (t) => [uniqueIndex('saved_view_builtin').on(t.builtinKey).where(sql`builtin_key IS NOT NULL`), index('saved_view_owner').on(t.ownerUserId)],
);

/** The item types a custom field can appear on (spec § 5 `CustomField.applies_to`, T-023), in this order. */
export const CUSTOM_FIELD_TYPE_VALUES = ['project', 'area', 'task', 'note', 'meeting'] as const;
/** The items a custom field value can be on (`custom_field_value.entity`, T-023): projects and areas are `container`. */
export const CUSTOM_FIELD_VALUE_ENTITY_VALUES = ['task', 'note', 'container', 'meeting'] as const;

/**
 * A custom field of the workspace (spec UC33, § 5 `CustomField`; workspace migration 15, T-023): a
 * name, the item types it appears on (`applies_to_json`, a JSON array of `CUSTOM_FIELD_TYPE_VALUES`),
 * an optional URL template with `{value}`, the manual order and whether it is archived.
 */
export const customField = sqliteTable('custom_field', {
  ...commonColumns(),
  name: text('name').notNull(),
  appliesToJson: text('applies_to_json').notNull(),
  urlTemplate: text('url_template'),
  rank: text('rank').notNull(),
  archivedAt: text('archived_at'),
});

/**
 * The value of one custom field on one item (spec § 5 `CustomFieldValue`; workspace migration 15,
 * T-023). One row per field and item; clearing the value moves the row to the trash.
 */
export const customFieldValue = sqliteTable(
  'custom_field_value',
  {
    ...commonColumns(),
    fieldId: text('field_id').notNull(),
    entity: text('entity', { enum: CUSTOM_FIELD_VALUE_ENTITY_VALUES }).notNull(),
    entityId: text('entity_id').notNull(),
    value: text('value').notNull(),
  },
  (t) => [unique().on(t.fieldId, t.entityId), index('custom_field_value_entity').on(t.entityId)],
);

/** The items a link can be on (`resource_link.owner_entity`, T-023): a project or area, a note, a meeting. */
export const RESOURCE_LINK_OWNER_VALUES = ['container', 'note', 'meeting'] as const;
/** `resource_link.kind`. */
export const RESOURCE_LINK_KIND_VALUES = ['url', 'file', 'folder'] as const;

/**
 * A link of an item to where its material lives (spec UC33 "Links", § 5 `ResourceLink`; workspace
 * migration 15, T-023): a label and a URL, or a file or folder as a named file root plus a relative path.
 */
export const resourceLink = sqliteTable(
  'resource_link',
  {
    ...commonColumns(),
    ownerEntity: text('owner_entity', { enum: RESOURCE_LINK_OWNER_VALUES }).notNull(),
    ownerId: text('owner_id').notNull(),
    label: text('label').notNull(),
    kind: text('kind', { enum: RESOURCE_LINK_KIND_VALUES }).notNull(),
    url: text('url'),
    fileRoot: text('file_root'),
    path: text('path'),
    rank: text('rank').notNull(),
  },
  (t) => [index('resource_link_owner').on(t.ownerId)],
);

/**
 * One row per version of one item (spec § 5, UC23): it drives undo, history, diff and the change
 * feed. Written only by the write path (`apps/server/src/entities/`). `changes_json` holds, per
 * changed column, `{ "old": …, "new": … }` with the full value (full text for text fields).
 */
export const auditLog = sqliteTable(
  'audit_log',
  {
    ...commonColumns(),
    entity: text('entity').notNull(),
    entityId: text('entity_id').notNull(),
    containerId: text('container_id'),
    versionNo: integer('version_no').notNull(),
    userId: text('user_id').notNull(),
    tokenId: text('token_id'),
    startedAt: text('started_at').notNull(),
    at: text('at').notNull(),
    action: text('action', { enum: AUDIT_ACTIONS }).notNull(),
    changesJson: text('changes_json').notNull(),
    summaryCode: text('summary_code').notNull(),
  },
  (t) => [
    unique().on(t.entity, t.entityId, t.versionNo),
    index('audit_log_container_at').on(t.containerId, t.at),
    index('audit_log_at').on(t.at),
  ],
);

export const workspaceTables = {
  workspaceSettings,
  container,
  auditLog,
  folder,
  pin,
  task,
  organization,
  person,
  note,
  link,
  site,
  location,
  meetingSeries,
  meeting,
  agendaTopic,
  agendaTopicOutcome,
  decision,
  attachment,
  tag,
  tagLink,
  savedView,
  customField,
  customFieldValue,
  resourceLink,
  taskDependency,
  recurringTemplate,
} as const;

/**
 * Workspace tables that do not carry the seven common columns, with the reason. The unit test
 * `apps/server/test/unit/common-columns.test.ts` fails for any other table without them.
 */
export const TABLES_WITHOUT_COMMON_COLUMNS: Readonly<Record<string, string>> = {
  schema_migration: 'bookkeeping of the migration runner, not workspace content',
  workspace_settings:
    'a single settings row (id = 1) from the first schema; whether it gets the common columns is a proposed question of T-006',
};
