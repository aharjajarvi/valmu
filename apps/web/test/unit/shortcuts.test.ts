// § 12.5 Shortcuts (unit part), T-009 C4.
import { translate } from '@valmu/i18n';
import { describe, expect, it } from 'vitest';
import { isReserved, isSingleKey, type KeyLike, RESERVED_STROKES, strokeFromEvent, strokeParts } from '../../src/shortcuts/keys.ts';
import { indexAfterMoves } from '../../src/shortcuts/list-moves.ts';
import { INACTIVE_SHORTCUTS, SCREENS } from '../../src/shell/screens.ts';
import { checkRebind, effectiveBindings, findConflicts, SHORTCUTS, SHORTCUTS_BY_ID } from '../../src/shortcuts/table.ts';

const key = (k: Partial<KeyLike> & { key: string }): KeyLike => ({
  code: '',
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  metaKey: false,
  ...k,
});

describe('T-043 C5, T-051 C1: the shortcuts of screens that are not built', () => {
  it('are the "go to" key and the other actions of each such screen, and each is a row of the table', () => {
    const notBuilt = SCREENS.filter((s) => !s.built);
    const expected = notBuilt.flatMap((s) => [...(s.shortcut ? [s.shortcut] : []), ...(s.actions ?? [])]);
    expect([...INACTIVE_SHORTCUTS].sort()).toEqual([...expected].sort());
    for (const id of INACTIVE_SHORTCUTS) expect(SHORTCUTS_BY_ID.has(id), id).toBe(true);
    for (const s of SCREENS.filter((x) => x.built)) for (const id of [s.shortcut, ...(s.actions ?? [])]) if (id) expect(INACTIVE_SHORTCUTS.has(id), id).toBe(false);
  });

  it('hide the timer (Alt+Shift+T) while the time journal is not built', () => {
    expect(SCREENS.find((s) => s.id === 'time')?.built).toBe(false);
    expect(SHORTCUTS_BY_ID.get('global.timer')?.defaults).toEqual(['Alt+Shift+T']);
    expect(INACTIVE_SHORTCUTS.has('global.timer')).toBe(true);
    expect(INACTIVE_SHORTCUTS.has('goto.time')).toBe(true);
  });
});

describe('§ 6.1 the default bindings', () => {
  const defaults = effectiveBindings({});

  it('use no browser-reserved key', () => {
    const reserved = SHORTCUTS.flatMap((s) => s.defaults.filter(isReserved).map((k) => `${s.id}: ${k}`));
    expect(reserved).toEqual([]);
  });

  it('are not duplicated, and no sequence is a prefix of another, in scopes active together', () => {
    expect(findConflicts(defaults)).toEqual([]);
  });

  it('cover the table of spec § 6.1', () => {
    const all = new Set(SHORTCUTS.flatMap((s) => s.defaults));
    for (const k of ['Ctrl+K', '/', '?', 'Alt+Shift+1', 'Alt+Shift+9', 'Alt+Shift+T', 'Ctrl+Z', 'Ctrl+Shift+Z', 'Escape']) expect(all).toContain(k);
    for (const k of ['g o', 'g t', 'g c', 'g j', 'g p', 'g m', 'g h', 'g i', 'g s', 'g r']) expect(all).toContain(k);
    for (const k of ['ArrowUp', 'k', 'ArrowDown', 'j', 'Enter', 'F2', 'e', 'x', 'Shift+ArrowUp', 'd', 'w', '1', '2', '3', 't', 'm', 'l', 's', 'Alt+ArrowUp', 'Delete']) expect(all).toContain(k);
    for (const k of ['Ctrl+B', 'Ctrl+I', 'Ctrl+Alt+M', 'Ctrl+Enter', 'Ctrl+S', 'c']) expect(all).toContain(k);
  });

  it('have a label in both languages', () => {
    for (const s of SHORTCUTS) {
      expect(translate('fi', s.label, s.labelParams)).not.toMatch(/\{\w+\}/);
      expect(translate('en', s.label, s.labelParams)).not.toMatch(/\{\w+\}/);
    }
  });

  it('have unique ids', () => {
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
  });
});

