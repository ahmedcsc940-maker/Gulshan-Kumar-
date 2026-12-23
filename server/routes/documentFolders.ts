import path from 'path';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import { logActivity, requireAuth, requireRole, type AuthedRequest } from '../auth.ts';
import {
  ALLOWED_EXTENSIONS,
  memoryUpload,
  savePrivateFile,
  softDeletePrivateFile,
} from '../fileStorage.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';

export const documentFoldersRouter = Router();

const SUGGESTED_DEFAULT_FOLDERS = [
  'Company Documents',
  'Work Orders',
  'Employee Documents',
  'Worker Documents',
  'Supervisor Documents',
  'Bank Statements',
  'Site Expenses',
  'RA Bills & Invoices',
  'PF & ESIC',
  'Attendance & Wages',
  'Medical Documents',
  'Material Bills',
  'Delivery Challans',
  'Other Documents',
];

function ensureDefaultAdminFolders(adminUserId: number): void {
  const existing = db
    .prepare(`SELECT COUNT(*) as cnt FROM admin_folders WHERE COALESCE(is_deleted, 0) = 0`)
    .get() as { cnt: number };
  if (Number(existing?.cnt || 0) > 0) return;

  const insert = db.prepare(
    `INSERT INTO admin_folders (name, parent_id, description, is_default, created_by, updated_by, created_at, updated_at)
     VALUES (?, NULL, ?, 1, ?, ?, datetime('now'), datetime('now'))`
  );
  db.transaction(() => {
    for (const name of SUGGESTED_DEFAULT_FOLDERS) {
      insert.run(name, `Default folder for ${name}`, adminUserId, adminUserId);
    }
  })();
  checkpointDatabase();
}

function getDescendantFolderIds(rootFolderId: number): number[] {
  const all = db
    .prepare(`SELECT id, parent_id FROM admin_folders WHERE COALESCE(is_deleted, 0) = 0`)
    .all() as Array<{ id: number; parent_id: number | null }>;
  const byParent = new Map<number, number[]>();
  for (const row of all) {
    if (row.parent_id !== null) {
      const list = byParent.get(row.parent_id) || [];
      list.push(row.id);
      byParent.set(row.parent_id, list);
    }
  }
  const result: number[] = [];
  const queue = [rootFolderId];
  const visited = new Set<number>([rootFolderId]);
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = byParent.get(current) || [];
    for (const childId of children) {
      if (!visited.has(childId)) {
        visited.add(childId);
        result.push(childId);
        queue.push(childId);
      }
    }
  }
  return result;
}

