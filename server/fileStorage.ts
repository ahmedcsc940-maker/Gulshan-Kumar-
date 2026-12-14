import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { checkpointDatabase, db, UPLOADS_BACKUP_DIR, UPLOADS_DIR } from './db.ts';
import { canAccessContract, isSupervisorUser, logActivity, type AuthUser } from './auth.ts';

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.csv': 'text/csv',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.txt': 'text/plain',
  '.rtf': 'application/rtf',
  '.zip': 'application/zip',
};

export const ALLOWED_EXTENSIONS: Record<string, string[]> = {
  receipt: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  expense_pdf: ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.csv', '.xls', '.xlsx'],
  bank_statement: ['.pdf', '.xls', '.xlsx', '.csv'],
  hr_document: ['.pdf', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'],
  worker_document: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  selfie_punch: ['.jpg', '.jpeg', '.png', '.webp'],
  measurement: ['.xls', '.xlsx'],
  ra_bill: ['.pdf', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'],
  registration_doc: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  iocl_template: ['.pdf', '.xls', '.xlsx', '.doc', '.docx', '.csv'],
  ration_file: ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.xls', '.xlsx', '.csv'],
  email_attachment: [
    '.pdf',
    '.jpg',
    '.jpeg',
    '.png',
    '.webp',
    '.xls',
    '.xlsx',
    '.csv',
    '.doc',
    '.docx',
    '.ppt',
    '.pptx',
    '.txt',
    '.zip',
  ],
  edited_pdf: ['.pdf'],
  admin_folder_doc: [
    '.pdf',
    '.jpg',
    '.jpeg',
    '.png',
    '.webp',
    '.xls',
    '.xlsx',
    '.csv',
    '.doc',
    '.docx',
    '.txt',
    '.ppt',
    '.pptx',
    '.rtf',
  ],
  material_doc: ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.xls', '.xlsx', '.csv'],
  material_letterhead: ['.pdf', '.jpg', '.jpeg', '.png'],
  material_application_pdf: ['.pdf'],
  accommodation_receipt: ['.pdf', '.jpg', '.jpeg', '.png', '.webp'],
  office_doc: ['.xlsx', '.xls', '.docx', '.doc'],
};

export const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB per file
    files: 25,
  },
});

export interface SavedFileRecord {
  id: string;
  storage_name: string;
  original_name: string;
  mime_type: string;
  size_bytes: number;
  module: string;
  location_id: number | null;
  contract_id: number | null;
  location_label: string;
  work_order_number: string;
  worker_id: number | null;
  uploaded_by: number;
  uploaded_at: string;
  is_deleted: number;
  deleted_by: number | null;
  deleted_at: string | null;
  delete_reason: string;
}

export function sanitizeOriginalFilename(name: string): string {
  return path
    .basename(name || 'upload.bin')
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .slice(0, 180);
}

/**
 * Validates actual file content (magic bytes / headers) against the declared extension
 * so spoofed executables, HTML/SVG scripts, or mismatched payloads cannot be uploaded.
 */
