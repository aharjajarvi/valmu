// Attachments and file roots (task T-016; spec § 3, § 3.2, § 5 `Attachment`, § 11, UC2). Every
// route is workspace-scoped (`/api/w/:workspaceId/…`, T-007), so each needs the install token and
// passes the Host/Origin rule of the security middleware (T-008) before it gets here. Attachments are
// core, like the notes they belong to: spec § 3.1 lists no feature for them, and
// `packages/schema/src/features.ts` has none. The contract is packages/schema/src/attachment-api.ts.
//
// Rules of this module:
// - A name from the user is a display name only (`safeFileName`); a copy is stored by its SHA-256.
// - The content type comes from the server's table and the file's first bytes, read again at every
//   download; the request's own type is never read.
// - Logs hold IDs only: no file name, no path (the request log has the path of the URL only).
import { statSync } from 'node:fs';
import path from 'node:path';
import {
  type Attachment,
  AttachmentOwner,
  type AttachmentResponse,
  CreateReferenceRequest,
  DeleteAttachmentRequest,
  FILE_NAME_HEADER,
  FILE_ROOT_ENTITY,
  FileRootName,
  type FileListItem,
  type FileListResponse,
  type FileRootListResponse,
  isInlineImage,
  isUlid,
  pathRefusal,
  relativeFilePath,
  safeFileName,
  SetFileRootRequest,
} from '@valmu/schema';
import type { Context, Hono } from 'hono';
import { ApiError, parseBody } from '../api/errors.ts';
import type { FileOpener } from '../browser.ts';
import type { Db } from '../db/sqlite.ts';
import { attachmentEntity, containerEntity, createEntity, type EntityRow, getEntity, meetingEntity, noteEntity, taskEntity, writeBatch } from '../entities/index.ts';
import { trashItem } from '../trash/trash.ts';
import { requireRole, WORKSPACE_ROUTE_PREFIX, writeContext } from '../workspaces/routing.ts';
import type { WorkspaceService } from '../workspaces/service.ts';
import { enabledFeatures } from '../workspaces/settings.ts';
import { contentHeaders, detectType, isRunnable, isRunnableContent, SIGNATURE_BYTES } from './content-types.ts';
import { listRoots, removeRoot, rootPath, setRoot } from './roots.ts';
import { attachmentDirForWrite, fileStream, readHead, resolveReference, storedFilePath, storeUpload } from './store.ts';

type AttachmentRow = EntityRow<typeof attachmentEntity.table>;

const P = WORKSPACE_ROUTE_PREFIX;

export interface AttachmentDeps {
  workspaces: WorkspaceService;
  /** The upload limit in bytes (`VALMU_ATTACHMENT_MAX_BYTES`). */
  maxBytes: number;
  /** Opens a referenced file with the operating system, or its stand-in (`VALMU_BROWSER_OPENER=log`). */
  opener: FileOpener;
}

/** Where a row's file is now: the real path, or why there is none. */
type Located = { state: 'ok'; file: string } | { state: 'missing' | 'outside' };

function locate(c: Context, deps: AttachmentDeps, row: AttachmentRow): Located {
  const w = c.get('workspace');
  const dataDir = deps.workspaces.dataDir;
  if (row.storage === 'copy') {
    const file = row.sha256 ? storedFilePath(dataDir, w.dir, row.sha256) : undefined;
    return file ? { state: 'ok', file } : { state: 'missing' };
  }
  const root = row.fileRoot ? rootPath(deps.workspaces.instanceDb, w.id, row.fileRoot) : undefined;
  return resolveReference(dataDir, root, row.path ?? '');
}

export function toAttachment(row: AttachmentRow, state: Attachment['state']): Attachment {
  return {
    id: row.id,
    owner: { entity: row.ownerEntity, id: row.ownerId },
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    storage: row.storage,
    sha256: row.sha256 ?? null,
    fileRoot: row.fileRoot ?? null,
    path: row.path ?? null,
    inline: isInlineImage(row.mime),
    state,
    version: row.version,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt ?? null,
  };
}

