// Message keys of the capture line and the command palette (task T-012).
import { type MessageKey, msg } from '@valmu/i18n';
import type { CaptureTarget } from '@valmu/schema';

/** The kind of a suggestion or a palette entry, as a message key. */
export const KIND_KEYS: Readonly<Record<CaptureTarget['kind'], MessageKey>> = {
  project: msg('capture.kind.project'),
  area: msg('capture.kind.area'),
  person: msg('capture.kind.person'),
  organization: msg('capture.kind.organization'),
  // T-012 O7: a site of the `+` picker.
  site: msg('capture.site.kind'),
  // T-019: a tag of the `%` picker.
  tag: msg('tag.kind'),
};
