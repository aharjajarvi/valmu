// The defaults of a create dialog from the open page (task T-045 C3; spec § 6 "Create dialogs").
// The end-to-end test of C3 (e2e/create.spec.ts) checks the same rules in the app; this one covers
// the pages it does not open.
import { describe, expect, it } from 'vitest';
import { createDefaults } from '../../src/create/defaults.ts';

const tree = {
  inbox: { id: 'inbox' },
  folders: [{ id: 'f1' }, { id: 'f2' }],
  items: [
    { id: 'p1', folderId: 'f2' },
    { id: 'p2', folderId: null },
  ],
};
const projects = { label: 'Projects', to: '/projects' };
const folder = (id: string) => ({ label: id, to: '/projects', search: { folder: id } });

describe('createDefaults', () => {
  it('on a project page, or a note of it: the task and the note in the project, the rest in its folder', () => {
    const page = { parts: [projects, folder('f1'), folder('f2'), { label: 'P1', to: '/projects/p1' }, { label: 'Notes' }], container: 'p1' };
    expect(createDefaults(page, tree)).toEqual({ taskContainerId: 'p1', containerId: 'p1', folderId: 'f2' });
  });

  it('on a project at the top level: the rest at the top level', () => {
    expect(createDefaults({ parts: [projects, { label: 'P2' }], container: 'p2' }, tree)).toEqual({ taskContainerId: 'p2', containerId: 'p2', folderId: null });
  });

  it('on a standalone note in a folder: the task in the Inbox, the rest in that folder', () => {
    const page = { parts: [projects, folder('f1'), { label: 'Muistio' }], container: null };
    expect(createDefaults(page, tree)).toEqual({ taskContainerId: 'inbox', containerId: null, folderId: 'f1' });
  });

  it('on the Projects screen at a folder, and on any other page: the Inbox and the top level', () => {
    const none = { taskContainerId: 'inbox', containerId: null, folderId: null };
    expect(createDefaults({ parts: [projects, folder('f1')] }, tree)).toEqual(none);
    expect(createDefaults({ parts: [{ label: 'Overview' }] }, tree)).toEqual(none);
    expect(createDefaults({ parts: [{ label: 'Inbox', to: '/inbox' }, { label: 'Muistio' }], container: null }, tree)).toEqual(none);
    expect(createDefaults(null, tree)).toEqual(none);
  });

  it('a project or folder that is not in the tree (in the trash, still loading) gives the defaults of any other page', () => {
    const none = { taskContainerId: 'inbox', containerId: null, folderId: null };
    expect(createDefaults({ parts: [projects, { label: 'Gone' }], container: 'gone' }, tree)).toEqual(none);
    expect(createDefaults({ parts: [projects, folder('gone'), { label: 'Muistio' }] }, tree)).toEqual(none);
    expect(createDefaults({ parts: [projects, { label: 'P1' }], container: 'p1' }, undefined)).toEqual({ taskContainerId: '', containerId: null, folderId: null });
  });
});