function requireAttachment(db: Db, id: string): AttachmentRow {
  const row = isUlid(id) ? getEntity(db, attachmentEntity, id) : undefined;
  if (!row) throw new ApiError('not-found', 'no such attachment in this workspace');
  return row;
}

/** The owner must be a live row of this workspace; a meeting only while the feature `meetings` is on. */
function requireLiveOwner(db: Db, owner: AttachmentOwner): void {
  const row =
    owner.entity === 'container'
      ? getEntity(db, containerEntity, owner.id)
      : owner.entity === 'note'
        ? getEntity(db, noteEntity, owner.id)
        : owner.entity === 'task'
          ? getEntity(db, taskEntity, owner.id)
          : getEntity(db, meetingEntity, owner.id);
  if (!row) throw new ApiError('not-found', `no such ${owner.entity} in this workspace`);
  if (row.deletedAt !== null) throw new ApiError('deleted', `the ${owner.entity} is in the trash`);
  if (owner.entity === 'meeting' && !enabledFeatures(db).includes('meetings')) {
    throw new ApiError('feature-disabled', 'the feature meetings is disabled in this workspace', { feature: 'meetings' });
  }
}

/** `note:<ULID>` of the `owner` query parameter. */
function parseOwner(value: string | undefined): AttachmentOwner {
  const [entity, id] = (value ?? '').split(':');
  const parsed = AttachmentOwner.safeParse({ entity, id });
  if (!parsed.success) throw new ApiError('invalid-input', 'give the owner as owner=<container|note|task|meeting>:<id>');
  return parsed.data;
}

function fileNameOf(c: Context): string {
  const raw = c.req.header(FILE_NAME_HEADER);
  if (raw === undefined || raw === '') throw new ApiError('invalid-input', `give the file name in the ${FILE_NAME_HEADER} header`);
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new ApiError('invalid-input', `the ${FILE_NAME_HEADER} header is not percent-encoded UTF-8`);
  }
  return safeFileName(decoded);
}

/** The owner's title for the Files tab, and its note type. */
function ownerTitle(db: Db, row: AttachmentRow): Pick<FileListItem, 'ownerTitle' | 'ownerDate' | 'noteType'> {
  switch (row.ownerEntity) {
    case 'container':
      return { ownerTitle: getEntity(db, containerEntity, row.ownerId)?.name ?? null, ownerDate: null, noteType: null };
    case 'note': {
      const n = getEntity(db, noteEntity, row.ownerId);
      return { ownerTitle: n?.title ?? null, ownerDate: n?.date ?? null, noteType: n?.type ?? null };
    }
    case 'task':
      return { ownerTitle: getEntity(db, taskEntity, row.ownerId)?.title ?? null, ownerDate: null, noteType: null };
    default: {
      const m = getEntity(db, meetingEntity, row.ownerId);
      return { ownerTitle: m?.title ?? null, ownerDate: m?.date ?? null, noteType: null };
    }
  }
}

