// Labels and the type icons of projects, areas, notes, meetings and folders (task T-010; T-046,
// spec UC30: "Type is shown by an icon that does not rely on colour alone: one icon each for
// project, area, note, meeting and folder", § 6.2 "Icons"). Every type has its own Lucide drawing
// in the one text colour, and its name as the accessible name.
import { type MessageKey, msg } from '@valmu/i18n';
import type { ContainerItem, ItemKind, ProjectStatus } from '@valmu/schema';
import { Briefcase, FileText, Folder, Layers, type LucideIcon, MessagesSquare } from 'lucide-react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';

export const KIND_LABELS: Readonly<Record<ItemKind, MessageKey>> = {
  project: msg('tree.kind.project'),
  area: msg('tree.kind.area'),
};

export const STATUS_LABELS: Readonly<Record<ProjectStatus, MessageKey>> = {
  next: msg('project.status.next'),
  active: msg('project.status.active'),
  waiting: msg('project.status.waiting'),
  done: msg('project.status.done'),
  dropped: msg('project.status.dropped'),
};

/** The types that have an icon wherever they are shown (spec UC30). */
export const ITEM_TYPES = ['project', 'area', 'note', 'meeting', 'folder'] as const;
export type ItemType = (typeof ITEM_TYPES)[number];

export const ITEM_TYPE_ICONS: Readonly<Record<ItemType, LucideIcon>> = {
  project: Briefcase,
  area: Layers,
  note: FileText,
  meeting: MessagesSquare,
  folder: Folder,
};

export const ITEM_TYPE_LABELS: Readonly<Record<ItemType, MessageKey>> = {
  project: msg('item.type.project'),
  area: msg('item.type.area'),
  note: msg('item.type.note'),
  meeting: msg('item.type.meeting'),
  folder: msg('item.type.folder'),
};

/** The page of an item: projects under `/projects/<id>`, areas under `/areas/<id>`. */
export function itemPath(item: Pick<ContainerItem, 'id' | 'kind'>): string {
  return item.kind === 'area' ? `/areas/${item.id}` : `/projects/${item.id}`;
}

/** The icon of a type; the type's name is its accessible name. */
export function ItemTypeIcon({ type, size = 16, className }: { type: ItemType; size?: number | undefined; className?: string | undefined }) {
  const { t } = useI18n();
  const Icon = ITEM_TYPE_ICONS[type];
  return (
    <span
      role="img"
      aria-label={t(ITEM_TYPE_LABELS[type])}
      className={cn('inline-flex flex-none items-center justify-center text-muted', className)}
      style={{ width: size, height: size }}
      data-testid="type-marker"
      data-marker={type}
    >
      <Icon aria-hidden="true" size={size} />
    </span>
  );
}

/** The icon of a project or area (an area is `area`, anything else `project`). */
export function TypeMarker({ kind, size, className }: { kind: ItemKind; size?: number | undefined; className?: string | undefined }) {
  return <ItemTypeIcon type={kind === 'area' ? 'area' : 'project'} size={size} className={className} />;
}