function buildBreadcrumbs(folderId: number | null): Array<{ id: number; name: string }> {
  if (!folderId) return [];
  const crumbs: Array<{ id: number; name: string }> = [];
  const visited = new Set<number>();
  let cur: number | null = folderId;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const row = db
      .prepare(`SELECT id, name, parent_id FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(cur) as { id: number; name: string; parent_id: number | null } | undefined;
    if (!row) break;
    crumbs.unshift({ id: row.id, name: row.name });
    cur = row.parent_id;
  }
  return crumbs;
}

function classifyFileType(ext: string): string {
  const e = (ext || '').toLowerCase();
  if (e === '.pdf') return 'pdf';
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(e)) return 'image';
  if (['.xls', '.xlsx', '.csv'].includes(e)) return 'excel';
  if (['.doc', '.docx', '.rtf'].includes(e)) return 'word';
  if (['.ppt', '.pptx'].includes(e)) return 'presentation';
  return 'text';
}

// Strict Admin-only middleware for the entire Document & Folder Manager
documentFoldersRouter.use('/document-folders', requireAuth, requireRole('admin'));

// ================= OVERVIEW / TREE + RECENT UPLOADS =================

documentFoldersRouter.get('/document-folders/overview', (req: AuthedRequest, res: Response) => {
  ensureDefaultAdminFolders(req.user!.id);

  const folders = db
    .prepare(
      `SELECT f.id, f.name, f.parent_id, f.description, f.is_default, f.created_at, f.updated_at,
              cu.full_name as created_by_name,
              (SELECT COUNT(*) FROM admin_folder_files af WHERE af.folder_id = f.id AND COALESCE(af.is_deleted, 0) = 0) as direct_file_count,
              (SELECT COUNT(*) FROM admin_folders sf WHERE sf.parent_id = f.id AND COALESCE(sf.is_deleted, 0) = 0) as subfolder_count
       FROM admin_folders f
       LEFT JOIN users cu ON cu.id = f.created_by
       WHERE COALESCE(f.is_deleted, 0) = 0
       ORDER BY f.is_default DESC, LOWER(f.name) ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const recentFiles = db
    .prepare(
      `SELECT af.id, af.folder_id, af.file_id, af.display_name, af.file_ext, af.mime_type, af.size_bytes,
              af.tags, af.notes, af.created_at, af.updated_at,
              fl.name as folder_name,
              u.full_name as uploaded_by_name,
              u.role as uploaded_by_role
       FROM admin_folder_files af
       JOIN admin_folders fl ON fl.id = af.folder_id AND COALESCE(fl.is_deleted, 0) = 0
       LEFT JOIN users u ON u.id = af.uploaded_by
       WHERE COALESCE(af.is_deleted, 0) = 0
       ORDER BY af.created_at DESC, af.id DESC
       LIMIT 20`
    )
    .all();

  const stats = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM admin_folders WHERE COALESCE(is_deleted, 0) = 0) as total_folders,
         (SELECT COUNT(*) FROM admin_folder_files af JOIN admin_folders fl ON fl.id = af.folder_id AND COALESCE(fl.is_deleted, 0) = 0 WHERE COALESCE(af.is_deleted, 0) = 0) as total_files,
         (SELECT COALESCE(SUM(af.size_bytes), 0) FROM admin_folder_files af JOIN admin_folders fl ON fl.id = af.folder_id AND COALESCE(fl.is_deleted, 0) = 0 WHERE COALESCE(af.is_deleted, 0) = 0) as total_bytes`
    )
    .get() as { total_folders: number; total_files: number; total_bytes: number };

  res.json({
    folders,
    recent_files: recentFiles,
    stats: {
      total_folders: Number(stats?.total_folders || 0),
      total_files: Number(stats?.total_files || 0),
      total_bytes: Number(stats?.total_bytes || 0),
    },
    allowed_extensions: ALLOWED_EXTENSIONS.admin_folder_doc,
  });
});

// ================= BROWSE FOLDER CONTENTS =================

documentFoldersRouter.get('/document-folders', (req: AuthedRequest, res: Response) => {
  ensureDefaultAdminFolders(req.user!.id);

  const rawParent = req.query.parent_id;
  const parentId =
    rawParent !== undefined && rawParent !== '' && rawParent !== 'root' && rawParent !== 'null'
      ? Number(rawParent)
      : null;

  if (parentId !== null && (!Number.isInteger(parentId) || parentId <= 0)) {
    res.status(400).json({ error: 'Invalid folder ID' });
    return;
  }

  let currentFolder: Record<string, unknown> | null = null;
  if (parentId !== null) {
    currentFolder =
      (db
        .prepare(
          `SELECT f.*, u.full_name as created_by_name
           FROM admin_folders f
           LEFT JOIN users u ON u.id = f.created_by
           WHERE f.id = ? AND COALESCE(f.is_deleted, 0) = 0`
        )
        .get(parentId) as Record<string, unknown> | undefined) || null;
    if (!currentFolder) {
      res.status(404).json({ error: 'Folder not found' });
      return;
    }
  }

  const subfolders = db
    .prepare(
      `SELECT f.id, f.name, f.parent_id, f.description, f.is_default, f.created_at, f.updated_at,
              cu.full_name as created_by_name,
              (SELECT COUNT(*) FROM admin_folder_files af WHERE af.folder_id = f.id AND COALESCE(af.is_deleted, 0) = 0) as direct_file_count,
              (SELECT COUNT(*) FROM admin_folders sf WHERE sf.parent_id = f.id AND COALESCE(sf.is_deleted, 0) = 0) as subfolder_count
       FROM admin_folders f
       LEFT JOIN users cu ON cu.id = f.created_by
       WHERE COALESCE(f.is_deleted, 0) = 0
         AND ${parentId === null ? 'f.parent_id IS NULL' : 'f.parent_id = ?'}
       ORDER BY LOWER(f.name) ASC`
    )
    .all(...(parentId === null ? [] : [parentId]));

  const files =
    parentId === null
      ? []
      : db
          .prepare(
            `SELECT af.id, af.folder_id, af.file_id, af.display_name, af.file_ext, af.mime_type, af.size_bytes,
                    af.tags, af.notes, af.created_at, af.updated_at,
                    u.full_name as uploaded_by_name, u.role as uploaded_by_role
             FROM admin_folder_files af
             LEFT JOIN users u ON u.id = af.uploaded_by
             WHERE af.folder_id = ? AND COALESCE(af.is_deleted, 0) = 0
             ORDER BY af.created_at DESC, af.id DESC`
          )
          .all(parentId);

  res.json({
    current_folder: currentFolder,
    breadcrumbs: buildBreadcrumbs(parentId),
    subfolders,
    files,
  });
});

// ================= SEARCH FOLDERS & FILES =================

documentFoldersRouter.get('/document-folders/search', (req: AuthedRequest, res: Response) => {
  ensureDefaultAdminFolders(req.user!.id);

  const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const fileType = typeof req.query.file_type === 'string' ? req.query.file_type.trim().toLowerCase() : '';
  const dateFrom = typeof req.query.date_from === 'string' ? req.query.date_from.trim() : '';
  const dateTo = typeof req.query.date_to === 'string' ? req.query.date_to.trim() : '';
  const folderId = req.query.folder_id ? Number(req.query.folder_id) : null;

  const folderParams: unknown[] = [];
  let folderWhere = 'COALESCE(f.is_deleted, 0) = 0';
  if (q) {
    folderWhere += ' AND (LOWER(f.name) LIKE ? OR LOWER(COALESCE(f.description, \'\')) LIKE ?)';
    folderParams.push(`%${q}%`, `%${q}%`);
  }
  const matchingFolders = q
    ? db
        .prepare(
          `SELECT f.id, f.name, f.parent_id, f.description, f.created_at, f.updated_at,
                  (SELECT COUNT(*) FROM admin_folder_files af WHERE af.folder_id = f.id AND COALESCE(af.is_deleted, 0) = 0) as direct_file_count,
                  (SELECT COUNT(*) FROM admin_folders sf WHERE sf.parent_id = f.id AND COALESCE(sf.is_deleted, 0) = 0) as subfolder_count
           FROM admin_folders f
           WHERE ${folderWhere}
           ORDER BY LOWER(f.name) ASC
           LIMIT 50`
        )
        .all(...folderParams)
    : [];

  const fileParams: unknown[] = [];
  let fileWhere = 'COALESCE(af.is_deleted, 0) = 0 AND COALESCE(fl.is_deleted, 0) = 0';
  if (q) {
    fileWhere += ` AND (LOWER(af.display_name) LIKE ? OR LOWER(fl.name) LIKE ? OR LOWER(COALESCE(af.tags, '')) LIKE ? OR LOWER(COALESCE(af.notes, '')) LIKE ?)`;
    const like = `%${q}%`;
    fileParams.push(like, like, like, like);
  }
  if (folderId && Number.isInteger(folderId) && folderId > 0) {
    const scopeIds = [folderId, ...getDescendantFolderIds(folderId)];
    fileWhere += ` AND af.folder_id IN (${scopeIds.map(() => '?').join(',')})`;
    fileParams.push(...scopeIds);
  }
  if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    fileWhere += ` AND substr(af.created_at, 1, 10) >= ?`;
    fileParams.push(dateFrom);
  }
  if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    fileWhere += ` AND substr(af.created_at, 1, 10) <= ?`;
    fileParams.push(dateTo);
  }

  let matchingFiles = db
    .prepare(
      `SELECT af.id, af.folder_id, af.file_id, af.display_name, af.file_ext, af.mime_type, af.size_bytes,
              af.tags, af.notes, af.created_at, af.updated_at,
              fl.name as folder_name,
              u.full_name as uploaded_by_name, u.role as uploaded_by_role
       FROM admin_folder_files af
       JOIN admin_folders fl ON fl.id = af.folder_id
       LEFT JOIN users u ON u.id = af.uploaded_by
       WHERE ${fileWhere}
       ORDER BY af.created_at DESC, af.id DESC
       LIMIT 200`
    )
    .all(...fileParams) as Array<Record<string, unknown>>;

  if (fileType && fileType !== 'all') {
    matchingFiles = matchingFiles.filter((f) => classifyFileType(String(f.file_ext || '')) === fileType);
  }

  res.json({
    folders: matchingFolders,
    files: matchingFiles,
  });
});

// ================= CREATE FOLDER / SUBFOLDER =================

documentFoldersRouter.post('/document-folders', (req: AuthedRequest, res: Response) => {
  const name = String(req.body?.name || '').trim();
  const description = String(req.body?.description || '').trim().slice(0, 300);
  const rawParent = req.body?.parent_id;
  const parentId =
    rawParent !== undefined && rawParent !== null && rawParent !== '' ? Number(rawParent) : null;

  if (!name || name.length > 120) {
    res.status(400).json({ error: 'Folder name is required (1 to 120 characters).' });
    return;
  }
  if (/[\\/:*?"<>|]/.test(name)) {
    res.status(400).json({ error: 'Folder name cannot contain special path characters (\\ / : * ? " < > |).' });
    return;
  }

  if (parentId !== null) {
    const parent = db
      .prepare(`SELECT id FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(parentId);
    if (!parent) {
      res.status(404).json({ error: 'Parent folder not found.' });
      return;
    }
  }

  // Prevent duplicate sibling folder name (normalized case-insensitive & whitespace-collapsed)
  const folderMatches = findTableDuplicates({
    table: 'admin_folders',
    column: 'name',
    value: name,
    extraWhere: [
      parentId === null
        ? { sql: 'parent_id IS NULL' }
        : { sql: 'parent_id = ?', params: [parentId] },
    ],
    selectCols: ['description'],
    formatDetails: (r) => String(r.description || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Document & Folder Manager',
      entityLabel: 'Document Folder',
      fieldLabel: 'Folder Name',
      attemptedValue: name,
      matches: folderMatches,
    })
  ) {
    return;
  }

  const info = db
    .prepare(
      `INSERT INTO admin_folders (name, parent_id, description, is_default, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, datetime('now'), datetime('now'))`
    )
    .run(name, parentId, description, req.user!.id, req.user!.id);

  checkpointDatabase();
  const folder = db.prepare(`SELECT * FROM admin_folders WHERE id = ?`).get(info.lastInsertRowid);
  logActivity(req.user, 'ADMIN_FOLDER_CREATED', 'Document & Folder Manager', info.lastInsertRowid, `Created folder "${name}"`);
  res.status(201).json({ folder });
});

