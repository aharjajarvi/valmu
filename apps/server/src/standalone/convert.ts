// "Turn into project" (task T-020; spec UC31: "available on a standalone note or meeting. It creates
// a project in the same folder, named from the title, and links the original to it. The original is
// never deleted or rewritten, so the meeting record survives. Open action items in it become tasks in
// the new project").
//
// In one `writeBatch` through the write path: the project (last in the item's folder, status of a new
// project), the link of the item to it (the item's only change: `container_id` set, `folder_id`
// cleared), and one task per open action item (`openActionItems`), in the order of the text, each
// with `source_ref` the item, owned by "me" like a task made from a line (T-015, T-017). The text
// itself is not rewritten. An undo of the action moves the project and the tasks to the trash and
// makes the item standalone again in its folder.
import { DEFAULT_PROJECT_STATUS, markdownFirstLine, openActionItems, rankBetween } from '@valmu/schema';
import { ApiError } from '../api/errors.ts';
import { createItemRow, toItem } from '../containers/routes.ts';
import { createEntity, getEntity, meetingEntity, noteEntity, taskEntity, updateEntity, type WriteContext, writeBatch } from '../entities/index.ts';
import { mePersonId } from '../people/waiting.ts';
import { defaultSiteFor } from '../sites/rules.ts';
import type { EntryTable } from './rules.ts';

const PROJECT_NAME_MAX = 200;

/** The project's name: the item's title, else the first line of its text, else its date or creation day. */
function projectName(title: string | null, bodyMd: string, date: string | null, createdAt: string): string {
  const name = (title ?? '').trim() || markdownFirstLine(bodyMd).trim() || date || createdAt.slice(0, 10);
  return name.slice(0, PROJECT_NAME_MAX).trim();
}

export function turnIntoProject(ctx: WriteContext, entity: EntryTable, id: string, expectedVersion: number): { project: ReturnType<typeof toItem>; taskIds: string[] } {
  return writeBatch(ctx, () => {
    const db = ctx.db;
    const row = entity === 'note' ? getEntity(db, noteEntity, id) : getEntity(db, meetingEntity, id);
    if (!row || row.switchedAwayAt) throw new ApiError('not-found', `no such ${entity} in this workspace`);
    if (row.deletedAt !== null) throw new ApiError('deleted', `the ${entity} is in the trash`);
    if (entity === 'note' && 'type' in row && row.type !== 'note' && row.type !== 'reference') {
      throw new ApiError('invalid-input', 'only a note or a reference note can be turned into a project');
    }
    if (row.containerId) throw new ApiError('item-linked', `the ${entity} is linked to a project or area; only a standalone one is turned into a project`);
    const project = createItemRow(ctx, {
      kind: 'project',
      name: projectName(row.title ?? null, row.bodyMd, row.date ?? null, row.createdAt),
      folderId: row.folderId ?? null,
      captureCode: null,
      status: DEFAULT_PROJECT_STATUS,
    });
    // The original is linked to the project; nothing else of it changes.
    const link = { containerId: project.id, folderId: null };
    if (entity === 'note') updateEntity(ctx, noteEntity, id, link, { expectedVersion, merge: false });
    else updateEntity(ctx, meetingEntity, id, link, { expectedVersion, merge: false });
    const owner = mePersonId(db, ctx.userId);
    const siteId = defaultSiteFor(db, project.id, null);
    let rank: string | null = null;
    const taskIds = openActionItems(row.bodyMd).map((title) => {
      rank = rankBetween(rank, null);
      return createEntity(ctx, taskEntity, {
        containerId: project.id,
        parentTaskId: null,
        rank,
        title,
        bodyMd: null,
        status: 'todo',
        priority: null,
        dueDate: null,
        startDate: null,
        doneAt: null,
        sourceRef: id,
        ownerPersonId: owner,
        waitingPersonId: null,
        waitingOrganizationId: null,
        waitingSince: null,
        siteId,
      }).row.id;
    });
    return { project: toItem(project), taskIds };
  });
}
