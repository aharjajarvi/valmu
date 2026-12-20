// The "Folders and order" list of the Projects screen (task T-034; spec UC30 "Folders can be
// created, renamed, moved, reordered and deleted", "can be moved at any time"): every folder,
// project and area in tree order, each with "up", "down" and "move to…", and the folders with
// rename and delete. Every action works with the mouse and with the keyboard alone: the buttons
// are in the tab order, "move to…" opens a menu that the arrow keys walk, and the shortcuts
// `list.orderUp` and `list.orderDown` of the shortcut table (default Alt+↑, Alt+↓) move the row that
// has the focus. A move is one request (`POST …/move` with `afterId`); the server refuses a folder
// moved into itself or into one of its subfolders, and the row shows why. T-046 (spec § 6.2): the
// row actions are icon buttons with their label as name and tooltip; a folder shows its type icon.
import { Link } from '@tanstack/react-router';
import { type MessageKey, msg } from '@valmu/i18n';
import type { ContainerItem, Folder } from '@valmu/schema';
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, FolderInput, Pencil, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { strokeParts, strokes } from '../shortcuts/keys.ts';
import { useBindings, useShortcut } from '../shortcuts/engine.tsx';
import { afterIdForStep, ApiFailure, folderOptions, useContainerWrites } from './data.ts';
import { ItemTypeIcon, itemPath, TypeMarker } from './labels.tsx';

type Row =
  | { type: 'folder'; id: string; folder: Folder; depth: number; siblings: readonly string[]; empty: boolean }
  | { type: 'item'; id: string; item: ContainerItem; depth: number; siblings: readonly string[] };

/** Which control of a row had the focus, so that it gets it back after the row moved. */
type Control = 'up' | 'down' | 'move';

/** How long after a move a new tree still gives the focus back to the moved row. */
const FOCUS_RESTORE_MS = 1000;

/** Tree order, as in the sidebar: a folder, its subfolders, its items; then the items at the top level. */
export function organiseRows(folders: readonly Folder[], items: readonly ContainerItem[]): Row[] {
  const rows: Row[] = [];
  const walk = (parent: string | null, depth: number) => {
    const subfolders = folders.filter((f) => f.parentFolderId === parent);
    for (const folder of subfolders) {
      const empty = !folders.some((f) => f.parentFolderId === folder.id) && !items.some((i) => i.folderId === folder.id);
      rows.push({ type: 'folder', id: folder.id, folder, depth, siblings: subfolders.map((f) => f.id), empty });
      walk(folder.id, depth + 1);
    }
    const here = items.filter((i) => i.folderId === parent);
    for (const item of here) rows.push({ type: 'item', id: item.id, item, depth, siblings: here.map((i) => i.id) });
  };
  walk(null, 0);
  return rows;
}

const MOVE_ERRORS: Partial<Record<string, MessageKey>> = {
  'version-conflict': msg('project.error.versionConflict'),
  'folder-not-empty': msg('folder.notEmpty'),
};

function moveError(row: Row, err: unknown): MessageKey {
  if (err instanceof ApiFailure) {
    // The only invalid move the list offers: a folder into itself or into one of its subfolders.
    if (row.type === 'folder' && err.code === 'invalid-input') return msg('folder.error.intoItself');
    const known = MOVE_ERRORS[err.code];
    if (known) return known;
  }
  return msg('project.error.generic');
}

interface Destination {
  id: string | null;
  label: string;
  depth: number;
  current: boolean;
}

/** The destinations of "move to…": a menu whose items the arrow keys walk; `Esc` closes it. */
function DestinationMenu({ label, destinations, onChoose, onClose }: { label: string; destinations: readonly Destination[]; onChoose(id: string | null): void; onClose(): void }) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    menuItems(ref.current)[0]?.focus();
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = menuItems(ref.current);
    const at = document.activeElement instanceof HTMLButtonElement ? items.indexOf(document.activeElement) : -1;
    const go = (i: number) => {
      e.preventDefault();
      e.stopPropagation();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(items.length - 1);
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div ref={ref} role="menu" tabIndex={-1} aria-label={label} data-testid="order-menu" onKeyDown={onKeyDown} className="ml-6 flex flex-col gap-px rounded-md border border-line bg-surface-2 p-1">
      {destinations.map((d) => (
        <button
          key={d.id ?? ''}
          type="button"
          role="menuitem"
          data-testid="order-destination"
          disabled={d.current}
          onClick={() => onChoose(d.id)}
          className="flex min-h-[28px] w-full items-center rounded-[5px] pr-2 text-left text-[13px] text-fg hover:bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:text-muted"
          style={{ paddingLeft: `${8 + d.depth * 14}px` }}
        >
          {d.current ? t('tree.order.currentFolder', { name: d.label }) : d.label}
        </button>
      ))}
    </div>
  );
}