// ================= RENAME / UPDATE / MOVE FOLDER =================

documentFoldersRouter.patch('/document-folders/:id', (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid folder ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(id) as { id: number; name: string; parent_id: number | null; description: string; row_version?: number } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Folder not found' });
    return;
  }

  const expectedVersion = req.body?.expected_version !== undefined ? Number(req.body.expected_version) : null;
  if (expectedVersion !== null && Number.isFinite(expectedVersion) && Number(existing.row_version || 1) !== expectedVersion) {
    res.status(409).json({
      code: 'VERSION_CONFLICT',
      error: 'This folder was modified by another session. Reload to get the latest version.',
      current_version: Number(existing.row_version || 1),
    });
    return;
  }

  const nextName = req.body?.name !== undefined ? String(req.body.name || '').trim() : existing.name;
  const nextDesc =
    req.body?.description !== undefined
      ? String(req.body.description || '').trim().slice(0, 300)
      : existing.description;
  const hasParentChange = req.body?.parent_id !== undefined;
  const nextParentId = hasParentChange
    ? req.body.parent_id === null || req.body.parent_id === ''
      ? null
      : Number(req.body.parent_id)
    : existing.parent_id;

  if (!nextName || nextName.length > 120) {
    res.status(400).json({ error: 'Folder name is required (1 to 120 characters).' });
    return;
  }
  if (/[\\/:*?"<>|]/.test(nextName)) {
    res.status(400).json({ error: 'Folder name cannot contain special path characters.' });
    return;
  }

  if (nextParentId !== null) {
    if (nextParentId === id) {
      res.status(400).json({ error: 'A folder cannot be moved inside itself.' });
      return;
    }
    const descendants = getDescendantFolderIds(id);
    if (descendants.includes(nextParentId)) {
      res.status(400).json({ error: 'A folder cannot be moved inside one of its own subfolders.' });
      return;
    }
    const targetParent = db
      .prepare(`SELECT id FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(nextParentId);
    if (!targetParent) {
      res.status(404).json({ error: 'Target parent folder not found.' });
      return;
    }
  }

  const editFolderMatches = findTableDuplicates({
    table: 'admin_folders',
    column: 'name',
    value: nextName,
    excludeId: id,
    extraWhere: [
      nextParentId === null
        ? { sql: 'parent_id IS NULL' }
        : { sql: 'parent_id = ?', params: [nextParentId] },
    ],
    selectCols: ['description'],
    formatDetails: (r) => String(r.description || ''),
  });
  if (
    !enforceNoDuplicateEntity(req, res, {
      entityType: 'Document & Folder Manager',
      entityLabel: 'Document Folder',
      fieldLabel: 'Folder Name',
      attemptedValue: nextName,
      matches: editFolderMatches,
    })
  ) {
    return;
  }

  db.prepare(
    `UPDATE admin_folders
     SET name = ?, description = ?, parent_id = ?, updated_by = ?, updated_at = datetime('now'),
         row_version = COALESCE(row_version, 1) + 1
     WHERE id = ?`
  ).run(nextName, nextDesc, nextParentId, req.user!.id, id);

  checkpointDatabase();
  const updated = db.prepare(`SELECT * FROM admin_folders WHERE id = ?`).get(id);
  logActivity(
    req.user,
    'ADMIN_FOLDER_UPDATED',
    'Document & Folder Manager',
    id,
    `Updated folder "${existing.name}" → "${nextName}"`
  );
  res.json({ folder: updated });
});

// ================= DELETE FOLDER (EMPTY OR CONFIRMED NON-EMPTY) =================

documentFoldersRouter.delete('/document-folders/:id', (req: AuthedRequest, res: Response) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid folder ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(id) as { id: number; name: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Folder not found' });
    return;
  }

  const descendants = getDescendantFolderIds(id);
  const allFolderIds = [id, ...descendants];
  const placeholders = allFolderIds.map(() => '?').join(',');
  const filesInside = db
    .prepare(
      `SELECT id, file_id FROM admin_folder_files
       WHERE folder_id IN (${placeholders}) AND COALESCE(is_deleted, 0) = 0`
    )
    .all(...allFolderIds) as Array<{ id: number; file_id: string }>;

  const isNonEmpty = descendants.length > 0 || filesInside.length > 0;
  const confirmNonEmpty =
    req.body?.confirm_non_empty === true ||
    req.body?.confirm_non_empty === 'true' ||
    req.query.confirm_non_empty === 'true';

  if (isNonEmpty && !confirmNonEmpty) {
    res.status(409).json({
      error: `Folder "${existing.name}" contains ${filesInside.length} file(s) and ${descendants.length} subfolder(s). Explicit confirmation is required to delete non-empty folders.`,
      requires_confirmation: true,
      file_count: filesInside.length,
      subfolder_count: descendants.length,
    });
    return;
  }

  const reason =
    String(req.body?.reason || req.query.reason || '').trim().slice(0, 300) ||
    (isNonEmpty ? 'Admin confirmed deletion of non-empty folder' : 'Admin deleted empty folder');

  db.transaction(() => {
    db.prepare(
      `UPDATE admin_folders
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?
       WHERE id IN (${placeholders})`
    ).run(req.user!.id, reason, ...allFolderIds);

    if (filesInside.length > 0) {
      db.prepare(
        `UPDATE admin_folder_files
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?
         WHERE folder_id IN (${placeholders}) AND COALESCE(is_deleted, 0) = 0`
      ).run(req.user!.id, reason, ...allFolderIds);

      const fIds = filesInside.map((f) => f.file_id);
      db.prepare(
        `UPDATE files
         SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?
         WHERE id IN (${fIds.map(() => '?').join(',')})`
      ).run(req.user!.id, reason, ...fIds);
    }
  })();

  checkpointDatabase();
  logActivity(
    req.user,
    'ADMIN_FOLDER_DELETED',
    'Document & Folder Manager',
    id,
    `Deleted folder "${existing.name}" (${filesInside.length} file(s), ${descendants.length} subfolder(s)). Reason: ${reason}`
  );
  res.json({
    ok: true,
    deleted_folders: allFolderIds.length,
    deleted_files: filesInside.length,
  });
});

// ================= MULTI-FILE UPLOAD INTO ANY FOLDER =================

documentFoldersRouter.post(
  '/document-folders/:id/files',
  memoryUpload.array('files', 25),
  (req: AuthedRequest, res: Response) => {
    const folderId = Number(req.params.id);
    if (!Number.isInteger(folderId) || folderId <= 0) {
      res.status(400).json({ error: 'Invalid folder ID' });
      return;
    }

    const folder = db
      .prepare(`SELECT id, name FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(folderId) as { id: number; name: string } | undefined;

    if (!folder) {
      res.status(404).json({ error: 'Target folder not found.' });
      return;
    }

    const uploadedFiles = (req.files as Express.Multer.File[] | undefined) || [];
    if (uploadedFiles.length === 0) {
      res.status(400).json({ error: 'Please select at least one file to upload.' });
      return;
    }

    const tags = String(req.body?.tags || '').trim().slice(0, 200);
    const notes = String(req.body?.notes || '').trim().slice(0, 400);
    const created: Array<Record<string, unknown>> = [];
    const errors: Array<{ file: string; error: string }> = [];

    for (const file of uploadedFiles) {
      try {
        const saved = savePrivateFile({
          file,
          module: 'admin_folder_doc',
          uploadedBy: req.user!.id,
          locationLabel: folder.name,
        });
        const ext = path.extname(saved.original_name).toLowerCase();
        const info = db
          .prepare(
            `INSERT INTO admin_folder_files (
              folder_id, file_id, display_name, file_ext, mime_type, size_bytes, tags, notes, uploaded_by, updated_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
          )
          .run(
            folder.id,
            saved.id,
            saved.original_name,
            ext,
            saved.mime_type,
            saved.size_bytes,
            tags,
            notes,
            req.user!.id,
            req.user!.id
          );
        const rec = db
          .prepare(
            `SELECT af.*, u.full_name as uploaded_by_name, u.role as uploaded_by_role
             FROM admin_folder_files af
             LEFT JOIN users u ON u.id = af.uploaded_by
             WHERE af.id = ?`
          )
          .get(info.lastInsertRowid) as Record<string, unknown>;
        created.push(rec);
      } catch (err: unknown) {
        errors.push({
          file: file.originalname,
          error: err instanceof Error ? err.message : 'Upload failed',
        });
      }
    }

    if (created.length === 0) {
      res.status(400).json({
        error: errors[0]?.error || 'No files could be uploaded.',
        errors,
      });
      return;
    }

    checkpointDatabase();
    logActivity(
      req.user,
      'ADMIN_FOLDER_FILES_UPLOADED',
      'Document & Folder Manager',
      folder.id,
      `Uploaded ${created.length} file(s) into folder "${folder.name}"`
    );
    res.status(201).json({
      uploaded: created,
      errors,
    });
  }
);

// ================= RENAME / MOVE / UPDATE FILE METADATA =================

documentFoldersRouter.patch('/document-folders/files/:fileRecordId', (req: AuthedRequest, res: Response) => {
  const fileRecordId = Number(req.params.fileRecordId);
  if (!Number.isInteger(fileRecordId) || fileRecordId <= 0) {
    res.status(400).json({ error: 'Invalid file record ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM admin_folder_files WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(fileRecordId) as
    | { id: number; folder_id: number; file_id: string; display_name: string; file_ext: string; tags: string; notes: string; row_version?: number }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Document file not found' });
    return;
  }

  const expectedVersion = req.body?.expected_version !== undefined ? Number(req.body.expected_version) : null;
  if (expectedVersion !== null && Number.isFinite(expectedVersion) && Number(existing.row_version || 1) !== expectedVersion) {
    res.status(409).json({
      code: 'VERSION_CONFLICT',
      error: 'This document metadata was modified by another session. Reload to get the latest version.',
      current_version: Number(existing.row_version || 1),
    });
    return;
  }

  let nextName =
    req.body?.display_name !== undefined
      ? String(req.body.display_name || '').trim().slice(0, 180)
      : existing.display_name;
  // Preserve original file extension if user omitted it during rename
  const origExt = String(existing.file_ext || path.extname(existing.display_name || '')).toLowerCase();
  if (nextName && origExt && !nextName.toLowerCase().endsWith(origExt)) {
    nextName = `${nextName}${origExt}`;
  }

  const nextFolderId =
    req.body?.folder_id !== undefined ? Number(req.body.folder_id) : existing.folder_id;
  const nextTags =
    req.body?.tags !== undefined ? String(req.body.tags || '').trim().slice(0, 200) : existing.tags;
  const nextNotes =
    req.body?.notes !== undefined ? String(req.body.notes || '').trim().slice(0, 400) : existing.notes;

  if (!nextName) {
    res.status(400).json({ error: 'File name cannot be empty.' });
    return;
  }

  const targetFolder = db
    .prepare(`SELECT id, name FROM admin_folders WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(nextFolderId) as { id: number; name: string } | undefined;
  if (!targetFolder) {
    res.status(404).json({ error: 'Destination folder not found.' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE admin_folder_files
       SET display_name = ?, folder_id = ?, tags = ?, notes = ?, updated_by = ?, updated_at = datetime('now'),
           row_version = COALESCE(row_version, 1) + 1
       WHERE id = ?`
    ).run(nextName, nextFolderId, nextTags, nextNotes, req.user!.id, fileRecordId);

    db.prepare(`UPDATE files SET original_name = ?, location_label = ? WHERE id = ?`).run(
      nextName,
      targetFolder.name,
      existing.file_id
    );
  })();

  checkpointDatabase();
  const updated = db
    .prepare(
      `SELECT af.*, fl.name as folder_name, u.full_name as uploaded_by_name
       FROM admin_folder_files af
       JOIN admin_folders fl ON fl.id = af.folder_id
       LEFT JOIN users u ON u.id = af.uploaded_by
       WHERE af.id = ?`
    )
    .get(fileRecordId);

  logActivity(
    req.user,
    'ADMIN_FOLDER_FILE_UPDATED',
    'Document & Folder Manager',
    fileRecordId,
    `Updated file "${existing.display_name}" → "${nextName}" in folder "${targetFolder.name}"`
  );
  res.json({ file: updated });
});

// ================= REMOVE FILE FROM FOLDER (SOFT DELETE) =================

documentFoldersRouter.delete('/document-folders/files/:fileRecordId', (req: AuthedRequest, res: Response) => {
  const fileRecordId = Number(req.params.fileRecordId);
  if (!Number.isInteger(fileRecordId) || fileRecordId <= 0) {
    res.status(400).json({ error: 'Invalid file record ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM admin_folder_files WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(fileRecordId) as { id: number; file_id: string; display_name: string } | undefined;

  if (!existing) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const reason =
    String(req.body?.reason || req.query.reason || '').trim().slice(0, 300) ||
    'Removed from Document & Folder Manager by Admin';

  const result = softDeletePrivateFile({
    fileId: existing.file_id,
    user: req.user!,
    reason,
  });

  if ('error' in result) {
    // Still mark folder link deleted if file was already archived
    if (result.status !== 410 && result.status !== 404) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    db.prepare(
      `UPDATE admin_folder_files SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ? WHERE id = ?`
    ).run(req.user!.id, reason, fileRecordId);
    checkpointDatabase();
  }

  res.json({ ok: true });
});
