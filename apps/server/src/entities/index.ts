// Entity definitions and the one write path (task T-006). See write-path.ts.
import {
  agendaTopic,
  agendaTopicOutcome,
  attachment,
  container,
  customField,
  customFieldValue,
  decision,
  folder,
  link,
  location,
  meeting,
  meetingSeries,
  note,
  organization,
  person,
  pin,
  recurringTemplate,
  resourceLink,
  savedView,
  site,
  tag,
  tagLink,
  task,
  taskDependency,
} from '@valmu/schema/tables';
import type { SQLiteTable } from '@valmu/schema/tables';
import { defineEntity, type EntityDefinition } from './write-path.ts';

export {
  AUDIT_TABLE,
  auditHistory,
  type AuditAction,
  type AuditEntry,
  type ChangeEvent,
  type Changes,
  createEntity,
  defineEntity,
  deleteEntity,
  type DeletedWith,
  deletedWithCode,
  parseDeletedWith,
  parseRevert,
  revertCode,
  type EntityDefinition,
  type EntityRow,
  type EntityValues,
  getEntity,
  MERGE_WINDOW_MS,
  restoreEntity,
  type StoredValue,
  type UpdateOptions,
  updateEntity,
  type WriteContext,
  WriteError,
  type WriteErrorCode,
  type WriteResult,
  writeBatch,
} from './write-path.ts';

/** `container`: a project, an area or the Inbox. Its audit rows name itself as their container. */
export const containerEntity = defineEntity(container, { containerOf: (row) => row.id });

/** `folder` (T-010): organises projects and areas; belongs to no container. */
export const folderEntity = defineEntity(folder);

/** `pin` (T-010): a user's pinned project or area; its audit rows name the pinned item. */
export const pinEntity = defineEntity(pin, { containerOf: (row) => row.containerId });

/** `task` (T-011): its audit rows name its container, so a project's change feed lists its tasks. */
export const taskEntity = defineEntity(task, { containerOf: (row) => row.containerId });

/** `organization` (T-014): a supplier, contractor or internal team; belongs to no container. */
export const organizationEntity = defineEntity(organization);

/** `person` (T-014): a contact, and the owner or the one a task waits on; belongs to no container. */
export const personEntity = defineEntity(person);

/** `note` (T-015): a note, log entry or reference note names its container; a journal page has none. */
export const noteEntity = defineEntity(note, { containerOf: (row) => row.containerId ?? null });

/** `link` (T-015): a link in a note's or a task's Markdown; belongs to no container. */
export const linkEntity = defineEntity(link);

/** `site` (T-013): a place where work belongs; belongs to no container. */
export const siteEntity = defineEntity(site);

/** `location` (T-013): a department or hall of a site; belongs to no container. */
export const locationEntity = defineEntity(location);

/** `meeting_series` (T-017): a recurring meeting; belongs to no container. */
export const meetingSeriesEntity = defineEntity(meetingSeries);

/** `meeting` (T-017): its audit rows name the project or area it is linked to, so that item's change feed lists it. */
export const meetingEntity = defineEntity(meeting, { containerOf: (row) => row.containerId ?? null });

/** `agenda_topic` (T-017): a topic of a series' backlog; its audit rows name the project or area it is about. */
export const agendaTopicEntity = defineEntity(agendaTopic, { containerOf: (row) => row.containerId ?? null });

/** `agenda_topic_outcome` (T-017): discussed or carried over in one meeting; belongs to no container. */
export const agendaTopicOutcomeEntity = defineEntity(agendaTopicOutcome);

/** `decision` (T-017): a decision of a meeting; its audit rows name the project or area it is about. */
export const decisionEntity = defineEntity(decision, { containerOf: (row) => row.containerId ?? null });

/** `attachment` (T-016): a file of a project, area, note, task or meeting; its audit rows name the project or area when that is its owner. */
export const attachmentEntity = defineEntity(attachment, { containerOf: (row) => (row.ownerEntity === 'container' ? row.ownerId : null) });

/** `tag` (T-019): a free label of the workspace; belongs to no container. */
export const tagEntity = defineEntity(tag);

/** `tag_link` (T-019): one tag on one item; its audit rows name the project or area when that is the item. */
export const tagLinkEntity = defineEntity(tagLink, { containerOf: (row) => (row.entity === 'container' ? row.entityId : null) });

/** `saved_view` (T-019): a saved setup of a screen; belongs to no container. */
export const savedViewEntity = defineEntity(savedView);

/** `custom_field` (T-023): a field the workspace defines; belongs to no container. */
export const customFieldEntity = defineEntity(customField);

/** `custom_field_value` (T-023): one field's value on one item; its audit rows name the project or area when that is the item. */
export const customFieldValueEntity = defineEntity(customFieldValue, { containerOf: (row) => (row.entity === 'container' ? row.entityId : null) });

/** `resource_link` (T-023): a link of a project, area, note or meeting; its audit rows name the project or area when that is its owner. */
export const resourceLinkEntity = defineEntity(resourceLink, { containerOf: (row) => (row.ownerEntity === 'container' ? row.ownerId : null) });

/** `task_dependency` (T-022): one task blocks another; its audit rows name no container (the two tasks can be in two). */
export const taskDependencyEntity = defineEntity(taskDependency);

/** `recurring_template` (T-022): a recurring task template of a project or area; its audit rows name it. */
export const recurringTemplateEntity = defineEntity(recurringTemplate, { containerOf: (row) => row.containerId });

/**
 * Every entity definition by its SQL table name (T-027: the undo of the last action reverts the
 * versions of any of them). A new entity adds its definition here.
 */
export const ENTITY_DEFINITIONS: ReadonlyMap<string, EntityDefinition<SQLiteTable>> = new Map(
  (
    [
      containerEntity,
      folderEntity,
      pinEntity,
      taskEntity,
      organizationEntity,
      personEntity,
      noteEntity,
      linkEntity,
      siteEntity,
      locationEntity,
      meetingSeriesEntity,
      meetingEntity,
      agendaTopicEntity,
      agendaTopicOutcomeEntity,
      decisionEntity,
      attachmentEntity,
      tagEntity,
      tagLinkEntity,
      savedViewEntity,
      customFieldEntity,
      customFieldValueEntity,
      resourceLinkEntity,
      taskDependencyEntity,
      recurringTemplateEntity,
    ] as unknown as EntityDefinition<SQLiteTable>[]
  ).map((d) => [d.name, d]),
);
