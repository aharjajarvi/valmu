// The picker of capture tokens (task T-012; spec § 6 "Typing `#` or `%` lists matching projects or
// tags and `Tab` takes the first"): the word at the caret that starts with `#`, `@`, `>`, `+` or `%`
// lists exactly the candidates the resolution offers, `↑ ↓` move, `Tab` takes the highlighted one and
// `Esc` closes the list. T-037 O3 (finding F16 of T-032): the capture line and the command palette
// share it, so `+` lists the sites in the palette too.
import type { CaptureChoices, CaptureData } from '@valmu/schema';
import { type KeyboardEvent, type RefObject, useMemo, useState } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { cn } from '../lib/utils.ts';
import { KIND_KEYS } from './labels.ts';
import { type PickerToken, pickerTokenAt, suggestionsFor, takeSuggestion, targetName } from './model.ts';

export interface CapturePicker {
  /** The token at the caret and its suggestions; null while the list is closed. */
  picker: { token: PickerToken; list: ReturnType<typeof suggestionsFor> } | null;
  /** The index of the highlighted suggestion; -1 while the list is closed. */
  active: number;
  /** Opens the list again for the next text (after a change of the text). */
  reset(): void;
  /**
   * The picker's keys: `↑ ↓` move, `Tab` takes, `Esc` closes the list. True when the key was used
   * (its default is then prevented).
   */
  onKeyDown(e: KeyboardEvent<HTMLInputElement>): boolean;
  /** Takes suggestion `index`: writes it into the text, records the choice and moves the caret after it. */
  take(index: number): void;
}

export function useCapturePicker({
  text,
  caret,
  data,
  choices,
  inputRef,
  onTaken,
}: {
  text: string;
  caret: number;
  data: CaptureData | undefined;
  choices: CaptureChoices;
  inputRef: RefObject<HTMLInputElement | null>;
  onTaken(taken: { text: string; caret: number; choices: CaptureChoices }): void;
}): CapturePicker {
  const [highlight, setHighlight] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  // Positions are in `text`; a workspace capture prefix is in `text` before the token, so the
  // positions are used as they are, and the data is the target workspace's.
  const picker = useMemo(() => {
    const token = pickerTokenAt(text, caret);
    if (!token || !data || dismissed === token.start) return null;
    const list = suggestionsFor(token, data);
    return list.length > 0 ? { token, list } : null;
  }, [text, caret, data, dismissed]);
  const active = picker ? Math.min(highlight, picker.list.length - 1) : -1;

  const take = (index: number) => {
    if (!picker || !data) return;
    const target = picker.list[index];
    if (!target) return;
    const taken = takeSuggestion(text, picker.token, target, data, choices);
    if (!taken) return;
    onTaken(taken);
    setHighlight(0);
    requestAnimationFrame(() => {
      // Keys typed after Tab and before this frame stay where they were typed (T-032 F2).
      if (inputRef.current?.value === taken.text) inputRef.current.setSelectionRange(taken.caret, taken.caret);
    });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): boolean => {
    if (!picker) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const n = picker.list.length;
      setHighlight((active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Tab' && !e.shiftKey) {
      take(active);
    } else if (e.key === 'Escape') {
      setDismissed(picker.token.start);
    } else {
      return false;
    }
    e.preventDefault();
    return true;
  };

  const reset = () => {
    setHighlight(0);
    setDismissed(null);
  };

  return { picker, active, reset, onKeyDown, take };
}

/** The list of a picker, under its input; `optionId(i)` is the ID of option `i` (for `aria-activedescendant`). */
export function SuggestionList({ id, state, data, optionId }: { id: string; state: CapturePicker; data: CaptureData; optionId(i: number): string }) {
  const { t } = useI18n();
  if (!state.picker) return null;
  return (
    <div
      id={id}
      role="listbox"
      data-testid="capture-suggestions"
      aria-label={t('capture.suggestions.label')}
      className="m-0 flex w-[min(420px,100%)] list-none flex-col rounded-md border border-line bg-surface p-1"
    >
      {state.picker.list.map((target, i) => (
        <div
          key={`${target.kind}-${target.id}`}
          id={optionId(i)}
          role="option"
          tabIndex={-1}
          aria-selected={i === state.active}
          data-testid="capture-suggestion"
          onMouseDown={(e) => {
            e.preventDefault();
            state.take(i);
          }}
          className={cn('flex min-h-7 cursor-pointer items-center gap-2 rounded px-2 text-[13px]', i === state.active ? 'bg-accent text-on-accent' : 'text-fg hover:bg-surface-2')}
        >
          <span className="min-w-0 flex-1 truncate">{targetName(data, target)}</span>
          <span className={cn('text-xs', i === state.active ? 'text-on-accent' : 'text-muted')}>{t(KIND_KEYS[target.kind])}</span>
        </div>
      ))}
    </div>
  );
}
