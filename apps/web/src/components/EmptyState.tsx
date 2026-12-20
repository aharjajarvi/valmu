// The one empty state of the app (T-043, spec § 6 "Empty states"): a screen, tab or list with
// nothing in it shows a heading, one sentence on what belongs there or where its items come from,
// and its create action where it has one. Every empty state carries `data-empty-state`, so a test
// can find all of them on a page.
import type { ReactNode } from 'react';
import { cn } from '../lib/utils.ts';

export interface EmptyStateProps {
  /** The test ID of the place (for example `trash-empty`). */
  testId: string;
  heading: string;
  text: string;
  /** The create action of the place: a button or a link. */
  action?: ReactNode;
  /** The level of the heading: 2 on a screen, 3 inside a tab or a section. */
  level?: 2 | 3;
  className?: string;
}

export function EmptyState({ testId, heading, text, action, level = 2, className }: EmptyStateProps) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <div data-testid={testId} data-empty-state="" className={cn('flex flex-col items-start gap-1.5 rounded-md border border-dashed border-line bg-surface px-4 py-3', className)}>
      <Heading data-testid="empty-state-heading" className="text-sm font-semibold">
        {heading}
      </Heading>
      <p data-testid="empty-state-text" className="text-[13px] text-muted">
        {text}
      </p>
      {action ? <div className="pt-0.5">{action}</div> : null}
    </div>
  );
}
