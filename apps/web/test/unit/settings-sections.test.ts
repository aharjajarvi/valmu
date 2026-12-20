// The sections of Settings (T-047, `D-076`): the table of docs/tasks/T-047.md "Design", the addresses,
// and which sections are listed while a feature is off.
import { FEATURE_KEYS } from '@valmu/schema';
import { describe, expect, it } from 'vitest';
import { listedSections, SETTINGS_SECTIONS, sectionListed, settingsPath, settingsSection, workspaceSettingsPath } from '../../src/settings/sections.ts';

describe('T-047 the sections of Settings', () => {
  it('has the sections, groups and addresses of the design table, in its order', () => {
    expect(SETTINGS_SECTIONS.map((s) => [settingsPath(s.id), s.group])).toEqual([
      ['/settings/general', 'workspace'],
      ['/settings/features', 'workspace'],
      ['/settings/sites', 'workspace'],
      ['/settings/tags', 'workspace'],
      ['/settings/custom-fields', 'workspace'],
      ['/settings/attention', 'workspace'],
      ['/settings/appearance', 'personal'],
      ['/settings/shortcuts', 'personal'],
      ['/settings/workspaces', 'installation'],
      ['/settings/folders', 'installation'],
      ['/settings/backups', 'installation'],
      ['/settings/status', 'installation'],
    ]);
    expect(workspaceSettingsPath('01ABC')).toBe('/settings/workspaces/01ABC');
    expect(settingsSection('tags')?.label).toBe('settings.section.tags');
    expect(settingsSection('nothing')).toBeUndefined();
  });

  it('lists Sites and Custom fields only while their feature is on; every other section always', () => {
    expect(listedSections(FEATURE_KEYS).map((s) => s.id)).toEqual(SETTINGS_SECTIONS.map((s) => s.id));
    const none = listedSections([]).map((s) => s.id);
    expect(none).not.toContain('sites');
    expect(none).not.toContain('custom-fields');
    expect(none).toHaveLength(SETTINGS_SECTIONS.length - 2);
    expect(listedSections(['sites']).map((s) => s.id)).toContain('sites');
    expect(listedSections(['sites']).map((s) => s.id)).not.toContain('custom-fields');
    const customFields = settingsSection('custom-fields');
    expect(customFields && sectionListed(customFields, ['custom-fields'])).toBe(true);
    expect(customFields && sectionListed(customFields, ['meetings'])).toBe(false);
  });
});
