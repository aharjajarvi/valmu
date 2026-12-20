// The defaults of a create dialog from the open page (task T-045 C3; spec § 6 "Create dialogs").
//
// | Open page | Task goes to | Note, meeting linked to | Project, area, folder, note, meeting in folder |
// |---|---|---|---|
// | Project or area P, or a note or meeting of P | P | P | the folder of P |
// | Standalone note or meeting in folder F | the Inbox | nothing | F |
// | Any other page | the Inbox | nothing | the top level |
//
// The page tells the shell about itself with <PagePath> (breadcrumb.tsx): `container` is the project
// or area of the page. A standalone note or meeting has no container; its path is Projects › folders ›
// title, so its folder is the last folder part of the path. A path that ends with a folder part is the
// Projects screen at that folder, which is "any other page".
import type { Crumb } from '../shell/breadcrumb.tsx';

export interface CreateDefaults {
  /** The project, area or Inbox of a new task. */
  taskContainerId: string;
  /** The project or area a new note or meeting is linked to; null: standalone. */
  containerId: string | null;
  /** The folder of a new project, area, folder, or standalone note or meeting; null: the top level. */
  folderId: string | null;
}

interface TreeLike {
  inbox: { id: string };
  items: readonly { id: string; folderId: string | null }[];
  folders: readonly { id: string }[];
}

interface PageLike {
  parts: readonly Crumb[];
  container?: string | null | undefined;
}

const folderOf = (part: Crumb | undefined): string | undefined => part?.search?.['folder'];

export function createDefaults(page: PageLike | null, tree: TreeLike | undefined): CreateDefaults {
  const inbox = tree?.inbox.id ?? '';
  const none: CreateDefaults = { taskContainerId: inbox, containerId: null, folderId: null };
  if (!page || !tree) return none;
  const item = page.container ? tree.items.find((i) => i.id === page.container) : undefined;
  if (item) return { taskContainerId: item.id, containerId: item.id, folderId: item.folderId };
  const parts = page.parts;
  if (parts.length === 0 || folderOf(parts[parts.length - 1]) !== undefined) return none;
  const folderId = parts.map(folderOf).filter((f): f is string => f !== undefined).pop();
  if (folderId === undefined || !tree.folders.some((f) => f.id === folderId)) return none;
  return { ...none, folderId };
}
