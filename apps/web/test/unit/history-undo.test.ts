// The tab's undo stack and the summary of a stored version (task T-027 C1, C5 client side).
import { type MessageKey, type MessageParams, translate } from '@valmu/i18n';
import { formatWrites, WRITES_HEADER, type WriteRef } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { summaryText } from '../../src/history/labels.ts';
import { type UndoAction, UndoStack } from '../../src/history/undo.ts';

const W = '01KF0E44M0KV7ZPC9NYXPXTX31';
const headers = (writes: WriteRef[]) => new Headers({ [WRITES_HEADER]: formatWrites(writes) });
const ref = (versionNo: number, id = 'T1'): WriteRef => ({ entity: 'task', id, versionNo });

describe('UndoStack (spec § 6.1 Ctrl+Z / Ctrl+Shift+Z)', () => {
  it('undoes the newest action, and redoes it with the versions of the undo', async () => {
    const stack = new UndoStack();
    stack.record(`/api/w/${W}/tasks/T1`, headers([ref(2)]));
    stack.record(`/api/w/${W}/tasks/T1`, headers([ref(3)]));
    const sent: UndoAction[] = [];
    const send = async (a: UndoAction) => {
      sent.push(a);
      return [ref(sent.length + 3)];
    };
    expect(await stack.undo(send)).toBe(true);
    expect(sent[0]).toEqual({ workspaceId: W, writes: [ref(3)] });
    expect(stack.canRedo()).toBe(true);
    expect(await stack.redo(send)).toBe(true);
    // The redo is the undo of the undo: it sends the versions the undo wrote.
    expect(sent[1]).toEqual({ workspaceId: W, writes: [ref(4)] });
    expect(await stack.undo(send)).toBe(true);
    expect(sent[2]).toEqual({ workspaceId: W, writes: [ref(5)] });
  });

  it('records one action for autosaves that merge into one version, ignores reads without the header and the undo route, and a new action empties the redo stack', async () => {
    const stack = new UndoStack();
    stack.record(`/api/w/${W}/tasks/T1`, headers([ref(2)]));
    stack.record(`/api/w/${W}/tasks/T1`, headers([ref(2)]));
    stack.record(`/api/w/${W}/tasks/T1`, new Headers());
    stack.record(`/api/w/${W}/history/undo`, headers([ref(9)]));
    stack.record('/api/me/settings', headers([ref(9)]));
    const sent: UndoAction[] = [];
    const send = async (a: UndoAction) => {
      sent.push(a);
      return [ref(3)];
    };
    expect(await stack.undo(send)).toBe(true);
    expect(await stack.undo(send)).toBe(false);
    expect(sent).toHaveLength(1);
    expect(stack.canRedo()).toBe(true);
    stack.record(`/api/w/${W}/tasks/T2`, headers([ref(1, 'T2')]));
    expect(stack.canRedo()).toBe(false);
  });

  it('a refused undo is dropped and its error reaches the caller', async () => {
    const stack = new UndoStack();
    stack.record(`/api/w/${W}/tasks/T1`, headers([ref(2)]));
    await expect(stack.undo(() => Promise.reject(new Error('history-changed')))).rejects.toThrow('history-changed');
    expect(stack.canUndo()).toBe(false);
  });
});

describe('the summary of a stored version is rendered in the viewer language (C1, spec § 6.2)', () => {
  const t = (language: 'fi' | 'en') => (key: MessageKey, params?: MessageParams) => translate(language, key, params);

  it('one summary code, two languages', () => {
    expect(summaryText(t('fi'), 'update:body_md,due_date')).toBe('Muutettu: teksti, määräpäivä');
    expect(summaryText(t('en'), 'update:body_md,due_date')).toBe('Changed: text, due date');
    expect(summaryText(t('fi'), 'revert:2')).toBe('Versio 2 palautettu');
    expect(summaryText(t('en'), 'revert:2')).toBe('Version 2 restored');
    expect(summaryText(t('en'), 'create')).toBe('Created');
    expect(summaryText(t('en'), 'delete:with:container:01KF0E44M0KV7ZPC9NYXPXTX31')).toBe('Moved to the trash with another item');
    expect(summaryText(t('en'), 'update:rank')).toBe('Order changed');
  });
});
