// "Action items to tasks" on the note and meeting pages (task T-041; spec UC31, § 6 "create tasks from
// open action items"): the open items of the text as a list under the editor, each with its button, and
// one button for all of them. The list follows what is typed. The text is saved before the server turns
// lines of that saved version into tasks (`Autosave.transform`), so nothing is made from an older text
// and nothing typed meanwhile is lost; the server refuses the second of two clicks or two tabs.
import { type MessageKey, msg } from '@valmu/i18n';
import type { ActionItemsToTasksResponse, EntryEntity } from '@valmu/schema';
import { type ActionItem, openActionItemLines, relinkActionItems } from '@valmu/schema/markdown';
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { errorMessage } from '../meetings/parts.tsx';
import type { Autosave } from '../notes/autosave.ts';
import { useStandaloneWrites } from './data.ts';

type Made = ActionItemsToTasksResponse['items'];

/** Asks for the owner of an action item's task: a person, null for nobody, undefined when cancelled. */
export type PickOwner = (title: string) => Promise<string | null | undefined>;

/** Nothing was made, for a reason the page tells. */
class ActionItemError extends Error {
  constructor(readonly key: MessageKey) {
    super(key);
  }
}

function errorKey(err: unknown): MessageKey {
  return err instanceof ActionItemError ? err.key : errorMessage(err);
}

export interface ActionItems {
  /** The open action items of the text as it is in the editor. */
  open: ActionItem[];
  /** Turns one item, or (null) every open one, into tasks; `owner` undefined is "me". */
  convert(item: ActionItem | null, owner?: string | null): Promise<Made>;
}

export function useActionItems(of: { entity: EntryEntity; id: string } | null, autosave: Autosave): ActionItems {
  const { actionItemsToTasks } = useStandaloneWrites();
  const { text, transform } = autosave;
  const entity = of?.entity;
  const id = of?.id;
  const open = useMemo(() => (id === undefined || text === undefined ? [] : openActionItemLines(text)), [id, text]);
  const convert = useCallback(
    async (item: ActionItem | null, owner?: string | null): Promise<Made> => {
      let made: Made = [];
      if (!entity || !id) return made;
      const ran = await transform(async (saved) => {
        let line: number | undefined;
        if (item) {
          // The line may have moved since the click; it must still be there, and open.
          const same = openActionItemLines(saved.bodyMd).filter((i) => i.source === item.source);
          line = (same.find((i) => i.line === item.line) ?? (same.length === 1 ? same[0] : undefined))?.line;
          if (line === undefined) throw new ActionItemError(msg('actionItems.error.changed'));
        }
        const answer = await actionItemsToTasks(entity, id, saved.version, {
          ...(line === undefined ? {} : { line }),
          ...(owner === undefined ? {} : { ownerPersonId: owner }),
        });
        made = answer.items;
        return { version: answer.version, bodyMd: answer.bodyMd, rebase: (typed) => relinkActionItems(saved.bodyMd, typed, answer.items) };
      });
      if (!ran) throw new ActionItemError(msg('actionItems.error.unsaved'));
      return made;
    },
    [transform, actionItemsToTasks, entity, id],
  );
  return { open, convert };
}

export function ActionItemsPanel({ items, pickOwner }: { items: ActionItems; pickOwner?: PickOwner | undefined }) {
  const { t } = useI18n();
  const titleId = useId();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string } | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  // The pressed button is gone with its line, so the notice takes the focus. In an effect, not in an
  // animation frame: a frame can come before React has drawn the notice, and the focus would be lost.
  useLayoutEffect(() => {
    if (notice && !notice.error && document.activeElement === document.body) noticeRef.current?.focus();
  }, [notice]);

  const run = async (item: ActionItem | null) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const owner = item && pickOwner ? await pickOwner(item.title) : null;
      if (owner === undefined) return;
      const made = await items.convert(item, item && pickOwner ? owner : undefined);
      const created = made.filter((m) => m.created).length;
      const linked = made.length - created;
      setNotice({
        error: false,
        text: [
          ...(created > 0 || linked === 0 ? [t('actionItems.created', { count: created })] : []),
          ...(linked > 0 ? [t('actionItems.linked', { count: linked })] : []),
        ].join(' '),
      });
    } catch (err) {
      setNotice({ error: true, text: t(errorKey(err)) });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  if (items.open.length === 0 && !notice) return null;
  return (
    <section data-testid="action-items" aria-labelledby={titleId} className="flex flex-col gap-1.5 rounded-md border border-line p-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={titleId} className="text-sm font-semibold">
          {t('actionItems.title')}
        </h2>
        {items.open.length > 0 ? (
          <Button size="sm" data-testid="action-items-all" disabled={busy} onClick={() => void run(null)}>
            {t('actionItems.all', { count: items.open.length })}
          </Button>
        ) : null}
      </div>
      {items.open.length > 0 ? (
        <ul aria-labelledby={titleId} className="flex flex-col gap-1">
          {items.open.map((item) => (
            <li key={item.line} data-testid="action-item" className="flex items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
              <Button size="sm" data-testid="action-item-to-task" aria-label={t('actionItems.oneLabel', { title: item.title })} disabled={busy} onClick={() => void run(item)}>
                {t('actionItems.one')}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {notice ? (
        <p ref={noticeRef} tabIndex={-1} role={notice.error ? 'alert' : 'status'} data-testid="action-items-notice" className={notice.error ? 'text-[13px] text-danger' : 'text-[13px] text-muted'}>
          {notice.text}
        </p>
      ) : null}
    </section>
  );
}
