// UI names of the optional features (spec § 3.1) and shared classes of the workspace screens.
import { type MessageKey, msg } from '@valmu/i18n';
import type { FeatureKey } from '@valmu/schema';

export const FEATURE_LABELS: Readonly<Record<FeatureKey, MessageKey>> = {
  meetings: msg('workspace.feature.meetings'),
  'issue-lists': msg('workspace.feature.issue-lists'),
  sites: msg('workspace.feature.sites'),
  assets: msg('workspace.feature.assets'),
  schedule: msg('workspace.feature.schedule'),
  budgets: msg('workspace.feature.budgets'),
  'investment-plan': msg('workspace.feature.investment-plan'),
  ideas: msg('workspace.feature.ideas'),
  'time-journal': msg('workspace.feature.time-journal'),
  'recurring-tasks': msg('workspace.feature.recurring-tasks'),
  'task-dependencies': msg('workspace.feature.task-dependencies'),
  'custom-fields': msg('workspace.feature.custom-fields'),
  'sheet-blocks': msg('workspace.feature.sheet-blocks'),
  'weekly-review': msg('workspace.feature.weekly-review'),
  reminders: msg('workspace.feature.reminders'),
  'calendar-feed': msg('workspace.feature.calendar-feed'),
  mcp: msg('workspace.feature.mcp'),
};

export const INPUT_CLASS =
  'min-h-[30px] rounded-md border border-line bg-surface px-2 text-[13px] text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:text-muted';
export const LABEL_CLASS = 'text-xs font-semibold text-muted';
