// The one editor of notes, log entries, task bodies, meeting notes and journal pages (task T-015;
// spec § 9 "Editor: formatted view with a raw Markdown toggle", § 6.1 Editor shortcuts). Both views
// edit the same stored text; switching keeps the cursor near the same place and writes nothing, so
// it creates no version. The view is toggled with the toolbar button or the shortcut row
// `editor.toggleMarkdown` (`Ctrl+Alt+M`), and the last used view is remembered.
import './editor.css';
import { msg } from '@valmu/i18n';
import type { AttachmentOwner, LinkTarget } from '@valmu/schema';
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { failureKey } from '../attachments/errors.ts';
import { Button } from '../components/ui/button.tsx';
import { useI18n } from '../i18n/context.tsx';
import { useBindings } from '../shortcuts/engine.tsx';
import { strokeFromEvent } from '../shortcuts/keys.ts';
import { type FileSource, pastedFileNames, useAttachFiles, useAttachmentHooks } from './attach.ts';
import { blockStartLines } from './content.ts';
import { useLinkSearch, useLinkTitles, useStatusMark, useTargetName } from './data.ts';
import type { EditorHooks } from './extensions.ts';
import { FormattedView, type TriggerAt, type ViewHandle } from './FormattedView.tsx';
import { useEditorMode } from './mode.ts';
import { useOpenTarget } from './open.ts';
import { Picker } from './Picker.tsx';
import { RawView } from './RawView.tsx';
import type { LineToTask } from './text.ts';

export interface MarkdownEditorProps {
  value: string;
  onChange(markdown: string): void;
  /** Accessible name of the text area. */
  label: string;
  /** Test ID of the editable element of either view. */
  testId?: string;
  readOnly?: boolean;
  /**
   * Turns the line at the cursor into a task (UC2, UC14): shows the toolbar button. Gets the line's
   * text as the title; returns the new task (its link is appended to the line), or null.
   */
  onLineToTask?: LineToTask;
  /**
   * T-016: the item a pasted image or a dropped file is attached to (a note, a log entry, a task, a
   * meeting). Without it, files are not taken.
   */
  attachTo?: AttachmentOwner | null | undefined;
  /** T-037 O1: the cursor starts in the text, so typing needs no click (a new log entry). */
  autoFocus?: boolean;
}

type Notice = { kind: 'ok' | 'error'; text: string } | null;

/** Shortcut rows of the page that keep working while the cursor is in the editor. */
const PAGE_ACTIONS = ['editor.save', 'editor.saveClose', 'global.close'];

