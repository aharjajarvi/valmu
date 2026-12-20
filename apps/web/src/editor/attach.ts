// Pasted images and dropped files in the editor (task T-016 O2; spec § 9 "Paste images → attachment
// upload", "pasted images become attachments", UC2 "pasted screenshots"). The one mechanism of every
// text that uses the editor: notes, log entries, task bodies, meeting notes and journal pages. Both
// views hand the files of a paste or a drop, and where they went, to `MarkdownEditor`, which uploads
// them to the item (`attachTo`) and inserts their stored form: `![name](attachment:ID)` for an
// image, `[name](attachment:ID)` for any other file (`attachmentMarkdown`). The text keeps only
// that form, so it round-trips like any other Markdown.
import type { AttachmentOwner } from '@valmu/schema';
import { attachmentIdOf, attachmentMarkdown } from '@valmu/schema/markdown';
import { useCallback, useMemo } from 'react';
import { uploadFile } from '../attachments/data.ts';
import { downloadById, fetchAttachmentImageUrl } from '../attachments/image-cache.ts';
import { useActiveWorkspaceId } from '../workspace/active.ts';

/** The files of a paste or a drop: only real files (a screenshot on the clipboard is one), no text. */
export function filesOf(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  return Array.from(data.files ?? []);
}

/** How files reached the editor: a paste, a drop, or the "Attach file" button. */
export type FileSource = 'paste' | 'drop' | 'pick';

/** The name a browser gives an image on the clipboard (Chrome and Edge: `image.png`), or no name. */
const CLIPBOARD_NAME = /^image\.[a-z0-9]+$/i;

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/**
 * T-037 O5 (finding F8 of T-032): the names of pasted files. A screenshot from the clipboard has the
 * browser's name `image.png`, so two of them could not be told apart in the text or the Files tab.
 * Such a file is named by the time of the paste in the browser's time zone,
 * `image-YYYYMMDD-HHMMSS.png`; when the text or an earlier file of the paste has that name, `-2`,
 * `-3`… is added; `given` are names handed out earlier whose link may not be in the text yet. A pasted file with a name of its own (a file copied in the file manager) keeps it.
 * Only the name changes: the bytes, and so the stored hash, stay the same.
 */
export function pastedFileNames(files: readonly Pick<File, 'name' | 'type'>[], text: string, now: Date, given: Iterable<string> = []): string[] {
  const inText = [...text.matchAll(/\[([^\]\n]*)\]\(attachment:/g)].map((m) => m[1] ?? '');
  const taken = new Set([...inText, ...given].map((n) => n.toLowerCase()));
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return files.map((file) => {
    if (file.name !== '' && !CLIPBOARD_NAME.test(file.name)) return file.name;
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] ?? /^image\/([a-z0-9]+)$/i.exec(file.type)?.[1] ?? 'png').toLowerCase();
    let name = `image-${stamp}.${ext}`;
    for (let n = 2; taken.has(name.toLowerCase()); n++) name = `image-${stamp}-${n}.${ext}`;
    taken.add(name.toLowerCase());
    return name;
  });
}

/**
 * Uploads files to the item and returns their stored Markdown, separated by spaces, in order.
 * `names` (T-037 O5) are the names to store, one per file; without it each file keeps its own.
 */
export function useAttachFiles(owner: AttachmentOwner | null | undefined): ((files: readonly File[], names?: readonly string[]) => Promise<string>) | null {
  const workspaceId = useActiveWorkspaceId();
  const attach = useCallback(
    async (files: readonly File[], names?: readonly string[]): Promise<string> => {
      if (!owner) return '';
      const parts: string[] = [];
      for (const [i, file] of files.entries()) {
        const attachment = await uploadFile(workspaceId, owner, file, names?.[i] || file.name || 'image');
        parts.push(attachmentMarkdown(attachment.id, attachment.filename, attachment.inline));
      }
      return parts.join(' ');
    },
    [owner, workspaceId],
  );
  return owner ? attach : null;
}

/** What the node views of the formatted view need for attachments: an image's `blob:` URL, and a download. */
export interface AttachmentHooks {
  imageUrl(id: string): Promise<string | null>;
  download(id: string): void;
}

export function useAttachmentHooks(): AttachmentHooks {
  const workspaceId = useActiveWorkspaceId();
  return useMemo(
    () => ({
      imageUrl: (id) => fetchAttachmentImageUrl(workspaceId, id),
      download: (id) => void downloadById(workspaceId, id).catch(() => undefined),
    }),
    [workspaceId],
  );
}

export { attachmentIdOf };