/** The destinations of a menu that can be chosen (the current folder cannot). */
function menuItems(menu: HTMLElement | null): HTMLButtonElement[] {
  return Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
}

interface RowHandle {
  step(dir: -1 | 1, control: Control): void;
}

function OrderRow({
  row,
  folders,
  register,
  focusLater,
}: {
  row: Row;
  folders: readonly Folder[];
  register(id: string, handle: RowHandle | null): void;
  focusLater(id: string, control: Control): void;
}) {
  const { t } = useI18n();
  const writes = useContainerWrites();
  const menuId = useId();
  const [menu, setMenu] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<MessageKey | null>(null);
  const index = row.siblings.indexOf(row.id);
  const up = afterIdForStep(row.siblings, index, -1);
  const down = afterIdForStep(row.siblings, index, 1);
  const label = row.type === 'folder' ? row.folder.name : (row.item.name ?? '');
  const parent = row.type === 'folder' ? row.folder.parentFolderId : row.item.folderId;

  const move = async (parentId: string | null, afterId: string | null | undefined, control: Control) => {
    setError(null);
    try {
      if (row.type === 'folder') await writes.moveFolder(row.folder, parentId, afterId);
      else await writes.moveItem(row.item, parentId, afterId);
      focusLater(row.id, control);
    } catch (err) {
      setError(moveError(row, err));
    }
  };
  const step = (dir: -1 | 1, control: Control) => {
    const afterId = dir === -1 ? up : down;
    if (afterId !== undefined) void move(parent, afterId, control);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    register(row.id, { step: (dir, control) => stepRef.current(dir, control) });
    return () => register(row.id, null);
  }, [row.id, register]);

  const rename = async (e: FormEvent) => {
    e.preventDefault();
    if (row.type !== 'folder') return;
    setError(null);
    try {
      if (name.trim() !== row.folder.name) await writes.renameFolder(row.folder, name);
      setRenaming(false);
    } catch {
      setError(msg('project.error.generic'));
    }
  };
  const remove = async () => {
    if (row.type !== 'folder') return;
    setError(null);
    // D-030: the client refuses a folder with live content from its own data; the server checks again.
    if (!row.empty) {
      setError(msg('folder.notEmpty'));
      return;
    }
    try {
      await writes.deleteFolder(row.folder);
    } catch (err) {
      setError(moveError(row, err));
    }
  };

  const destinations: Destination[] = [
    { id: null, label: t('tree.topLevel'), depth: 0, current: parent === null },
    ...folderOptions(folders).map(({ folder, depth }) => ({ id: folder.id, label: folder.name, depth: depth + 1, current: folder.id === parent })),
  ];
  const closeMenu = () => {
    setMenu(false);
    document.querySelector<HTMLElement>(`[data-order-id="${row.id}"] [data-order-control="move"]`)?.focus();
  };

  return (
    <li
      data-testid={row.type === 'folder' ? 'folder-row' : 'order-item-row'}
      data-order-row=""
      data-order-id={row.id}
      tabIndex={-1}
      className="flex flex-col gap-1 rounded-[5px] py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      style={{ paddingLeft: `${row.depth * 18}px` }}
    >
      {renaming && row.type === 'folder' ? (
        <form onSubmit={(e) => void rename(e)} className="flex items-center gap-1.5">
          <input
            aria-label={t('tree.form.name')}
            data-testid="folder-name-input"
            className="min-h-[28px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" size="sm" variant="primary" data-testid="folder-rename-save">
            {t('project.save')}
          </Button>
          <Button size="sm" onClick={() => setRenaming(false)}>
            {t('tree.form.cancel')}
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-1.5">
          {row.type === 'folder' ? (
            <span data-testid="order-name" className="inline-flex min-w-0 flex-1 items-center gap-1.5 truncate text-sm font-medium">
              <ItemTypeIcon type="folder" />
              {label}
            </span>
          ) : (
            <Link
              to={itemPath(row.item)}
              data-testid="order-name"
              className="inline-flex min-w-0 flex-1 items-center gap-1.5 truncate text-[13px] text-accent hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <TypeMarker kind={row.item.kind === 'area' ? 'area' : 'project'} />
              {label}
            </Link>
          )}
          {/* T-046: the row actions are icon buttons; each label is the name and the tooltip. */}
          <IconButton icon={ArrowUp} data-testid="order-up" data-order-control="up" label={t('tree.order.upLabel', { name: label })} disabled={up === undefined} onClick={() => step(-1, 'up')} />
          <IconButton icon={ArrowDown} data-testid="order-down" data-order-control="down" label={t('tree.order.downLabel', { name: label })} disabled={down === undefined} onClick={() => step(1, 'down')} />
          <IconButton
            icon={FolderInput}
            data-testid="order-move"
            data-order-control="move"
            label={t('tree.order.moveToLabel', { name: label })}
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-controls={menu ? menuId : undefined}
            onClick={() => setMenu(!menu)}
          />
          {row.type === 'folder' ? (
            <>
              <IconButton
                icon={Pencil}
                data-testid="folder-rename"
                label={t('icon.folder.rename', { name: label })}
                onClick={() => {
                  setName(row.folder.name);
                  setRenaming(true);
                }}
              />
              <IconButton icon={Trash2} data-testid="folder-delete" label={t('icon.folder.delete', { name: label })} onClick={() => void remove()} />
            </>
          ) : null}
        </div>
      )}
      {menu ? (
        <div id={menuId}>
          <DestinationMenu
            label={t('tree.order.destinations', { name: label })}
            destinations={destinations}
            onClose={closeMenu}
            onChoose={(id) => {
              setMenu(false);
              void move(id, undefined, 'move');
            }}
          />
        </div>
      ) : null}
      {error ? (
        <p role="alert" data-testid="order-error" className="text-xs text-danger">
          {t(error)}
        </p>
      ) : null}
    </li>
  );
}

