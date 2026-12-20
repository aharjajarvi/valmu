// The centred create dialogs (task T-045; spec § 6 "Create dialogs", "Task editor"; `D-074`). One
// dialog for a task, with the fields of the task editor (TaskCreateForm of TaskEditor.tsx), and one for
// a project, area, note, meeting or folder, with the fields and rules of the form that was under the
// tree: the suggested capture code (T-012), the refusal of a code of digits only, the folder list.
// The defaults come from the open page (defaults.ts). `Esc` closes without creating; the focus then
// returns to the control that opened the dialog. A refusal is shown in the dialog, which keeps its values.
import { useNavigate } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import { type ContainerItem, suggestCaptureCode } from '@valmu/schema';
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Dialog } from '../components/ui/dialog.tsx';
import { ApiFailure, useContainerWrites, useTree } from '../containers/data.ts';
import { itemPath } from '../containers/labels.tsx';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useMeetingsEnabled, useMeetingWrites } from '../meetings/data.ts';
import { useNoteWrites } from '../notes/data.ts';
import { usePageInfo } from '../shell/breadcrumb.tsx';
import { isDigitsOnlyCode } from '../sites/logic.ts';
import { entryPath } from '../standalone/data.ts';
import { FolderSelect, LinkSelect } from '../standalone/parts.tsx';
import { fieldClass } from '../tasks/fields.tsx';
import { TaskCreateForm } from '../tasks/TaskEditor.tsx';
import { CREATE_KIND_LABELS, CreateDialogContext, type CreateKind, type CreateRequest } from './context.ts';
import { createDefaults } from './defaults.ts';

type ItemKind = Exclude<CreateKind, 'task'>;

const TITLES: Readonly<Record<ItemKind, MessageKey>> = {
  project: msg('create.title.project'),
  area: msg('create.title.area'),
  note: msg('create.title.note'),
  meeting: msg('create.title.meeting'),
  folder: msg('create.title.folder'),
};

/** A request with every default filled in. */
type Open =
  | { key: number; kind: 'task'; containerId: string; parentTaskId: string | null }
  | { key: number; kind: ItemKind; folderId: string | null; linkId: string | null };

const labelClass = 'text-xs font-semibold text-muted';

export function CreateDialogProvider({ children }: { children: ReactNode }) {
  const page = usePageInfo();
  const { tree } = useTree();
  // Read at the moment a dialog opens, so that `openCreate` keeps one identity.
  const latest = useRef({ page, tree });
  latest.current = { page, tree };
  const [open, setOpen] = useState<Open | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const counter = useRef(0);

  const openCreate = useCallback((request: CreateRequest) => {
    const defaults = createDefaults(latest.current.page, latest.current.tree);
    const active = document.activeElement;
    opener.current = request.opener !== undefined ? request.opener : active instanceof HTMLElement && active !== document.body ? active : null;
    counter.current += 1;
    const key = counter.current;
    if (request.kind === 'task') {
      setOpen({ key, kind: 'task', containerId: request.containerId ?? defaults.taskContainerId, parentTaskId: request.parentTaskId ?? null });
    } else if (request.folderId !== undefined) {
      setOpen({ key, kind: request.kind, folderId: request.folderId, linkId: null });
    } else {
      setOpen({ key, kind: request.kind, folderId: defaults.folderId, linkId: defaults.containerId });
    }
  }, []);

  // T-045 C2: the focus returns to the control that opened the dialog once it has closed.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const back = opener.current;
    opener.current = null;
    if (back?.isConnected) back.focus();
  }, [open]);

  const close = useCallback(() => setOpen(null), []);
  const value = useMemo(() => ({ openCreate }), [openCreate]);

  return (
    <CreateDialogContext.Provider value={value}>
      {children}
      <TaskDialog request={open?.kind === 'task' ? open : null} onClose={close} />
      <ItemDialog request={open && open.kind !== 'task' ? open : null} onClose={close} />
    </CreateDialogContext.Provider>
  );
}

function TaskDialog({ request, onClose }: { request: Extract<Open, { kind: 'task' }> | null; onClose(): void }) {
  const { t } = useI18n();
  const titleId = useId();
  return (
    <Dialog open={request !== null} onClose={onClose} labelledBy={titleId} testId="task-create-dialog" className="w-[min(560px,calc(100vw-32px))]">
      {request ? (
        <div key={request.key} className="flex flex-col gap-3 p-4">
          <h2 id={titleId} className="text-base font-semibold">
            {request.parentTaskId ? t('task.editor.newSubtask') : t('task.editor.new')}
          </h2>
          <TaskCreateForm target={{ kind: 'create', containerId: request.containerId, parentTaskId: request.parentTaskId }} onCreated={onClose} onCancel={onClose} />
        </div>
      ) : null}
    </Dialog>
  );
}

function ItemDialog({ request, onClose }: { request: Extract<Open, { kind: ItemKind }> | null; onClose(): void }) {
  const titleId = useId();
  return (
    <Dialog open={request !== null} onClose={onClose} labelledBy={titleId} testId="create-dialog" className="w-[min(480px,calc(100vw-32px))]">
      {request ? <ItemForm key={request.key} request={request} titleId={titleId} onClose={onClose} /> : null}
    </Dialog>
  );
}

