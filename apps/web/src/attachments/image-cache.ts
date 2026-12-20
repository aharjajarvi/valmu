// Images of attachments for the node views of the formatted editor (task T-016), which are plain DOM
// and cannot use React hooks. Each image is fetched once per page with the token header and kept as a
// `blob:` URL for the page's life; an `<img>` never gets an `attachment:` or API URL.
import { AttachmentResponse } from '@valmu/schema';
import { apiFetch } from '../api.ts';
import { workspacePath } from '../workspace/api.ts';
import { downloadAttachment } from './data.ts';

const cache = new Map<string, Promise<string | null>>();

async function info(workspaceId: string, id: string) {
  const res = await apiFetch(workspacePath(workspaceId, `/attachments/${encodeURIComponent(id)}`));
  if (!res.ok) return null;
  return AttachmentResponse.parse(await res.json()).attachment;
}

/** The `blob:` URL of an inline image attachment, or null when it is not one or cannot be read. */
export function fetchAttachmentImageUrl(workspaceId: string, id: string): Promise<string | null> {
  const key = `${workspaceId}/${id}`;
  let entry = cache.get(key);
  if (!entry) {
    entry = (async () => {
      const attachment = await info(workspaceId, id);
      if (!attachment?.inline || attachment.state !== 'ok') return null;
      const res = await apiFetch(workspacePath(workspaceId, `/attachments/${encodeURIComponent(id)}/content`));
      if (!res.ok) return null;
      return URL.createObjectURL(new Blob([await res.blob()], { type: attachment.mime }));
    })().catch(() => null);
    cache.set(key, entry);
    // A failure is not kept: the next view tries again.
    void entry.then((url) => {
      if (url === null) cache.delete(key);
    });
  }
  return entry;
}

/** Downloads an attachment by its ID, under its stored name. */
export async function downloadById(workspaceId: string, id: string): Promise<void> {
  const attachment = await info(workspaceId, id);
  if (attachment) await downloadAttachment(workspaceId, attachment);
}
