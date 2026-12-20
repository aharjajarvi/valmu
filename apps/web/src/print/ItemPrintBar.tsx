// The "Tulosta / PDF" button of a project or area page (task T-031): on the Overview tab it prints
// the status page, on the Log tab the log. The Tasks tab has its own button in the task list, which
// prints the list as it is shown (TaskList.tsx); the other tabs print nothing.
import type { ContainerItem } from '@valmu/schema';
import { LogPrint, ProjectStatusPrint } from './layouts.tsx';
import { PrintButton } from './PrintView.tsx';

export function ItemPrintBar({ item, tab }: { item: ContainerItem; tab: string }) {
  if (tab !== 'overview' && tab !== 'log') return null;
  return (
    <div className="mb-2 flex justify-end">
      <PrintButton>{tab === 'overview' ? <ProjectStatusPrint item={item} /> : <LogPrint item={item} />}</PrintButton>
    </div>
  );
}
