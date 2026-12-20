// The `[[` and `@` pickers (task T-015; spec § 9, § 4 UC13 "People can be mentioned in Markdown
// with `@`"). One list for both views of the editor: it opens under the trigger, follows what is
// typed after it, and takes `↑`, `↓`, `Enter`, `Tab` and `Esc` from the editor while it is open.
import type { LinkTarget } from '@valmu/schema';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { TARGET_TYPE_LABELS, useTargetName } from './data.ts';
import type { PickerKind } from './text.ts';

export function Picker({
  kind,
  items,
  active,
  left,
  top,
  onChoose,
  onHover,
}: {
  kind: PickerKind;
  items: readonly LinkTarget[];
  active: number;
  left: number;
  top: number;
  onChoose(item: LinkTarget): void;
  onHover(index: number): void;
}) {
  const { t } = useI18n();
  const name = useTargetName();
  return (
    <div
      role="listbox"
      aria-label={kind === 'person' ? t('editor.picker.people') : t('editor.picker.links')}
      data-testid="editor-picker"
      data-kind={kind}
      style={{ position: 'fixed', left, top, zIndex: 40 }}
      className="max-h-72 w-80 overflow-y-auto rounded-md border border-line bg-surface p-1 shadow-lg"
    >
      {items.length === 0 ? (
        <p className="px-2 py-1 text-[13px] text-muted">{t('editor.picker.none')}</p>
      ) : (
        items.map((item, i) => (
          <div
            key={`${item.type}:${item.id}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === active}
            data-testid="editor-picker-option"
            data-id={item.id}
            onMouseDown={(e) => {
              e.preventDefault();
              onChoose(item);
            }}
            onMouseEnter={() => onHover(i)}
            className={cn('flex cursor-pointer items-baseline gap-2 rounded px-2 py-1 text-[13px]', i === active ? 'bg-accent text-on-accent' : 'text-fg')}
          >
            <span className="min-w-0 flex-1 truncate">{name(item)}</span>
            <span className={cn('flex-none text-[11.5px]', i === active ? 'text-on-accent' : 'text-muted')}>{t(TARGET_TYPE_LABELS[item.type])}</span>
          </div>
        ))
      )}
    </div>
  );
}
