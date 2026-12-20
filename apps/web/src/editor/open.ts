// Opening the target of a link chip (task T-015): a project or area page, a note or journal page, a
// person or organization page, or a task in the side-panel editor.
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { useTaskEditor } from '../tasks/TaskEditor.tsx';

const PATHS: Readonly<Record<string, string>> = {
  project: '/projects',
  area: '/areas',
  note: '/notes',
  person: '/people',
  organization: '/organizations',
};

export function useOpenTarget(): (type: string, id: string) => void {
  const navigate = useNavigate();
  const tasks = useTaskEditor();
  return useCallback(
    (type: string, id: string) => {
      if (type === 'task') {
        tasks.openEdit(id);
        return;
      }
      const base = PATHS[type];
      if (base) void navigate({ to: `${base}/${encodeURIComponent(id)}` });
    },
    [navigate, tasks],
  );
}