export function validateFileContentMatchesExtension(ext: string, buffer: Buffer): void {
  if (!buffer || buffer.length === 0) {
    throw new Error('Uploaded file is empty (0 bytes) and cannot be saved.');
  }

  // Always block Windows PE (MZ), Linux ELF, Mach-O, and shell shebang binaries regardless of extension
  const isExe =
    (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) || // MZ
    (buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46) || // ELF
    (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21); // #!
  if (isExe) {
    throw new Error('Executable or script files are not permitted.');
  }

  if (ext === '.pdf') {
    if (buffer.length < 5 || buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('Invalid PDF file: file header does not match PDF format.');
    }
    return;
  }

  if (ext === '.jpg' || ext === '.jpeg') {
    if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new Error('Invalid JPEG image: file content does not match JPEG format.');
    }
    return;
  }

  if (ext === '.png') {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    const ok = buffer.length >= 8 && pngSig.every((b, idx) => buffer[idx] === b);
    if (!ok) {
      throw new Error('Invalid PNG image: file content does not match PNG format.');
    }
    return;
  }

  if (ext === '.webp') {
    const ok =
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!ok) {
      throw new Error('Invalid WEBP image: file content does not match WEBP format.');
    }
    return;
  }

  if (ext === '.xlsx' || ext === '.docx' || ext === '.pptx') {
    const isZip =
      buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05);
    if (!isZip) {
      throw new Error(`Invalid ${ext.toUpperCase()} document: file content does not match Office Open XML format.`);
    }
    return;
  }

  if (ext === '.xls' || ext === '.doc' || ext === '.ppt') {
    const isOle =
      buffer.length >= 8 &&
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0;
    const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03;
    if (!isOle && !isZip) {
      throw new Error(`Invalid ${ext.toUpperCase()} document: file header does not match Office format.`);
    }
    return;
  }

  if (ext === '.rtf') {
    if (buffer.length < 5 || !buffer.subarray(0, 16).toString('ascii').trimStart().startsWith('{\\rtf')) {
      throw new Error('Invalid RTF document: file header does not match RTF format.');
    }
    return;
  }

  if (ext === '.csv' || ext === '.txt') {
    const sample = buffer.subarray(0, Math.min(buffer.length, 4096));
    if (sample.includes(0x00)) {
      throw new Error('Invalid text/CSV file: binary content is not permitted.');
    }
    const textSample = sample.toString('utf8');
    if (/<script\b|<!doctype\s+html|<html\b|<svg\b/i.test(textSample)) {
      throw new Error('Active HTML/SVG script content is not permitted in text or CSV uploads.');
    }
  }
}

