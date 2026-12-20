// Attachments inside a text shown read-only (task T-016): the log entries of a Log tab, journal and
// meeting notes in `MarkdownView`. An image attachment shows its picture (a `blob:` URL fetched with
// the token header); a file attachment is a button that downloads it. One that cannot be read shows
// its stored name with a "missing" mark.
import type { ReactNode } from 'react';
import { useI18n } from '../i18n/context.tsx';
import { useActiveWorkspaceId } from '../workspace/active.ts';
import { downloadAttachment, useAttachment, useAttachmentImageUrl } from './data.ts';

export function AttachmentImage({ id, alt }: { id: string; alt: string }) {
  const { t } = useI18n();
  const { attachment, isError } = useAttachment(id);
  const { url, failed } = useAttachmentImageUrl(attachment);
  if (url) return <img src={url} alt={alt} className="md-attachment-image" data-testid="view-attachment-image" data-attachment-id={id} data-state="ok" />;
  const missing = isError || failed || (attachment !== undefined && (attachment.state !== 'ok' || !attachment.inline));
  return (
    <span className="md-attachment-missing" data-testid="view-attachment-image" data-attachment-id={id} data-state={missing ? 'missing' : 'loading'}>
      {alt}
      {missing ? ` (${t('attachment.missing')})` : ''}
    </span>
  );
}

export function AttachmentLink({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useI18n();
  const workspaceId = useActiveWorkspaceId();
  const { attachment, isError } = useAttachment(id);
  const missing = isError || (attachment !== undefined && attachment.state !== 'ok');
  return (
    <button
      type="button"
      className="md-attachment-link"
      data-testid="view-attachment-link"
      data-attachment-id={id}
      aria-description={missing ? t('attachment.missing') : t('attachment.download')}
      disabled={!attachment || missing}
      onClick={() => {
        if (attachment) void downloadAttachment(workspaceId, attachment);
      }}
    >
      {children}
    </button>
  );
}
