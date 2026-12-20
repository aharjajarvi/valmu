// The create dialogs of the shell (task T-045; spec § 6 "Create dialogs", "Task editor"; `D-074`):
// "New" in the top bar, the "+" of the tree, `n` on a list and the create buttons of the screens open
// one centred dialog through `useCreateDialog().openCreate(...)`. The provider is CreateDialogs.tsx.
import { type MessageKey, msg } from '@valmu/i18n';
import { createContext, useContext } from 'react';

export const CREATE_KINDS = ['task', 'project', 'area', 'note', 'meeting', 'folder'] as const;
export type CreateKind = (typeof CREATE_KINDS)[number];

/** The name of each kind in the "New" menu and the type list of the dialog. */
export const CREATE_KIND_LABELS: Readonly<Record<CreateKind, MessageKey>> = {
  task: msg('create.kind.task'),
  project: msg('create.kind.project'),
  area: msg('create.kind.area'),
  note: msg('create.kind.note'),
  meeting: msg('create.kind.meeting'),
  folder: msg('create.kind.folder'),
};

export interface CreateRequest {
  kind: CreateKind;
  /** A task: its project, area or Inbox. Left out: the default of the open page. */
  containerId?: string;
  /** A task: the parent of a new subtask. */
  parentTaskId?: string | null;
  /** A project, area, folder, note or meeting: its folder. Given, a note or meeting is not linked by default. */
  folderId?: string | null;
  /** The control that gets the focus back when the dialog closes; left out: the element focused now. */
  opener?: HTMLElement | null;
}

export interface CreateDialogValue {
  openCreate(request: CreateRequest): void;
}

export const CreateDialogContext = createContext<CreateDialogValue | null>(null);

export function useCreateDialog(): CreateDialogValue {
  const value = useContext(CreateDialogContext);
  if (!value) throw new Error('useCreateDialog() outside <CreateDialogProvider>');
  return value;
}