export function savePrivateFile(params: {
  file: Express.Multer.File;
  module: keyof typeof ALLOWED_EXTENSIONS;
  uploadedBy: number;
  locationId?: number | null;
  contractId?: number | null;
  locationLabel?: string;
  workOrderNumber?: string;
  workerId?: number | null;
}): SavedFileRecord {
  const {
    file,
    module,
    uploadedBy,
    locationId = null,
    contractId = null,
    locationLabel = '',
    workOrderNumber = '',
    workerId = null,
  } = params;
  const safeOriginal = sanitizeOriginalFilename(file.originalname);
  const ext = path.extname(safeOriginal).toLowerCase();
  const allowed = ALLOWED_EXTENSIONS[module];

  if (!allowed || !allowed.includes(ext)) {
    throw new Error(`File type "${ext || 'unknown'}" not permitted. Allowed: ${allowed.join(', ')}`);
  }

  if (!file.buffer || file.buffer.length === 0) {
    throw new Error('Uploaded file is empty (0 bytes) and cannot be saved.');
  }

  validateFileContentMatchesExtension(ext, file.buffer);

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  fs.mkdirSync(UPLOADS_BACKUP_DIR, { recursive: true });

  const fileId = crypto.randomUUID();
  const storageName = `${fileId}${ext}`;
  const targetPath = path.resolve(UPLOADS_DIR, storageName);

  // Strict path confinement check
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    throw new Error('Invalid file storage path');
  }

  fs.writeFileSync(targetPath, file.buffer, { mode: 0o600 });

  // Immediately mirror an immutable backup copy into uploads_backup so no uploaded file is ever lost
  try {
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, storageName);
    if (mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
      fs.writeFileSync(mirrorPath, file.buffer, { mode: 0o600 });
    }
  } catch {
    // Non-fatal if mirror write has transient issue; hourly sweep will mirror it
  }

  // Always use canonical extension-derived MIME type instead of trusting client-supplied Content-Type
  const resolvedMime = MIME_BY_EXT[ext] || 'application/octet-stream';

  db.prepare(
    `INSERT INTO files (id, storage_name, original_name, mime_type, size_bytes, module, location_id, contract_id, location_label, work_order_number, worker_id, uploaded_by, is_deleted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    fileId,
    storageName,
    safeOriginal,
    resolvedMime,
    file.buffer.length,
    module,
    locationId,
    contractId,
    String(locationLabel || '').trim().slice(0, 160),
    String(workOrderNumber || '').trim().slice(0, 160),
    workerId,
    uploadedBy
  );

  checkpointDatabase();
  return db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as SavedFileRecord;
}

export function resolveAuthorizedFile(
  fileId: string,
  user: AuthUser,
  allowDeletedForAdmin = false
): { record: SavedFileRecord; diskPath: string } | { error: string; status: number } {
  const record = db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as SavedFileRecord | undefined;
  if (!record) {
    return { error: 'File not found', status: 404 };
  }

  if (record.is_deleted && !(user.role === 'admin' && allowDeletedForAdmin)) {
    return { error: 'This file has been archived/removed. Contact Administrator for recovery.', status: 410 };
  }

  // Enforce strict RBAC on private file downloads
  if (user.role === 'admin') {
    // Admin has full access
  } else if (record.module === 'admin_folder_doc') {
    return { error: 'Access denied: Admin Document & Folder Manager files are restricted to Administrators.', status: 403 };
  } else if (user.role === 'manager') {
    if (record.module === 'iocl_template' && !record.location_id) {
      // Shared approved IOCL templates are accessible to Staff
    } else if (record.module === 'material_letterhead') {
      // Uploaded company letterheads are reusable by authorized Admin / Managers / Supervisors
    } else if (record.module === 'email_attachment') {
      if (record.uploaded_by !== user.id) {
        const userEmail = (user.email || '').trim().toLowerCase();
        const linkedEmails = db
          .prepare(
            `SELECT sender_id, recipient_emails, cc_emails, recipient_user_ids_json, cc_user_ids_json
             FROM email_logs
             WHERE is_deleted = 0 AND attachments_json LIKE ?`
          )
          .all(`%${record.id}%`) as Array<{
          sender_id: number;
          recipient_emails: string;
          cc_emails: string;
          recipient_user_ids_json: string;
          cc_user_ids_json: string;
        }>;
        const canViewAttachment = linkedEmails.some((row) => {
          if (row.sender_id === user.id) return true;
          const toList = (row.recipient_emails || '').toLowerCase().split(/[,;]+/).map((s) => s.trim());
          const ccList = (row.cc_emails || '').toLowerCase().split(/[,;]+/).map((s) => s.trim());
          if (userEmail && (toList.includes(userEmail) || ccList.includes(userEmail))) return true;
          try {
            const toIds = JSON.parse(row.recipient_user_ids_json || '[]');
            const ccIds = JSON.parse(row.cc_user_ids_json || '[]');
            if (Array.isArray(toIds) && toIds.includes(user.id)) return true;
            if (Array.isArray(ccIds) && ccIds.includes(user.id)) return true;
          } catch {
            // ignore
          }
          return false;
        });
        if (!canViewAttachment) {
          return { error: 'You do not have access to this email attachment', status: 403 };
        }
      }
    } else if (record.worker_id) {
      if (isSupervisorUser(user) && record.module === 'worker_document') {
        return { error: 'Access denied: Supervisors cannot download private worker KYC or bank passbook documents.', status: 403 };
      }
      const worker = db
        .prepare(`SELECT contract_id FROM workers WHERE id = ?`)
        .get(record.worker_id) as { contract_id: number | null } | undefined;
      if (!worker || !canAccessContract(user, worker.contract_id)) {
        return { error: 'You do not have access to this worker document (outside your assigned work orders)', status: 403 };
      }
    } else if (record.module === 'accommodation_receipt') {
      const hasContractAccess = record.contract_id ? canAccessContract(user, record.contract_id) : false;
      let hasLocationOrRoomAccess = false;
      if (!hasContractAccess && record.location_id) {
        const locCheck = db
          .prepare(
            `SELECT 1 as ok FROM work_order_assignments wa
             JOIN contracts c ON c.id = wa.contract_id
             WHERE wa.user_id = ? AND wa.is_active = 1 AND c.is_deleted = 0 AND c.location_id = ?
               AND (wa.end_date = '' OR wa.end_date >= date('now'))
             LIMIT 1`
          )
          .get(user.id, record.location_id);
        const roomCheck = db
          .prepare(
            `SELECT 1 as ok FROM accommodation_room_access ara
             JOIN accommodation_rooms ar ON ar.id = ara.room_id
             WHERE ara.user_id = ? AND ar.is_deleted = 0 AND ar.location_id = ?
             LIMIT 1`
          )
          .get(user.id, record.location_id);
        hasLocationOrRoomAccess = Boolean(locCheck || roomCheck);
      }
      if (!hasContractAccess && !hasLocationOrRoomAccess && record.uploaded_by !== user.id) {
        return { error: 'You do not have access to this accommodation or kitchen receipt', status: 403 };
      }
    } else if (record.module === 'office_doc') {
      const docMeta = db
        .prepare(
          `SELECT d.id, d.location_id, d.contract_id, d.created_by, f.allowed_roles
           FROM office_documents d
           JOIN office_folders f ON f.id = d.folder_id
           WHERE (d.file_id = ? OR EXISTS (SELECT 1 FROM office_document_versions v WHERE v.document_id = d.id AND v.file_id = ?))
             AND d.is_deleted = 0
           LIMIT 1`
        )
        .get(record.id, record.id) as
        | { id: number; location_id: number | null; contract_id: number | null; created_by: number | null; allowed_roles: string }
        | undefined;
      if (!docMeta) {
        if (record.uploaded_by !== user.id) {
          return { error: 'Access denied to this office document', status: 403 };
        }
      } else {
        const rolesList = String(docMeta.allowed_roles || '')
          .toLowerCase()
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const sub = String(user.sub_role || '').toLowerCase();
        const isHr = /\bhr\b/.test(sub);
        const isAccounts = /\baccount/.test(sub);
        const isSup = isSupervisorUser(user);
        const roleAllowed =
          rolesList.includes('manager') ||
          (isHr && rolesList.includes('hr')) ||
          (isAccounts && rolesList.includes('accounts')) ||
          (isSup && rolesList.includes('supervisor'));
        if (!roleAllowed) {
          return { error: 'Access denied: this folder is restricted from your role', status: 403 };
        }
        if (docMeta.contract_id && !canAccessContract(user, docMeta.contract_id)) {
          return { error: 'Access denied: document belongs to a work order outside your assignment', status: 403 };
        }
      }
    } else if (record.contract_id) {
      if (!canAccessContract(user, record.contract_id)) {
        return { error: 'You do not have access to files outside your assigned work orders', status: 403 };
      }
    } else {
      // Legacy files without direct contract_id: resolve via owning work-order record; NEVER grant access by location alone
      const linkedRows = [
        db.prepare(`SELECT contract_id FROM expenses WHERE receipt_file_id = ? AND contract_id IS NOT NULL LIMIT 1`).get(record.id),
        db.prepare(`SELECT contract_id FROM daily_credits WHERE receipt_file_id = ? AND contract_id IS NOT NULL LIMIT 1`).get(record.id),
        db.prepare(`SELECT contract_id FROM ra_bills WHERE file_id = ? AND contract_id IS NOT NULL LIMIT 1`).get(record.id),
        db.prepare(`SELECT contract_id FROM hr_documents WHERE file_id = ? AND contract_id IS NOT NULL LIMIT 1`).get(record.id),
        db.prepare(`SELECT contract_id FROM measurement_files WHERE file_id = ? AND contract_id IS NOT NULL LIMIT 1`).get(record.id),
        db.prepare(`SELECT contract_id FROM ration_files WHERE file_id = ? AND contract_id IS NOT NULL LIMIT 1`).get(record.id),
      ] as Array<{ contract_id: number | null } | undefined>;

      const linkedContractIds = linkedRows
        .map((r) => r?.contract_id)
        .filter((cid): cid is number => typeof cid === 'number' && cid > 0);

      if (linkedContractIds.length > 0) {
        if (!linkedContractIds.some((cid) => canAccessContract(user, cid))) {
          return { error: 'You do not have access to files outside your assigned work orders', status: 403 };
        }
      } else if (record.module === 'bank_statement') {
        const bankContracts = db
          .prepare(
            `SELECT DISTINCT bt.contract_id
             FROM bank_transactions bt
             JOIN bank_uploads bu ON bu.id = bt.upload_id
             WHERE bu.file_id = ? AND bt.contract_id IS NOT NULL`
          )
          .all(record.id) as Array<{ contract_id: number }>;
        if (bankContracts.length > 0) {
          if (!bankContracts.some((r) => canAccessContract(user, r.contract_id))) {
            return { error: 'You do not have access to this bank statement', status: 403 };
          }
        } else if (record.uploaded_by !== user.id) {
          return { error: 'Access denied to this bank statement', status: 403 };
        }
      } else if (record.uploaded_by !== user.id) {
        return { error: 'Access denied to this file', status: 403 };
      }
    }
  } else if (user.role === 'staff') {
    if (!['worker_document', 'selfie_punch'].includes(record.module) || !user.worker_id || record.worker_id !== user.worker_id) {
      return { error: 'Worker accounts can only access their own personal documents and selfie punches', status: 403 };
    }
  }

  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  const diskPath = path.resolve(UPLOADS_DIR, record.storage_name);
  if (!diskPath.startsWith(UPLOADS_DIR + path.sep)) {
    return { error: 'Invalid file storage path', status: 400 };
  }
  if (!fs.existsSync(diskPath)) {
    // Auto-heal from immutable uploads_backup vault if main copy is ever missing
    const backupPath = path.resolve(UPLOADS_BACKUP_DIR, path.basename(record.storage_name));
    if (backupPath.startsWith(UPLOADS_BACKUP_DIR + path.sep) && fs.existsSync(backupPath)) {
      try {
        fs.copyFileSync(backupPath, diskPath);
      } catch {
        // fall through to 404
      }
    }
  }
  if (!fs.existsSync(diskPath)) {
    return { error: 'File content missing from private storage', status: 404 };
  }

  return { record, diskPath };
}

export function softDeletePrivateFile(params: {
  fileId: string;
  user: AuthUser;
  reason: string;
}): { ok: true } | { error: string; status: number } {
  const { fileId, user, reason } = params;

  // Strict Data Protection Policy: No file can be deleted without explicit Admin permission
  if (user.role !== 'admin') {
    return {
      error: 'Permission denied: Only Admin can delete files. No file or record can be deleted without Admin permission.',
      status: 403,
    };
  }

  const cleanReason = String(reason || '').trim();
  if (cleanReason.length < 3) {
    return { error: 'A brief deletion reason (at least 3 characters) is required for audit compliance', status: 400 };
  }

  const authCheck = resolveAuthorizedFile(fileId, user, false);
  if ('error' in authCheck) {
    return authCheck;
  }

  const { record } = authCheck;

  db.transaction(() => {
    db.prepare(
      `UPDATE files SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ? WHERE id = ?`
    ).run(user.id, cleanReason, fileId);

    // Sync soft-delete flags on pure document attachments ONLY — NEVER hide imported bank_uploads/transactions or expenses!
    db.prepare(`UPDATE hr_documents SET is_deleted = 1 WHERE file_id = ?`).run(fileId);
    db.prepare(`UPDATE worker_documents SET is_deleted = 1 WHERE file_id = ?`).run(fileId);
    db.prepare(`UPDATE measurement_files SET is_deleted = 1 WHERE file_id = ?`).run(fileId);
    db.prepare(`UPDATE ration_files SET is_deleted = 1 WHERE file_id = ?`).run(fileId);
    try {
      db.prepare(`UPDATE admin_folder_files SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ? WHERE file_id = ?`).run(user.id, cleanReason, fileId);
    } catch {
      // ignore if table not yet initialized
    }
    try {
      db.prepare(`UPDATE office_documents SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ? WHERE file_id = ?`).run(user.id, cleanReason, fileId);
    } catch {
      // ignore if table not yet initialized
    }
  })();

  checkpointDatabase();
  logActivity(
    user,
    'FILE_SOFT_DELETED',
    'Files',
    fileId,
    `Soft-deleted ${record.original_name} (${record.module}). Reason: ${cleanReason}`
  );
  return { ok: true };
}

export function recoverPrivateFile(fileId: string, adminUser: AuthUser): { ok: true } | { error: string; status: number } {
  const record = db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as SavedFileRecord | undefined;
  if (!record) {
    return { error: 'File record not found', status: 404 };
  }

  db.transaction(() => {
    db.prepare(`UPDATE files SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, delete_reason = '' WHERE id = ?`).run(
      fileId
    );
    db.prepare(`UPDATE hr_documents SET is_deleted = 0 WHERE file_id = ?`).run(fileId);
    db.prepare(`UPDATE worker_documents SET is_deleted = 0 WHERE file_id = ?`).run(fileId);
    db.prepare(`UPDATE measurement_files SET is_deleted = 0 WHERE file_id = ?`).run(fileId);
    db.prepare(`UPDATE ration_files SET is_deleted = 0 WHERE file_id = ?`).run(fileId);
    try {
      db.prepare(`UPDATE admin_folder_files SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, delete_reason = '' WHERE file_id = ?`).run(fileId);
    } catch {
      // ignore
    }
    try {
      db.prepare(`UPDATE office_documents SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, delete_reason = '' WHERE file_id = ?`).run(fileId);
    } catch {
      // ignore
    }
  })();

  logActivity(adminUser, 'FILE_RECOVERED', 'Files', fileId, `Admin recovered archived file ${record.original_name}`);
  return { ok: true };
}

export function isPdfBuffer(buf: Buffer | undefined): boolean {
  if (!buf || buf.length < 5) return false;
  return buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

/**
 * Safely saves an edited PDF revision for an existing file record:
 * - Never overwrites or deletes the original PDF bytes on disk.
 * - Preserves a recoverable archived snapshot of the previous version in `files`.
 * - Atomically points the active file record to the newly written edited PDF.
 */
export function saveEditedPdfRevision(params: {
  fileId: string;
  file: Express.Multer.File;
  user: AuthUser;
  note?: string;
}): { record: SavedFileRecord; archivedPreviousId: string } | { error: string; status: number } {
  const { fileId, file, user, note = '' } = params;
  if (!isPdfBuffer(file.buffer)) {
    return { error: 'Uploaded file is not a valid PDF document', status: 400 };
  }

  const authCheck = resolveAuthorizedFile(fileId, user, false);
  if ('error' in authCheck) {
    return authCheck;
  }

  const { record } = authCheck;
  const isPdf =
    record.mime_type === 'application/pdf' || record.original_name.toLowerCase().endsWith('.pdf');
  if (!isPdf) {
    return { error: 'Only PDF documents can be revised in the PDF Editor', status: 400 };
  }

  if (user.role === 'staff' && record.uploaded_by !== user.id) {
    return { error: 'You can only save revisions for PDF documents you uploaded yourself', status: 403 };
  }

  const newStorageId = crypto.randomUUID();
  const newStorageName = `${newStorageId}.pdf`;
  const targetPath = path.resolve(UPLOADS_DIR, newStorageName);
  if (!targetPath.startsWith(UPLOADS_DIR + path.sep)) {
    return { error: 'Invalid file storage path', status: 400 };
  }

  fs.writeFileSync(targetPath, file.buffer, { mode: 0o600 });
  try {
    const mirrorPath = path.resolve(UPLOADS_BACKUP_DIR, newStorageName);
    if (mirrorPath.startsWith(UPLOADS_BACKUP_DIR + path.sep)) {
      fs.writeFileSync(mirrorPath, file.buffer, { mode: 0o600 });
    }
  } catch {
    // Non-fatal
  }

  const archivedPreviousId = crypto.randomUUID();
  const safeNewName = sanitizeOriginalFilename(
    file.originalname && file.originalname.toLowerCase().endsWith('.pdf')
      ? file.originalname
      : record.original_name
  );
  const cleanNote = String(note || '').trim().slice(0, 200);
  const archiveReason = cleanNote
    ? `Previous PDF version preserved before edit: ${cleanNote}`
    : `Previous PDF version preserved before edit by ${user.full_name}`;

  const updatedRecord = db.transaction(() => {
    // Preserve previous original file safely in Archived Files vault
    db.prepare(
      `INSERT INTO files
       (id, storage_name, original_name, mime_type, size_bytes, module, location_id, worker_id, uploaded_by, uploaded_at, is_deleted, deleted_by, deleted_at, delete_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, datetime('now'), ?)`
    ).run(
      archivedPreviousId,
      record.storage_name,
      `[Original Before Edit] ${record.original_name}`,
      record.mime_type || 'application/pdf',
      record.size_bytes,
      record.module,
      record.location_id,
      record.worker_id,
      record.uploaded_by,
      record.uploaded_at,
      user.id,
      archiveReason
    );

    // Point active file ID to the newly written edited PDF file
    db.prepare(
      `UPDATE files
       SET storage_name = ?,
           original_name = ?,
           mime_type = 'application/pdf',
           size_bytes = ?
       WHERE id = ?`
    ).run(newStorageName, safeNewName, file.size, fileId);

    return db.prepare(`SELECT * FROM files WHERE id = ?`).get(fileId) as SavedFileRecord;
  })();

  logActivity(
    user,
    'PDF_EDITED_REVISION',
    'PDF Editor',
    fileId,
    `Saved edited PDF revision for ${safeNewName} (original version preserved as archive #${archivedPreviousId.slice(0, 8)})${cleanNote ? ` — ${cleanNote}` : ''}`
  );

  return { record: updatedRecord, archivedPreviousId };
}

