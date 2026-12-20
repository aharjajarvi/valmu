// The optional features of spec § 3.1 "Features per workspace": the one list. A workspace stores
// the keys of its enabled optional features in `workspace_settings.enabled_features_json`. The
// core features of the left column of that table are always on and have no key here.
//
// A feature task registers its routes under its key (apps/server/src/features.ts); a disabled
// feature's routes answer "feature disabled". A new key is a new entry at the end of this list.
// Removing or renaming a key needs a workspace migration that rewrites `enabled_features_json`.
import { z } from 'zod';

export const OPTIONAL_FEATURES = [
  { key: 'meetings', specName: 'Meetings and agenda backlog', defaultOn: true },
  { key: 'issue-lists', specName: 'Issue lists', defaultOn: true },
  { key: 'sites', specName: 'Sites and site visits', defaultOn: true },
  { key: 'assets', specName: 'Assets', defaultOn: true },
  { key: 'schedule', specName: 'Schedule / Gantt', defaultOn: true },
  { key: 'budgets', specName: 'Budgets, costs and orders', defaultOn: true },
  { key: 'investment-plan', specName: 'Investment plan', defaultOn: true },
  { key: 'ideas', specName: 'Ideas backlog', defaultOn: true },
  { key: 'time-journal', specName: 'Time journal and billing', defaultOn: true },
  { key: 'recurring-tasks', specName: 'Recurring tasks', defaultOn: true },
  { key: 'task-dependencies', specName: 'Task dependencies', defaultOn: true },
  { key: 'custom-fields', specName: 'Custom fields and links', defaultOn: true },
  { key: 'sheet-blocks', specName: 'Sheet blocks', defaultOn: true },
  { key: 'weekly-review', specName: 'Weekly review and limits', defaultOn: true },
  { key: 'reminders', specName: 'Reminders and daily summary', defaultOn: true },
  { key: 'calendar-feed', specName: 'Calendar feed (ICS)', defaultOn: true },
  // Spec § 3.1: "MCP / AI access (off by default)".
  { key: 'mcp', specName: 'MCP / AI access', defaultOn: false },
] as const;

export type FeatureKey = (typeof OPTIONAL_FEATURES)[number]['key'];

export const FEATURE_KEYS: readonly FeatureKey[] = OPTIONAL_FEATURES.map((f) => f.key);

export function isFeatureKey(value: unknown): value is FeatureKey {
  return typeof value === 'string' && (FEATURE_KEYS as readonly string[]).includes(value);
}

export const FeatureKeySchema = z.enum(FEATURE_KEYS as [FeatureKey, ...FeatureKey[]]);

/** The presets of spec § 3.1. A preset only pre-ticks the boxes; `copy` copies another workspace's set. */
export const PRESETS = ['minimal', 'everything'] as const;
export type Preset = (typeof PRESETS)[number];

/** The enabled optional features of a preset, in list order. */
export function presetFeatures(preset: Preset): FeatureKey[] {
  return preset === 'minimal' ? [] : OPTIONAL_FEATURES.filter((f) => f.defaultOn).map((f) => f.key);
}

/** A set of feature keys in list order, without duplicates. */
export function normaliseFeatures(keys: readonly FeatureKey[]): FeatureKey[] {
  const set = new Set(keys);
  return FEATURE_KEYS.filter((k) => set.has(k));
}