export function MarkdownEditor({ value, onChange, label, testId = 'markdown-editor', readOnly = false, onLineToTask, attachTo, autoFocus = false }: MarkdownEditorProps) {
  const { t } = useI18n();
  const attachmentHooks = useAttachmentHooks();
  const attach = useAttachFiles(readOnly ? null : attachTo);
  const attachRef = useRef(attach);
  attachRef.current = attach;
  const fileInput = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useEditorMode();
  const bindings = useBindings();
  const name = useTargetName();
  const open = useOpenTarget();
  const { titles } = useLinkTitles(value);
  const statusMark = useStatusMark();
  const viewRef = useRef<ViewHandle>(null);
  // Where the cursor starts in a view that mounts; T-037 O1: the first block when `autoFocus`.
  const [startAt, setStartAt] = useState<number | null>(autoFocus && !readOnly ? 0 : null);
  const valueRef = useRef(value);
  valueRef.current = value;
  // T-037 O5: the names this editor gave pasted files, so a second paste before the first is in the text gets another.
  const pastedNames = useRef<string[]>([]);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);

  // The node views read titles through these hooks, so a rename shows at once (spec § 9, C3).
  const titlesRef = useRef(titles);
  titlesRef.current = titles;
  const openRef = useRef(open);
  openRef.current = open;
  const listeners = useRef(new Set<() => void>());
  const hooks = useMemo<EditorHooks>(
    () => ({
      title: (id) => {
        const state = titlesRef.current.get(id);
        if (state === undefined || state === 'missing') return state;
        return { title: state.title, deleted: state.deleted, status: state.target.status ?? null };
      },
      statusMark,
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
      open: (type, id) => openRef.current(type, id),
      rawLabel: t('editor.rawBlock'),
      missingLabel: t('editor.linkMissing'),
      attachment: attachmentHooks,
    }),
    [t, statusMark, attachmentHooks],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: the node views read the new titles through `titlesRef`; this tells them to
  useEffect(() => {
    for (const listener of listeners.current) listener();
  }, [titles]);

  // --- pickers ----------------------------------------------------------------------------------
  const [trigger, setTrigger] = useState<TriggerAt | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const shown = trigger && trigger.from !== dismissed ? trigger : null;
  const items = useLinkSearch(shown?.kind ?? null, shown?.query ?? '');
  const visible = shown && (items.length > 0 || shown.query.length <= 1) ? shown : null;
  const pickerState = useRef({ visible, items, active });
  pickerState.current = { visible, items, active };

  const onTrigger = useCallback((next: TriggerAt | null) => {
    setTrigger((previous) => {
      if (!next || previous?.from !== next.from) setActive(0);
      return next;
    });
    if (!next) setDismissed(null);
  }, []);

  const choose = useCallback(
    (item: LinkTarget) => {
      const current = pickerState.current.visible;
      if (!current) return;
      viewRef.current?.insertLink({ from: current.from, to: current.to }, { kind: current.kind, type: item.type, id: item.id, label: name(item) });
      setTrigger(null);
    },
    [name],
  );

  const onPickerKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const { visible: open, items: list, active: index } = pickerState.current;
      if (!open) return false;
      const take = () => {
        event.preventDefault();
        return true;
      };
      switch (event.key) {
        case 'ArrowDown':
          setActive((a) => (list.length === 0 ? 0 : (a + 1) % list.length));
          return take();
        case 'ArrowUp':
          setActive((a) => (list.length === 0 ? 0 : (a - 1 + list.length) % list.length));
          return take();
        case 'Enter':
        case 'Tab': {
          const item = list[index];
          if (!item) return false;
          choose(item);
          return take();
        }
        case 'Escape':
          setDismissed(open.from);
          return take();
        default:
          return false;
      }
    },
    [choose],
  );

  // --- the toggle ---------------------------------------------------------------------------------
  const toggle = useCallback(() => {
    const at = viewRef.current?.cursorBlock() ?? 0;
    const lines = blockStartLines(value);
    if (mode === 'formatted') {
      setStartAt(lines[Math.min(at, lines.length - 1)] ?? 0);
      setMode('raw');
    } else {
      let block = 0;
      lines.forEach((line, i) => {
        if (line <= at) block = i;
      });
      setStartAt(block);
      setMode('formatted');
    }
    setTrigger(null);
  }, [mode, setMode, value]);

  const onKeyDownCapture = (e: ReactKeyboardEvent) => {
    const stroke = strokeFromEvent(e.nativeEvent);
    if (!stroke) return;
    if ((bindings['editor.toggleMarkdown'] ?? []).includes(stroke)) {
      e.preventDefault();
      e.stopPropagation();
      toggle();
      return;
    }
    // ProseMirror takes every Enter and Esc for itself, so the page's "save", "save and close" and
    // "close" (spec § 6.1) would not see them; they go to the shortcut table's handlers instead.
    if (PAGE_ACTIONS.some((id) => (bindings[id] ?? []).includes(stroke))) {
      if (stroke === 'Escape' && pickerState.current.visible) return;
      e.preventDefault();
      e.stopPropagation();
      const { key, code, ctrlKey, altKey, shiftKey, metaKey } = e.nativeEvent;
      window.dispatchEvent(new KeyboardEvent('keydown', { key, code, ctrlKey, altKey, shiftKey, metaKey }));
    }
  };

  const lineToTask = async () => {
    if (!onLineToTask || busy) return;
    const line = viewRef.current?.currentLine();
    if (!line) {
      setNotice({ kind: 'error', text: t('editor.lineToTask.empty') });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const task = await onLineToTask(line.title);
      if (task) {
        viewRef.current?.appendLink(line.end, task);
        setNotice({ kind: 'ok', text: t('editor.lineToTask.done', { title: task.title }) });
      }
    } catch {
      setNotice({ kind: 'error', text: t('editor.lineToTask.failed') });
    } finally {
      setBusy(false);
    }
  };

  // --- attachments (T-016): uploaded one after another, then their stored form is inserted where they went
  const onFiles = useCallback(
    (files: File[], at: number | null, source: FileSource = 'pick') => {
      const run = attachRef.current;
      if (!run || files.length === 0) return;
      setNotice({ kind: 'ok', text: t('attachment.uploading', { count: files.length }) });
      // T-037 O5: a pasted screenshot gets a name of its own; a dropped or picked file keeps its name.
      const names = source === 'paste' ? pastedFileNames(files, valueRef.current, new Date(), pastedNames.current) : undefined;
      if (names) pastedNames.current.push(...names);
      run(files, names)
        .then((markdown) => {
          viewRef.current?.insertMarkdown(at, markdown);
          setNotice({ kind: 'ok', text: t('attachment.uploaded', { count: files.length }) });
        })
        .catch((err: unknown) => setNotice({ kind: 'error', text: t(failureKey(err, msg('attachment.error.upload'))) }));
    },
    [t],
  );

  const shortcut = (bindings['editor.toggleMarkdown'] ?? [])[0] ?? '';
  const viewProps = { value, onChange, readOnly, label, testId, hooks, onTrigger, onPickerKey, onFiles: attach ? onFiles : undefined };
  return (
    <div className="flex flex-col gap-1.5" data-testid="markdown-editor" data-mode={mode} onKeyDownCapture={onKeyDownCapture}>
      <div role="toolbar" aria-label={t('editor.toolbar')} className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          data-testid="editor-toggle"
          aria-pressed={mode === 'raw'}
          title={shortcut}
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggle}
        >
          {mode === 'raw' ? t('editor.toggle.toFormatted') : t('editor.toggle.toRaw')}
        </Button>
        {onLineToTask && !readOnly ? (
          <Button size="sm" data-testid="editor-line-to-task" disabled={busy} onMouseDown={(e) => e.preventDefault()} onClick={() => void lineToTask()}>
            {t('editor.lineToTask.button')}
          </Button>
        ) : null}
        {attach ? (
          <>
            <Button size="sm" data-testid="editor-attach" onMouseDown={(e) => e.preventDefault()} onClick={() => fileInput.current?.click()}>
              {t('attachment.attachFile')}
            </Button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              data-testid="editor-attach-input"
              aria-label={t('attachment.attachFile')}
              onChange={(e) => {
                const files = Array.from(e.currentTarget.files ?? []);
                e.currentTarget.value = '';
                onFiles(files, null);
              }}
            />
          </>
        ) : null}
        <span className="text-[11.5px] text-muted">{mode === 'raw' ? t('editor.mode.raw') : t('editor.mode.formatted')}</span>
      </div>
      {mode === 'formatted' ? (
        <FormattedView ref={viewRef} key="formatted" {...viewProps} startBlock={startAt} />
      ) : (
        <RawView ref={viewRef} key={`raw-${readOnly}`} {...viewProps} startLine={startAt} />
      )}
      {visible ? (
        <Picker kind={visible.kind} items={items} active={Math.min(active, Math.max(items.length - 1, 0))} left={visible.left} top={visible.bottom + 4} onChoose={choose} onHover={setActive} />
      ) : null}
      {notice ? (
        <p role={notice.kind === 'error' ? 'alert' : 'status'} data-testid="editor-notice" className={notice.kind === 'error' ? 'text-[13px] text-danger' : 'text-[13px] text-muted'}>
          {notice.text}
        </p>
      ) : null}
    </div>
  );
}