/**
 * After a move the row is in its new place: the focus goes back to the control that moved it, or
 * to the row when that control is now disabled (the first row has no "up").
 */
function applyFocus(pending: { current: { id: string; control: Control } | null }): void {
  const target = pending.current;
  if (!target) return;
  const rowEl = document.querySelector<HTMLElement>(`[data-order-id="${target.id}"]`);
  if (!rowEl) return;
  const control = rowEl.querySelector<HTMLButtonElement>(`[data-order-control="${target.control}"]`);
  (control && !control.disabled ? control : rowEl).focus();
}

/** Every folder, project and area in tree order, with the controls that move, reorder, rename and delete them. */
export function OrganiseList({ folders, items }: { folders: readonly Folder[]; items: readonly ContainerItem[] }) {
  const { t } = useI18n();
  const bindings = useBindings();
  const handles = useRef(new Map<string, RowHandle>());
  const pendingFocus = useRef<{ id: string; control: Control } | null>(null);
  const rows = organiseRows(folders, items);

  const register = useCallback((id: string, handle: RowHandle | null) => {
    if (handle) handles.current.set(id, handle);
    else handles.current.delete(id);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each new tree, when the moved row is in place
  useEffect(() => applyFocus(pendingFocus), [folders, items]);
  const focusLater = useCallback((id: string, control: Control) => {
    const target = { id, control };
    pendingFocus.current = target;
    requestAnimationFrame(() => applyFocus(pendingFocus));
    // Moving a focused element in the DOM takes its focus away; the tree may re-render a moment
    // after the write. Later trees (another tab's change) leave the focus where the user put it.
    setTimeout(() => {
      if (pendingFocus.current === target) pendingFocus.current = null;
    }, FOCUS_RESTORE_MS);
  }, []);

  const focusedRow = (): string | null => {
    const el = document.activeElement instanceof HTMLElement ? document.activeElement.closest<HTMLElement>('[data-order-row]') : null;
    return el?.dataset['orderId'] ?? null;
  };
  const stepFocused = (dir: -1 | 1) => {
    const id = focusedRow();
    if (id) handles.current.get(id)?.step(dir, dir === -1 ? 'up' : 'down');
  };
  useShortcut('list.orderUp', () => stepFocused(-1));
  useShortcut('list.orderDown', () => stepFocused(1));

  const keys = (id: string) => (bindings[id] ?? []).map((sequence) => strokes(sequence).map((s) => strokeParts(s).join('+')).join(' ')).join(', ');

  return (
    <>
      <p data-testid="order-hint" className="py-1 text-xs text-muted">
        {t('folder.organise.hint', { up: keys('list.orderUp'), down: keys('list.orderDown') })}
      </p>
      {rows.length === 0 ? (
        <p className="py-2 text-sm text-muted">{t('folder.none')}</p>
      ) : (
        <ul data-testid="folders-list" className="flex flex-col">
          {rows.map((row) => (
            <OrderRow key={row.id} row={row} folders={folders} register={register} focusLater={focusLater} />
          ))}
        </ul>
      )}
    </>
  );
}
