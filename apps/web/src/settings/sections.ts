// The sections of Settings (task T-047, `D-076`, spec § 6 "Settings"): one row per section, in the
// order of the section list, each in one of three groups by what its settings apply to, each with its
// own address. A section of an optional feature is listed only while that feature is on in the active
// workspace. Plain TypeScript (no JSX): the end-to-end tests import this file.
import { type MessageKey, msg } from '@valmu/i18n';
import type { FeatureKey } from '@valmu/schema';

/** `workspace`: the active workspace; `personal`: the user, on every workspace; `installation`: this install. */
export type SettingsGroup = 'workspace' | 'personal' | 'installation';

export const SETTINGS_GROUPS: readonly SettingsGroup[] = ['workspace', 'personal', 'installation'];

export interface SettingsSectionDef {
  /** The last part of the address (`/settings/<id>`) and the test ID suffix of the list entry. */
  id: string;
  label: MessageKey;
  group: SettingsGroup;
  /** The optional feature the section belongs to: listed only while it is on. */
  feature?: FeatureKey;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionDef[] = [
  { id: 'general', label: msg('settings.section.general'), group: 'workspace' },
  { id: 'features', label: msg('settings.section.features'), group: 'workspace' },
  { id: 'sites', label: msg('settings.section.sites'), group: 'workspace', feature: 'sites' },
  { id: 'tags', label: msg('settings.section.tags'), group: 'workspace' },
  { id: 'custom-fields', label: msg('settings.section.customFields'), group: 'workspace', feature: 'custom-fields' },
  { id: 'attention', label: msg('settings.section.attention'), group: 'workspace' },
  { id: 'appearance', label: msg('settings.section.appearance'), group: 'personal' },
  { id: 'shortcuts', label: msg('settings.section.shortcuts'), group: 'personal' },
  { id: 'workspaces', label: msg('settings.section.workspaces'), group: 'installation' },
  { id: 'folders', label: msg('settings.section.folders'), group: 'installation' },
  { id: 'backups', label: msg('settings.section.backups'), group: 'installation' },
  { id: 'status', label: msg('settings.section.status'), group: 'installation' },
];

/** The section `/settings` opens. */
export const DEFAULT_SETTINGS_SECTION = 'general';

export function settingsPath(sectionId: string): string {
  return `/settings/${sectionId}`;
}

/** The address of the General and Features of another workspace (opened from Workspaces). */
export function workspaceSettingsPath(workspaceId: string): string {
  return `/settings/workspaces/${workspaceId}`;
}

export function settingsSection(id: string): SettingsSectionDef | undefined {
  return SETTINGS_SECTIONS.find((s) => s.id === id);
}

/** Whether a section is listed while `enabled` are the features of the active workspace. */
export function sectionListed(section: SettingsSectionDef, enabled: readonly FeatureKey[]): boolean {
  return section.feature === undefined || enabled.includes(section.feature);
}

/** The listed sections, in order. */
export function listedSections(enabled: readonly FeatureKey[]): SettingsSectionDef[] {
  return SETTINGS_SECTIONS.filter((s) => sectionListed(s, enabled));
}
