// The capture line (task T-012; spec UC1, § 6 "Capture line", § 2 "Capture in ≤ 5 seconds"): one
// input above the content of every screen. Typing shows the parsed result as chips before `Enter`;
// typing `#`, `@` or `>` lists matching projects, areas, people and organizations, and `Tab` takes
// the highlighted one (the first by default). `Enter` saves; a line that the chips mark as
// unresolved saves nothing. Pasting several lines opens the "one task per line" dialog (spec § 3).
// The shortcut `global.capture` (`a`) focuses the line; `Ctrl+K` opens the command palette, which
// shares the same capture.
import type { CaptureChoices, Task } from '@valmu/schema';
import { type ClipboardEvent, type FormEvent, type KeyboardEvent, useCallback, useId, useRef, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { useShortcut } from '../shortcuts/engine.tsx';
import { errorMessage } from '../tasks/TaskEditor.tsx';
import { CaptureChips, useProblemText } from './Chips.tsx';
import { useCreateSiteFromCapture, useCreateTagFromCapture, useNow } from './data.ts';
import { chooseFor, pastedLines, targetName } from './model.ts';
import { Palette } from './Palette.tsx';
import { PasteDialog } from './PasteDialog.tsx';
import { SuggestionList, useCapturePicker } from './Suggestions.tsx';
import { useCaptureModel, useSendCapture } from './use-capture.ts';

/** What the line says after a save: the title and where it went, or how many tasks a paste made. */
export type Announce = (message: string) => void;

export function CaptureLine() {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [choices, setChoices] = useState<CaptureChoices>({});
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [pasted, setPasted] = useState<string[] | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const busy = useRef(false);
  const now = useNow();
  const model = useCaptureModel(text, choices, now);
  const send = useSendCapture();
  const problemText = useProblemText();
  const createSite = useCreateSiteFromCapture(model.workspace.id);
  const createTag = useCreateTagFromCapture(model.workspace.id);
  // T-019: the click on "create tag xyz"; the line stays as typed and its chip then names the new tag.
  const onCreateTag = (name: string) =>
    void createTag(name).then((failed) => {
      if (failed) setError(t(failed));
      else announce(t('tag.capture.created', { name }));
      inputRef.current?.focus();
    });
  // T-012 O7: the click on "create site xyz"; the line stays as typed and its chip then names the new site.
  const onCreateSite = (name: string) =>
    void createSite(name).then((failed) => {
      if (failed) setError(t(failed));
      else announce(t('capture.site.created', { name }));
      inputRef.current?.focus();
    });

  useShortcut('global.capture', () => inputRef.current?.focus());
  useShortcut('global.palette', () => setPaletteOpen(true));

  const announce = useCallback<Announce>((message) => {
    setStatus(message);
    setError(null);
  }, []);

  // The picker: the token at the caret, its suggestions (shared with the palette, T-037 O3).
  const suggest = useCapturePicker({
    text,
    caret,
    data: model.data,
    choices,
    inputRef,
    onTaken: (taken) => {
      setText(taken.text);
      setChoices(taken.choices);
      setCaret(taken.caret);
    },
  });
  const picker = suggest.picker;
  const active = suggest.active;

  const change = (value: string, at: number) => {
    setText(value);
    setCaret(at);
    suggest.reset();
    setError(null);
    setTried(false);
    if (value.trim() === '') setChoices({});
  };

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    const resolved = model.resolved;
    if (!resolved || busy.current) return;
    if (resolved.problems.length > 0) {
      setTried(true);
      return;
    }
    busy.current = true;
    setError(null);
    try {
      const [task] = await send(model, [{ rest: model.rest, choices, fields: resolved.fields }]);
      change('', 0);
      if (task) announce(t('capture.created', { title: task.title, place: placeName(task) }));
    } catch (err) {
      setError(t(errorMessage(err)));
    } finally {
      busy.current = false;
    }
  };

  const placeName = (task: Task): string =>
    model.data && task.containerId !== model.data.inboxId ? targetName(model.data, { kind: 'project', id: task.containerId }) : t('nav.inbox');

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (suggest.onKeyDown(e)) return;
    if (e.key === 'Escape' && text !== '') {
      e.preventDefault();
      change('', 0);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLInputElement>) => {
    const lines = pastedLines(e.clipboardData.getData('text'));
    if (lines.length < 2) return;
    e.preventDefault();
    setPasted(lines);
  };

  const problem = tried && model.resolved ? problemText(model.resolved) : null;
  const optionId = (i: number) => `${listId}-${i}`;

  return (
    <section aria-label={t('shell.captureLine')} data-testid="capture-line" className="flex min-h-9 flex-col gap-1.5">
      <form onSubmit={(e) => void submit(e)} className="flex min-w-0">
        <input
          ref={inputRef}
          data-testid="capture-input"
          role="combobox"
          aria-label={t('capture.input.label')}
          aria-expanded={picker !== null}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={picker ? optionId(active) : undefined}
          // T-037 O6 (finding F13 of T-032): every token; `+site` only while the feature `sites` is on.
          placeholder={model.workspace.features.includes('sites') ? t('capture.input.placeholderSites') : t('capture.input.placeholder')}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => change(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          className="min-h-9 w-full min-w-0 rounded-md border border-line bg-surface px-3 text-sm text-fg placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        />
      </form>
      {model.data ? <SuggestionList id={listId} state={suggest} data={model.data} optionId={optionId} /> : null}
      {model.resolved && model.data ? (
        <CaptureChips
          resolved={model.resolved}
          data={model.data}
          workspaceName={model.workspace.active ? null : model.workspace.name}
          onChoose={(chip, target) => setChoices(chooseFor(choices, chip, target))}
          onCreateSite={onCreateSite}
          onCreateTag={onCreateTag}
        />
      ) : null}
      {problem ? (
        <p role="alert" data-testid="capture-problem" className="text-xs text-danger">
          {problem}
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-testid="capture-error" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      <p role="status" data-testid="capture-status" className={cn('text-xs text-muted', status ? '' : 'sr-only')}>
        {status ?? ''}
      </p>
      {pasted ? <PasteDialog lines={pasted} onClose={() => setPasted(null)} onCreated={(n) => announce(t('capture.paste.created', { count: n }))} /> : null}
      <Palette open={paletteOpen} onClose={() => setPaletteOpen(false)} onCaptured={announce} />
    </section>
  );
}