export function registerAttachmentRoutes(app: Hono, deps: AttachmentDeps): void {
  const answer = (c: Context, row: AttachmentRow, status: 200 | 201 = 200) => {
    const body: AttachmentResponse = { attachment: toAttachment(row, locate(c, deps, row).state) };
    return c.json(body, status);
  };

  // --- the Files tab (O4): a project's or area's own attachments and those of its live notes, tasks and meetings
  app.get(`${P}/attachments`, (c) => {
    const db = c.get('workspace').db;
    const containerId = c.req.query('containerId');
    if (!containerId || !getEntity(db, containerEntity, containerId)) throw new ApiError('not-found', 'give the containerId of a project, area or Inbox of this workspace');
    const meetings = enabledFeatures(db).includes('meetings');
    const ids = db
      .prepare(
        `SELECT a.id FROM attachment a
         WHERE a.deleted_at IS NULL AND (
           (a.owner_entity = 'container' AND a.owner_id = :c)
           OR (a.owner_entity = 'note' AND a.owner_id IN (SELECT id FROM note WHERE container_id = :c AND deleted_at IS NULL))
           OR (a.owner_entity = 'task' AND a.owner_id IN (SELECT id FROM task WHERE container_id = :c AND deleted_at IS NULL))
           OR (:m = 1 AND a.owner_entity = 'meeting' AND a.owner_id IN (SELECT id FROM meeting WHERE container_id = :c AND deleted_at IS NULL)))
         ORDER BY a.created_at DESC, a.rowid DESC`,
      )
      .pluck()
      .all({ c: containerId, m: meetings ? 1 : 0 }) as string[];
    const files: FileListItem[] = ids.flatMap((id) => {
      const row = getEntity(db, attachmentEntity, id);
      return row ? [{ attachment: toAttachment(row, locate(c, deps, row).state), ...ownerTitle(db, row) }] : [];
    });
    const body: FileListResponse = { files };
    return c.json(body);
  });

  app.get(`${P}/attachments/:attachmentId`, (c) => answer(c, requireAttachment(c.get('workspace').db, c.req.param('attachmentId'))));

  // --- the file itself ---------------------------------------------------------------------------
  app.get(`${P}/attachments/:attachmentId/content`, async (c) => {
    const row = requireAttachment(c.get('workspace').db, c.req.param('attachmentId'));
    const located = locate(c, deps, row);
    if (located.state !== 'ok') throw new ApiError('file-missing', 'the file of this attachment cannot be read');
    const size = statSync(located.file).size;
    // The type is checked again against the bytes now: a referenced file may have changed since.
    const mime = detectType(row.filename, await readHead(located.file, SIGNATURE_BYTES));
    return c.body(fileStream(located.file, size), 200, contentHeaders(mime, row.filename, size, c.req.query('download') === '1'));
  });

  // --- upload (a copy) ---------------------------------------------------------------------------
  app.post(`${P}/attachments`, async (c) => {
    const w = c.get('workspace');
    const owner = parseOwner(c.req.query('owner'));
    requireLiveOwner(w.db, owner);
    const filename = fileNameOf(c);
    const declared = Number(c.req.header('content-length') ?? Number.NaN);
    if (Number.isFinite(declared) && declared > deps.maxBytes) throw new ApiError('file-too-large', `the file is larger than the limit of ${deps.maxBytes} bytes`);
    const folder = attachmentDirForWrite(deps.workspaces.dataDir, w.dir);
    const stored = await storeUpload(folder, c.req.raw.body, deps.maxBytes, SIGNATURE_BYTES);
    const ctx = writeContext(c);
    const row = writeBatch(ctx, () => {
      // The owner may have gone to the trash while the file was written.
      requireLiveOwner(w.db, owner);
      return createEntity(ctx, attachmentEntity, {
        ownerEntity: owner.entity,
        ownerId: owner.id,
        filename,
        mime: detectType(filename, stored.head),
        size: stored.size,
        sha256: stored.sha256,
        storage: 'copy',
        fileRoot: null,
        path: null,
      }).row;
    });
    return answer(c, row, 201);
  });

  // --- a reference (O3) --------------------------------------------------------------------------
  app.post(`${P}/attachments/reference`, async (c) => {
    const w = c.get('workspace');
    const request = await parseBody(c, CreateReferenceRequest);
    requireLiveOwner(w.db, request.owner);
    const refused = pathRefusal(request.path);
    const parts = relativeFilePath(request.path);
    if (refused || !parts) throw new ApiError('invalid-input', `the path is refused (${refused}): it must be relative to the file root, without .. or a drive, and with safe names`);
    const root = rootPath(deps.workspaces.instanceDb, w.id, request.root);
    const resolved = resolveReference(deps.workspaces.dataDir, root, request.path);
    if (resolved.state !== 'ok') throw new ApiError('file-missing', 'the file is not in that file root on this machine');
    const filename = safeFileName(parts.at(-1) ?? '');
    const mime = detectType(filename, await readHead(resolved.file, SIGNATURE_BYTES));
    const ctx = writeContext(c);
    const row = writeBatch(ctx, () =>
      createEntity(ctx, attachmentEntity, {
        ownerEntity: request.owner.entity,
        ownerId: request.owner.id,
        filename,
        mime,
        size: statSync(resolved.file).size,
        sha256: null,
        storage: 'reference',
        fileRoot: request.root,
        path: parts.join('/'),
      }).row,
    );
    return answer(c, row, 201);
  });

  // "Open with the operating system" (O3): only a reference, in local mode (the only mode of this build, VALMU_AUTH=none).
  // Refused: a program or script by extension (the last one, so `raportti.pdf.exe` is a program), by
  // the extension of the real file (a link inside the root), or by its first bytes (`MZ`, ELF, `#!`).
  app.post(`${P}/attachments/:attachmentId/open`, async (c) => {
    const row = requireAttachment(c.get('workspace').db, c.req.param('attachmentId'));
    if (row.storage !== 'reference') throw new ApiError('invalid-input', 'only a referenced file is opened with the operating system; download a copy');
    if (isRunnable(row.filename)) throw new ApiError('file-not-openable', 'the operating system would run this file, not open it');
    const located = locate(c, deps, row);
    if (located.state !== 'ok') throw new ApiError('file-missing', 'the file of this attachment cannot be read');
    if (isRunnable(path.basename(located.file)) || isRunnableContent(await readHead(located.file, SIGNATURE_BYTES))) {
      throw new ApiError('file-not-openable', 'the operating system would run this file, not open it');
    }
    deps.opener.open(located.file, row.id);
    return c.json({ opened: true });
  });

  app.delete(`${P}/attachments/:attachmentId`, async (c) => {
    const { expectedVersion } = await parseBody(c, DeleteAttachmentRequest);
    const db = c.get('workspace').db;
    const row = requireAttachment(db, c.req.param('attachmentId'));
    // T-026: through the trash. The file stays on disk while any row refers to it (purge is v0.2).
    trashItem(writeContext(c), { entity: 'attachment', id: row.id }, expectedVersion);
    return answer(c, requireAttachment(db, row.id));
  });

  // --- file roots (O3): per machine, in the instance database ----------------------------------------
  const roots = (c: Context) => {
    const body: FileRootListResponse = { roots: listRoots(deps.workspaces.instanceDb, deps.workspaces.dataDir, c.get('workspace').id) };
    return c.json(body);
  };
  const rootName = (c: Context): string => {
    const parsed = FileRootName.safeParse(c.req.param('name'));
    if (!parsed.success) throw new ApiError('invalid-input', 'a file root name is 1-40 lower-case letters, digits, - and _');
    return parsed.data;
  };
  const publishRoots = (c: Context, name: string) => {
    const { bus } = c.get('writeDeps');
    bus.publish({ entity: FILE_ROOT_ENTITY, ids: [name], op: 'update', workspaceId: c.get('workspace').id });
  };

  app.get(`${P}/file-roots`, roots);

  app.put(`${P}/file-roots/:name`, requireRole('owner'), async (c) => {
    const name = rootName(c);
    const { path } = await parseBody(c, SetFileRootRequest);
    const { clock } = c.get('writeDeps');
    deps.workspaces.assertInstanceWritable(); // T-029 O9: file roots are rows of the instance database
    setRoot(deps.workspaces.instanceDb, deps.workspaces.dataDir, c.get('workspace').id, name, path, clock.now().toISOString());
    publishRoots(c, name);
    return roots(c);
  });

  app.delete(`${P}/file-roots/:name`, requireRole('owner'), (c) => {
    const name = rootName(c);
    deps.workspaces.assertInstanceWritable();
    if (!removeRoot(deps.workspaces.instanceDb, c.get('workspace').id, name)) throw new ApiError('not-found', 'no such file root on this machine');
    publishRoots(c, name);
    return roots(c);
  });
}