function ItemForm({ request, titleId, onClose }: { request: Extract<Open, { kind: ItemKind }>; titleId: string; onClose(): void }) {
  const { t } = useI18n();
  const { tree } = useTree();
  const writes = useContainerWrites();
  const noteWrites = useNoteWrites();
  const meetingWrites = useMeetingWrites();
  const meetingsOn = useMeetingsEnabled();
  const navigate = useNavigate();
  const ids = { name: useId(), kind: useId(), code: useId() };
  const [kind, setKind] = useState<ItemKind>(request.kind);
  const [name, setName] = useState('');
  const [folderId, setFolderId] = useState<string | null>(request.folderId);
  const [linkId, setLinkId] = useState<string | null>(request.linkId);
  const [failed, setFailed] = useState<MessageKey | null>(null);
  const busy = useRef(false);
  const items: readonly ContainerItem[] = tree?.items ?? [];
  const container = kind === 'project' || kind === 'area';
  const entry = kind === 'note' || kind === 'meeting';
  // T-012 (spec UC32): a new project or area gets a capture code suggested from its name; it can be
  // changed or cleared. Once the user edits the code, the name no longer changes it.
  const [code, setCode] = useState<string | null>(null);
  const suggested = useMemo(() => suggestCaptureCode(name, items.flatMap((i) => (i.captureCode ? [i.captureCode] : []))), [name, items]);
  const captureCode = (code ?? suggested).trim();
  const kinds: readonly ItemKind[] = ['project', 'area', 'note', ...(meetingsOn ? (['meeting'] as const) : []), 'folder'];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === '' || busy.current) return;
    setFailed(null);
    // T-012 O10: a code of digits only cannot be typed in capture; say why before asking the server.
    if (container && isDigitsOnlyCode(captureCode)) {
      setFailed(msg('site.code.needsLetter'));
      return;
    }
    busy.current = true;
    try {
      if (kind === 'folder') {
        await writes.createFolder({ name, parentFolderId: folderId });
        onClose();
      } else if (kind === 'note') {
        // T-020 (spec UC31): a note linked to a project or area, or standalone in the chosen folder.
        const note = await noteWrites.create({ type: 'note', title: name.trim(), ...(linkId ? { containerId: linkId } : { folderId }) });
        onClose();
        await navigate({ to: entryPath({ entity: 'note', id: note.id }) });
      } else if (kind === 'meeting') {
        const meeting = await meetingWrites.createMeeting({ title: name.trim(), ...(linkId ? { containerId: linkId } : { folderId }) });
        onClose();
        await navigate({ to: entryPath({ entity: 'meeting', id: meeting.id }) });
      } else {
        const item = await writes.createItem({ kind, name, folderId, ...(captureCode !== '' ? { captureCode } : {}) });
        onClose();
        await navigate({ to: itemPath(item) });
      }
    } catch (err) {
      setFailed(err instanceof ApiFailure && err.code === 'capture-code-taken' ? msg('project.error.captureCodeTaken') : msg('project.error.generic'));
    } finally {
      busy.current = false;
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} data-testid="create-form" data-kind={kind} className="flex flex-col gap-3 p-4">
      <h2 id={titleId} className="text-base font-semibold">
        {t(TITLES[kind])}
      </h2>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.name} className={labelClass}>
          {t('tree.form.name')}
        </label>
        <input id={ids.name} data-testid="create-name" className={fieldClass} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.kind} className={labelClass}>
          {t('tree.form.type')}
        </label>
        <select id={ids.kind} data-testid="create-kind" className={fieldClass} value={kind} onChange={(e) => setKind(kinds.find((k) => k === e.target.value) ?? 'project')}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {t(CREATE_KIND_LABELS[k])}
            </option>
          ))}
        </select>
      </div>
      {container ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.code} className={labelClass}>
            {t('project.captureCode')}
          </label>
          <input
            id={ids.code}
            data-testid="create-capture-code"
            className={cn(fieldClass, 'font-mono')}
            value={code ?? suggested}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
          />
        </div>
      ) : null}
      {entry ? (
        <div className="flex flex-col gap-1 text-xs font-semibold">
          <LinkSelect value={linkId} onChange={setLinkId} testId="create-container" />
        </div>
      ) : null}
      {entry && linkId ? null : (
        <div className="flex flex-col gap-1 text-xs font-semibold">
          <FolderSelect value={folderId} onChange={setFolderId} testId="create-inside" />
        </div>
      )}
      {failed ? (
        <p role="alert" data-testid="create-error" className="text-[13px] text-danger">
          {t(failed)}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        <Button size="sm" data-testid="create-cancel" onClick={onClose}>
          {t('tree.form.cancel')}
        </Button>
        <Button type="submit" size="sm" variant="primary" data-testid="create-submit">
          {t('tree.form.create')}
        </Button>
      </div>
    </form>
  );
}
