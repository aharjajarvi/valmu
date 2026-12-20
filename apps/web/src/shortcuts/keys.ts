// Key notation and the rules for bindings (spec § 6.1). Pure functions; no React.
//
// A stroke is modifiers in the order Ctrl, Alt, Shift, Meta, then the key, joined with `+`:
// `Ctrl+K`, `Alt+Shift+1`, `Shift+ArrowUp`, `?`, `g`. A printable character without Ctrl, Alt or
// Meta is written as typed and Shift is implied (`?`, not `Shift+/`). With Ctrl, Alt or Meta the
// letter or digit comes from the physical key and letters are upper case (`Ctrl+Shift+Z`).
// A sequence is strokes joined with a space: `g o` is `g`, then `o`.

export interface KeyLike {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'AltGraph', 'Shift', 'Meta', 'CapsLock', 'Dead', 'Unidentified', 'Process']);

/** The stroke of a keyboard event, or `null` for a modifier key pressed alone. */
export function strokeFromEvent(e: KeyLike): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  const command = e.ctrlKey || e.altKey || e.metaKey;
  let key: string;
  if (command && /^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (command && /^Digit[0-9]$/.test(e.code)) key = e.code.slice(5);
  else if (e.key === ' ') key = 'Space';
  else key = command && e.key.length === 1 ? e.key.toUpperCase() : e.key;
  const printable = key.length === 1;
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey && (command || !printable)) mods.push('Shift');
  if (e.metaKey) mods.push('Meta');
  return [...mods, key].join('+');
}

export function strokes(sequence: string): string[] {
  return sequence.split(' ').filter(Boolean);
}

function splitStroke(stroke: string): { mods: string[]; key: string } {
  // `+` itself can be a key: `Ctrl++`.
  const parts = stroke.endsWith('++') ? [...stroke.slice(0, -2).split('+'), '+'] : stroke.split('+');
  const key = parts.pop() ?? '';
  return { mods: parts.filter(Boolean), key };
}

/**
 * Keys the browser reserves and a page cannot override (spec § 6.1): `Ctrl+N`, `Ctrl+T`, `Ctrl+W`,
 * `Ctrl+Tab`, `Ctrl+1…9`, their Shift variants, `F11`, `Alt+F4`.
 */
export const RESERVED_STROKES: ReadonlySet<string> = new Set([
  ...['N', 'T', 'W', 'Tab', '1', '2', '3', '4', '5', '6', '7', '8', '9'].flatMap((k) => [`Ctrl+${k}`, `Ctrl+Shift+${k}`]),
  'F11',
  'Alt+F4',
]);

export function isReserved(sequence: string): boolean {
  return strokes(sequence).some((s) => RESERVED_STROKES.has(s));
}

/**
 * A single-key shortcut: no stroke has Ctrl, Alt or Meta, and none is Escape or a function key.
 * These do not fire while focus is in a text field and can be switched off as a group (spec § 6.1).
 */
export function isSingleKey(sequence: string): boolean {
  return strokes(sequence).every((s) => {
    const { mods, key } = splitStroke(s);
    if (mods.some((m) => m === 'Ctrl' || m === 'Alt' || m === 'Meta')) return false;
    return key !== 'Escape' && !/^F\d{1,2}$/.test(key);
  });
}

/** True when `a` equals `b` or one is a prefix of the other, stroke by stroke. */
export function overlaps(a: string, b: string): boolean {
  const sa = strokes(a);
  const sb = strokes(b);
  const n = Math.min(sa.length, sb.length);
  for (let i = 0; i < n; i++) if (sa[i] !== sb[i]) return false;
  return true;
}

/** A focused element where typed characters are text: single-key shortcuts are off there. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file', 'image'].includes(target.type);
  }
  return false;
}

const KEY_SYMBOLS: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Escape: 'Esc',
};

/** Display form of one stroke: the parts for `<kbd>` elements, `Shift+ArrowUp` → `Shift`, `↑`. */
export function strokeParts(stroke: string): string[] {
  const { mods, key } = splitStroke(stroke);
  return [...mods, KEY_SYMBOLS[key] ?? key];
}
