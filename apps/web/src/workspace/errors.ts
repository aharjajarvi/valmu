// Refused API requests as text in the UI language. The client translates by the error code of the
// API (`ApiErrorBody.error`), never by its English `message` (T-007).
import { type MessageKey, msg } from '@valmu/i18n';
import type { ApiErrorCode } from '@valmu/schema';
import { useCallback } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { ApiRequestError } from './api.ts';

export const ERROR_MESSAGES: Readonly<Record<ApiErrorCode, MessageKey>> = {
  'invalid-input': msg('workspace.error.invalid-input'),
  // T-027: the version history and undo.
  'history-changed': msg('history.error.changed'),
  'history-refused': msg('history.error.refused'),
  'not-a-member': msg('workspace.error.not-a-member'),
  'forbidden-role': msg('workspace.error.forbidden-role'),
  'feature-disabled': msg('workspace.error.feature-disabled'),
  'not-found': msg('workspace.error.not-found'),
  'version-conflict': msg('workspace.error.version-conflict'),
  deleted: msg('workspace.error.deleted'),
  'not-deleted': msg('workspace.error.not-deleted'),
  'workspace-read-only': msg('workspace.error.workspace-read-only'),
  'workspace-missing': msg('workspace.error.workspace-missing'),
  'already-registered': msg('workspace.error.already-registered'),
  'capture-prefix-taken': msg('workspace.error.capture-prefix-taken'),
  // T-067: custom themes.
  'theme-name-taken': msg('customTheme.error.nameTaken'),
  'theme-contrast': msg('customTheme.error.contrast'),
  // T-010: projects, areas, the Inbox and folders.
  'inbox-protected': msg('project.error.inboxProtected'),
  'folder-not-empty': msg('folder.notEmpty'),
  'capture-code-taken': msg('project.error.captureCodeTaken'),
  // T-011: tasks.
  'subtask-depth': msg('task.error.subtaskDepth'),
  'subtask-container': msg('task.error.subtaskContainer'),
  'open-subtasks': msg('task.error.openSubtasks'),
  // T-014: people.
  'person-is-user': msg('person.error.isUser'),
  // T-026: the trash.
  'parent-in-trash': msg('trash.error.parentInTrash'),
  // T-012: quick capture.
  'capture-unresolved': msg('capture.error.unresolved'),
  'capture-changed': msg('capture.error.changed'),
  // T-015: a journal page restored to a date that has a live page.
  'journal-date-taken': msg('journal.error.dateTaken'),
  // T-013: sites.
  'site-in-use': msg('site.error.inUse'),
  'site-archived': msg('site.error.archived'),
  // T-017: meetings.
  'topic-discussed': msg('agenda.error.discussed'),
  // T-016: attachments.
  'file-too-large': msg('attachment.error.tooLarge'),
  'file-missing': msg('attachment.error.missing'),
  'file-not-openable': msg('attachment.error.notOpenable'),
  // T-019: tags, saved views and the bulk edit.
  'tag-name-taken': msg('tag.error.nameTaken'),
  'view-builtin': msg('view.error.builtin'),
  'bulk-stale': msg('grid.error.stale'),
  // T-029: backups, restore and the export.
  'backup-key-missing': msg('backup.error.keyMissing'),
  'backup-key-exists': msg('backup.error.keyExists'),
  'backup-key-unconfirmed': msg('backup.error.keyUnconfirmed'),
  'too-many-attempts': msg('backup.error.tooManyAttempts'),
  'passphrase-needed': msg('backup.error.passphraseNeeded'),
  'wrong-passphrase': msg('backup.error.wrongPassphrase'),
  'backup-invalid': msg('backup.error.invalid'),
  'backup-damaged': msg('backup.error.damaged'),
  'backup-wrong-workspace': msg('backup.error.wrongWorkspace'),
  'backup-newer': msg('backup.error.newer'),
  'backup-target-missing': msg('backup.error.targetMissing'),
  'backup-target-not-folder': msg('backup.error.targetNotFolder'),
  'backup-target-not-writable': msg('backup.error.targetNotWritable'),
  'backup-target-full': msg('backup.error.targetFull'),
  'backup-verification-failed': msg('backup.error.verificationFailed'),
  'backup-busy': msg('backup.error.busy'),
  'workspace-busy': msg('backup.error.workspaceBusy'),
  'instance-read-only': msg('backup.error.instanceReadOnly'),
  'export-target-missing': msg('export.error.targetMissing'),
  'export-target-not-writable': msg('export.error.targetNotWritable'),
  // T-039: the restore on the first-start screen.
  'install-not-empty': msg('firstStart.restore.error.installNotEmpty'),
  'restore-step-order': msg('firstStart.restore.error.stepOrder'),
  'restore-in-progress': msg('firstStart.restore.error.inProgress'),
  'backup-folder-invalid': msg('firstStart.restore.error.folderInvalid'),
  'backup-folder-in-data-dir': msg('firstStart.restore.error.folderInDataDir'),
  'no-instance-backup': msg('firstStart.restore.error.noInstance'),
  'workspace-file-exists': msg('firstStart.restore.error.fileExists'),
  // T-023: custom fields.
  'custom-field-name-taken': msg('customFields.error.nameTaken'),
  'custom-field-not-applicable': msg('customFields.error.notApplicable'),
  // T-022: task dependencies and recurring tasks.
  'dependency-cycle': msg('tasks.dependencies.error.cycle'),
  'recurrence-rule-invalid': msg('tasks.recurrence.error.rule'),
  'template-container': msg('tasks.recurrence.error.container'),
  // T-020: "turn into project" on a linked note or meeting.
  'item-linked': msg('items.convert.error.linked'),
  'backup-key-file-differs': msg('firstStart.restore.error.keyFileDiffers'),
  // T-069: a new passphrase, the passphrase file, the key storage.
  'passphrase-too-weak': msg('backup.error.tooWeak'),
  'backup-key-from-file': msg('backup.key.changeInFile'),
  'key-storage-unavailable': msg('backup.error.storageUnavailable'),
  'key-change-expired': msg('backup.error.changeExpired'),
  internal: msg('workspace.error.internal'),
};

export function errorKey(err: unknown): MessageKey {
  if (err instanceof ApiRequestError && err.body) return ERROR_MESSAGES[err.body.error];
  return msg('workspace.error.network');
}

/** `(error) => text` in the UI language. */
export function useErrorText(): (err: unknown) => string {
  const { t } = useI18n();
  return useCallback((err: unknown) => t(errorKey(err)), [t]);
}