describe('the reserved list is the one of spec § 6.1', () => {
  it.each(['Ctrl+N', 'Ctrl+T', 'Ctrl+W', 'Ctrl+Tab', 'Ctrl+1', 'Ctrl+9', 'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+W', 'Ctrl+Shift+Tab', 'Ctrl+Shift+5', 'F11', 'Alt+F4'])(
    '%s is reserved',
    (k) => {
      expect(RESERVED_STROKES.has(k)).toBe(true);
      expect(isReserved(k)).toBe(true);
    },
  );

  it('a duplicated default is found', () => {
    expect(findConflicts({ ...effectiveBindings({}), 'goto.tasks': ['/'] })).toContainEqual({ a: 'global.search', b: 'goto.tasks', sequence: '/' });
  });
});

describe('rebinding', () => {
  const defaults = effectiveBindings({});

  it('accepts a free key', () => {
    expect(checkRebind('goto.tasks', 'q', defaults)).toEqual({ ok: true });
  });

  it('refuses a browser-reserved key', () => {
    expect(checkRebind('goto.tasks', 'Ctrl+T', defaults)).toEqual({ ok: false, reason: 'reserved' });
  });

  it('refuses a key that another action in an overlapping scope uses, and a prefix of a sequence', () => {
    expect(checkRebind('goto.tasks', '?', defaults)).toEqual({ ok: false, reason: 'conflict', with: 'global.help' });
    expect(checkRebind('global.help', 'g', defaults)).toMatchObject({ ok: false, reason: 'conflict' });
  });

  it('allows the same key in scopes that are never active together', () => {
    // `d` is "done" in lists and "discussed" in meetings (spec § 6.1).
    expect(checkRebind('editor.save', 'd', defaults)).toEqual({ ok: true });
  });

  it('applies a rebound key instead of the default', () => {
    expect(effectiveBindings({ 'goto.tasks': ['q'] })['goto.tasks']).toEqual(['q']);
    expect(effectiveBindings({ unknown: ['q'] })['unknown']).toBeUndefined();
  });
});

describe('key notation', () => {
  it.each([
    [key({ key: '?', shiftKey: true, code: 'Minus' }), '?'],
    [key({ key: 'g', code: 'KeyG' }), 'g'],
    [key({ key: 'k', code: 'KeyK', ctrlKey: true }), 'Ctrl+K'],
    [key({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true }), 'Ctrl+Shift+Z'],
    [key({ key: '!', code: 'Digit1', altKey: true, shiftKey: true }), 'Alt+Shift+1'],
    [key({ key: 'ArrowUp', code: 'ArrowUp', shiftKey: true }), 'Shift+ArrowUp'],
    [key({ key: 'µ', code: 'KeyM', ctrlKey: true, altKey: true }), 'Ctrl+Alt+M'],
    [key({ key: ' ', code: 'Space' }), 'Space'],
  ])('%j is %s', (event, expected) => {
    expect(strokeFromEvent(event)).toBe(expected);
  });

  it('ignores a modifier pressed alone', () => {
    expect(strokeFromEvent(key({ key: 'Shift', shiftKey: true }))).toBeNull();
  });

  it('tells single-key shortcuts from the others', () => {
    for (const k of ['/', '?', 'g o', 'j', 'Delete', 'Enter', 'Shift+ArrowUp']) expect(isSingleKey(k)).toBe(true);
    for (const k of ['Ctrl+K', 'Alt+Shift+1', 'Escape', 'F2', 'Alt+ArrowUp']) expect(isSingleKey(k)).toBe(false);
  });

  it('shows arrows and Esc as symbols', () => {
    expect(strokeParts('Shift+ArrowUp')).toEqual(['Shift', '↑']);
    expect(strokeParts('Escape')).toEqual(['Esc']);
    expect(strokeParts('Ctrl++')).toEqual(['Ctrl', '+']);
  });
});

describe('↓ ↑ kept while a list loads (CI runs 43641062306 and 43570984275)', () => {
  it('applies the kept keys in order, as if the rows had been there at each key', () => {
    expect(indexAfterMoves(-1, [1], 3)).toBe(0);
    expect(indexAfterMoves(-1, [-1], 3)).toBe(2);
    expect(indexAfterMoves(-1, [1, 1, -1], 3)).toBe(0);
    expect(indexAfterMoves(-1, [1, 1, 1, 1], 3)).toBe(2);
    expect(indexAfterMoves(1, [-1, -1, -1], 3)).toBe(0);
    expect(indexAfterMoves(-1, [1], 0)).toBe(-1);
  });
});
