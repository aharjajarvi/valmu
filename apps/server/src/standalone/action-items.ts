// "Action items to tasks" (task T-041; spec UC31: "an unchecked checkbox line (`- [ ]`) in a note or
// meeting can be turned into a task, one at a time or all at once. The task goes to the linked project
// (or the Inbox), keeps a `source_ref` back to the note, and the line in the note then shows the task's
// live status").
//
// One `writeBatch`: the tasks, the text with a link to its task at the end of each turned line
// (`linkActionItems`) and the link rows of that text. The write is based on the version the client read
// its lines from, so of two clicks or two tabs only the first makes tasks: the second is refused, or
// finds no open line. An open line whose task exists already (a live task with this item as its
// `source_ref`, the same title and no link in the text: made by "turn into project", which does not
// rewrite the text, or whose link was overwritten in a conflict) is linked to that task.
import { type ActionItemsToTasksRequest, type ActionItemsToTasksResponse, NOTE_BODY_MAX } from '@valmu/schema';
import { extractEntityLinks, linkActionItems, openActionItemLines } from '@valmu/schema/markdown';
import { ApiError } from '../api/errors.ts';
import type { Db } from '../db/sqlite.ts';
import { createEntity, getEntity, meetingEntity, noteEntity, taskEntity, updateEntity, type WriteContext, writeBatch, WriteError } from '../entities/index.ts';
import { syncLinks } from '../notes/links.ts';
import { mePersonId, requireLivePerson } from '../people/waiting.ts';
import { defaultSiteFor } from '../sites/rules.ts';
import { liveSiblings, placeAt, requireTargetContainer } from '../tasks/routes.ts';
import { requireCurrentHalf } from './rules.ts';

/** Creates the task of an action item, last in its container; returns its ID. Call inside `writeBatch`. */
export function createActionItemTask(ctx: WriteContext, item: { containerId: string; title: string; sourceRef: string; ownerPersonId: string | null }): string {
  const siblings = liveSiblings(ctx.db, item.containerId, null);
  return createEntity(ctx, taskEntity, {
    containerId: item.containerId,
    parentTaskId: null,
    rank: placeAt(ctx, siblings, siblings.length),
    title: item.title,
    bodyMd: null,
    status: 'todo',
    priority: null,
    dueDate: null,
    startDate: null,
    doneAt: null,
    sourceRef: item.sourceRef,
    ownerPersonId: item.ownerPersonId,
    waitingPersonId: null,
    waitingOrganizationId: null,
    waitingSince: null,
    siteId: defaultSiteFor(ctx.db, item.containerId, null),
  }).row.id;
}

/** The live tasks made from the item that its text does not link to, oldest first. */
function unlinkedTasks(db: Db, sourceRef: string, bodyMd: string): { id: string; title: string }[] {
  const linked = new Set(extractEntityLinks(bodyMd).map((r) => r.id));
  const rows = db.prepare('SELECT id, title FROM task WHERE source_ref = ? AND deleted_at IS NULL ORDER BY created_at, id').all(sourceRef) as { id: string; title: string }[];
  return rows.filter((r) => !linked.has(r.id));
}

export function actionItemsToTasks(ctx: WriteContext, request: ActionItemsToTasksRequest): ActionItemsToTasksResponse {
  const { entity, id, expectedVersion, line } = request;
  return writeBatch(ctx, () => {
    const db = ctx.db;
    const row = entity === 'note' ? getEntity(db, noteEntity, id) : getEntity(db, meetingEntity, id);
    if (!row) throw new ApiError('not-found', `no such ${entity} in this workspace`);
    requireCurrentHalf(row, entity);
    if (row.deletedAt !== null) throw new ApiError('deleted', `the ${entity} is in the trash`);
    // Before the lines are read: a line number means something only in the version it was read from.
    if (row.version !== expectedVersion) {
      throw new WriteError('version-conflict', `${entity} ${id} is at version ${row.version}, the request was based on version ${expectedVersion}`, row);
    }
    const open = openActionItemLines(row.bodyMd);
    const chosen = line === undefined ? open : open.filter((i) => i.line === line);
    if (line !== undefined && chosen.length === 0) throw new ApiError('invalid-input', `line ${line} is not an open action item`);
    if (chosen.length === 0) return { version: row.version, bodyMd: row.bodyMd, items: [] };

    const containerId = requireTargetContainer(db, row.containerId ?? (db.prepare("SELECT id FROM container WHERE kind = 'inbox'").pluck().get() as string));
    const owner = request.ownerPersonId === undefined ? mePersonId(db, ctx.userId) : request.ownerPersonId === null ? null : requireLivePerson(db, request.ownerPersonId);
    const unlinked = unlinkedTasks(db, id, row.bodyMd);
    const items = chosen.map(({ line: at, title }) => {
      const made = unlinked.findIndex((t) => t.title === title);
      const existing = made < 0 ? undefined : unlinked.splice(made, 1)[0];
      const taskId = existing?.id ?? createActionItemTask(ctx, { containerId, title, sourceRef: id, ownerPersonId: owner });
      return { line: at, taskId, title, created: existing === undefined };
    });
    const bodyMd = linkActionItems(row.bodyMd, items);
    // A longer text could never be saved from the editor again.
    if (bodyMd.length > NOTE_BODY_MAX) throw new ApiError('invalid-input', 'the text would be too long with the links to the tasks');
    const updated =
      entity === 'note'
        ? updateEntity(ctx, noteEntity, id, { bodyMd }, { expectedVersion, merge: false }).row
        : updateEntity(ctx, meetingEntity, id, { bodyMd }, { expectedVersion, merge: false }).row;
    syncLinks(ctx, entity, id, bodyMd);
    return { version: updated.version, bodyMd, items };
  });
}
