import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessContract,
  hasGranularPermission,
  isSupervisorUser,
  logActivity,
  requireAuth,
  requireRole,
  resolveContractLocationId,
  type AuthUser,
  type AuthedRequest,
} from '../auth.ts';
import {
  memoryUpload,
  resolveAuthorizedFile,
  sanitizeOriginalFilename,
  savePrivateFile,
} from '../fileStorage.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';
import {
  buildExpenseFingerprint,
  EXPENSE_CATEGORIES,
  type ExpenseCategory,
} from '../expenseExtractor.ts';
import {
  buildDocxBuffer,
  buildExcelBuffer,
  createBlankSheet,
  createBlankWordData,
  parseExcelBuffer,
  parseWordBuffer,
  sanitizeWordHtml,
  type SpreadsheetWorkbookData,
  type WordDocumentData,
} from '../officeDocProcessor.ts';

export const officeDocumentsRouter = Router();

interface OfficeFolderRow {
  id: number;
  name: string;
  parent_id: number | null;
  location_id: number | null;
  contract_id: number | null;
  allowed_roles: string;
  description: string;
  is_default: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  is_deleted: number;
}

interface OfficeDocumentRow {
  id: number;
  folder_id: number;
  file_id: string;
  display_name: string;
  doc_type: 'excel' | 'word';
  file_ext: string;
  category: string;
  description: string;
  location_id: number | null;
  contract_id: number | null;
  current_version: number;
  size_bytes: number;
  last_edited_by: number | null;
  last_edited_at: string;
  last_expense_import_at: string | null;
  last_expense_import_version: number | null;
  last_expense_import_count: number;
  compatibility_warnings_json: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  is_deleted: number;
}

function getUserRoleTokens(user: AuthUser): Set<string> {
  const tokens = new Set<string>();
  if (user.role === 'admin') {
    tokens.add('admin');
    tokens.add('hr');
    tokens.add('accounts');
    tokens.add('manager');
    tokens.add('supervisor');
    return tokens;
  }
  if (user.role === 'manager') {
    const sub = String(user.sub_role || '').toLowerCase();
    if (/\bhr\b/.test(sub)) tokens.add('hr');
    if (/\baccount/.test(sub)) tokens.add('accounts');
    if (isSupervisorUser(user)) {
      tokens.add('supervisor');
    } else {
      tokens.add('manager');
    }
  }
  return tokens;
}

function canAccessOfficeFolder(user: AuthUser, folder: Pick<OfficeFolderRow, 'allowed_roles' | 'contract_id'>): boolean {
  if (user.role === 'admin') return true;
  if (user.role !== 'manager') return false;
  if (
    user.use_custom_permissions === 1 &&
    !hasGranularPermission(user, 'documents_view') &&
    !hasGranularPermission(user, 'expenses_view')
  ) {
    return false;
  }
  const allowed = String(folder.allowed_roles || '')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const userTokens = getUserRoleTokens(user);
  const roleMatches = allowed.some((r) => userTokens.has(r));
  if (!roleMatches) return false;
  if (folder.contract_id && !canAccessContract(user, folder.contract_id)) return false;
  return true;
}

function canEditOfficeDoc(
  user: AuthUser,
  doc: Pick<OfficeDocumentRow, 'contract_id'>,
  folder: Pick<OfficeFolderRow, 'allowed_roles' | 'contract_id'>
): boolean {
  if (user.role === 'admin') return true;
  if (!canAccessOfficeFolder(user, folder)) return false;
  if (doc.contract_id && !canAccessContract(user, doc.contract_id)) return false;
  if (
    user.use_custom_permissions === 1 &&
    !hasGranularPermission(user, 'documents_upload') &&
    !hasGranularPermission(user, 'expenses_add') &&
    !hasGranularPermission(user, 'expenses_edit')
  ) {
    return false;
  }
  return true;
}

function ensureDefaultFoldersExist(): void {
  const existing = db.prepare(`SELECT COUNT(*) as c FROM office_folders WHERE is_deleted = 0`).get() as { c: number };
  if ((existing?.c || 0) === 0) {
    const defaults = [
      { name: 'Site Expense Workbooks', allowed_roles: 'admin,hr,accounts,manager', description: 'Editable site expense Excel registers linked with Smart Site Expense Automation' },
      { name: 'HR & Payroll Sheets', allowed_roles: 'admin,hr', description: 'Muster rolls, Aadhaar/PAN/UAN registers, salary sheets, and HR letters' },
      { name: 'Contracts & Work Orders', allowed_roles: 'admin,hr,accounts,manager', description: 'IOCL work order letters, scope sheets, and official correspondence' },
      { name: 'Measurement & Billing Sheets', allowed_roles: 'admin,accounts,manager', description: 'Measurement books, RA bill working sheets, and reconciliation registers' },
      { name: 'Company Templates & Letters', allowed_roles: 'admin,hr,accounts,manager', description: 'Standardized Word templates, letters, and operational forms' },
      { name: 'Admin Confidential', allowed_roles: 'admin', description: 'Restricted Admin-only financial and compliance workbooks' },
    ];
    const stmt = db.prepare(
      `INSERT INTO office_folders (name, allowed_roles, description, is_default) VALUES (?, ?, ?, 1)`
    );
    for (const f of defaults) {
      stmt.run(f.name, f.allowed_roles, f.description);
    }
  }
}

function loadAuthorizedDoc(docId: number, user: AuthUser): { doc: OfficeDocumentRow; folder: OfficeFolderRow } | { error: string; status: number } {
  const doc = db
    .prepare(`SELECT * FROM office_documents WHERE id = ? AND is_deleted = 0`)
    .get(docId) as OfficeDocumentRow | undefined;
  if (!doc) {
    return { error: 'Document not found', status: 404 };
  }
  const folder = db
    .prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`)
    .get(doc.folder_id) as OfficeFolderRow | undefined;
  if (!folder) {
    return { error: 'Document folder not found', status: 404 };
  }
  if (!canAccessOfficeFolder(user, folder)) {
    return { error: 'Access denied: you do not have permission to access this folder or document', status: 403 };
  }
  if (user.role !== 'admin' && doc.contract_id && !canAccessContract(user, doc.contract_id)) {
    return { error: 'Access denied: this document belongs to a work order outside your assignment', status: 403 };
  }
  return { doc, folder };
}

function makeFakeMulterFile(buffer: Buffer, originalname: string, mimetype: string): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname,
    encoding: '7bit',
    mimetype,
    size: buffer.length,
    buffer,
    destination: '',
    filename: originalname,
    path: '',
    stream: null as unknown as Express.Multer.File['stream'],
  };
}

function generateNextVoucherNumber(): string {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const prefix = `VCH-${today}-`;
  const row = db
    .prepare(`SELECT voucher_number FROM expenses WHERE voucher_number LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}%`) as { voucher_number?: string } | undefined;
  let seq = 1;
  if (row?.voucher_number) {
    const tail = Number(row.voucher_number.slice(prefix.length));
    if (Number.isFinite(tail) && tail >= 1) seq = tail + 1;
  }
  return `${prefix}${String(seq).padStart(3, '0')}`;
}

// ============================================================================
// 1. LIBRARY LISTING & FOLDER MANAGEMENT
// ============================================================================

officeDocumentsRouter.get(
  '/office-docs/library',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    ensureDefaultFoldersExist();
    const user = req.user!;
    const folderIdFilter = req.query.folder_id ? Number(req.query.folder_id) : null;
    const docTypeFilter = String(req.query.doc_type || '').trim().toLowerCase();
    const categoryFilter = String(req.query.category || '').trim();
    const locationFilter = req.query.location_id ? Number(req.query.location_id) : null;
    const search = String(req.query.search || '').trim().toLowerCase();
    const sort = String(req.query.sort || 'updated_desc').trim();

    const allFolders = db
      .prepare(
        `SELECT f.*, l.name as location_name, c.work_order_number
         FROM office_folders f
         LEFT JOIN locations l ON l.id = f.location_id
         LEFT JOIN contracts c ON c.id = f.contract_id
         WHERE f.is_deleted = 0
         ORDER BY f.is_default DESC, f.name ASC`
      )
      .all() as Array<OfficeFolderRow & { location_name: string | null; work_order_number: string | null }>;

    const visibleFolders = allFolders.filter((f) => canAccessOfficeFolder(user, f));
    const visibleFolderIds = new Set(visibleFolders.map((f) => f.id));

    const orderSql =
      sort === 'updated_asc'
        ? 'd.last_edited_at ASC'
        : sort === 'name_asc'
        ? 'LOWER(d.display_name) ASC'
        : sort === 'name_desc'
        ? 'LOWER(d.display_name) DESC'
        : sort === 'created_desc'
        ? 'd.created_at DESC'
        : 'd.last_edited_at DESC, d.id DESC';

    const rawDocs = db
      .prepare(
        `SELECT d.*,
                f.name as folder_name,
                f.allowed_roles as folder_allowed_roles,
                f.contract_id as folder_contract_id,
                l.name as location_name,
                c.work_order_number,
                u1.full_name as uploaded_by_name,
                u2.full_name as last_edited_by_name
         FROM office_documents d
         JOIN office_folders f ON f.id = d.folder_id
         LEFT JOIN locations l ON l.id = d.location_id
         LEFT JOIN contracts c ON c.id = d.contract_id
         LEFT JOIN users u1 ON u1.id = d.created_by
         LEFT JOIN users u2 ON u2.id = d.last_edited_by
         WHERE d.is_deleted = 0 AND f.is_deleted = 0
         ORDER BY ${orderSql}`
      )
      .all() as Array<
      OfficeDocumentRow & {
        folder_name: string;
        folder_allowed_roles: string;
        folder_contract_id: number | null;
        location_name: string | null;
        work_order_number: string | null;
        uploaded_by_name: string | null;
        last_edited_by_name: string | null;
      }
    >;

    const folderDocCounts = new Map<number, number>();
    const filteredDocs = [];
    for (const d of rawDocs) {
      if (!visibleFolderIds.has(d.folder_id)) continue;
      if (user.role !== 'admin' && d.contract_id && !canAccessContract(user, d.contract_id)) continue;

      folderDocCounts.set(d.folder_id, (folderDocCounts.get(d.folder_id) || 0) + 1);

      if (folderIdFilter && d.folder_id !== folderIdFilter) continue;
      if ((docTypeFilter === 'excel' || docTypeFilter === 'word') && d.doc_type !== docTypeFilter) continue;
      if (categoryFilter && d.category.toLowerCase() !== categoryFilter.toLowerCase()) continue;
      if (locationFilter && d.location_id !== locationFilter) continue;
      if (search) {
        const hay = `${d.display_name} ${d.category} ${d.description} ${d.folder_name} ${d.location_name || ''} ${d.uploaded_by_name || ''} ${d.last_edited_by_name || ''}`.toLowerCase();
        if (!hay.includes(search)) continue;
      }

      let warnings: string[] = [];
      try {
        warnings = JSON.parse(d.compatibility_warnings_json || '[]');
      } catch {
        warnings = [];
      }

      filteredDocs.push({
        ...d,
        compatibility_warnings: warnings,
        can_edit: canEditOfficeDoc(user, d, {
          allowed_roles: d.folder_allowed_roles,
          contract_id: d.folder_contract_id,
        }),
      });
    }

    const foldersWithCounts = visibleFolders.map((f) => ({
      ...f,
      doc_count: folderDocCounts.get(f.id) || 0,
    }));

    const locations = db
      .prepare(`SELECT id, name FROM locations WHERE is_deleted = 0 ORDER BY name ASC`)
      .all();
    const contracts = db
      .prepare(`SELECT id, location_id, work_order_number, client_name FROM contracts WHERE is_deleted = 0 ORDER BY id DESC`)
      .all();

    res.json({
      folders: foldersWithCounts,
      documents: filteredDocs,
      locations,
      contracts,
      categories: [
        'Site Expenses',
        'HR & Payroll',
        'Work Order & Contract',
        'Measurement & Billing',
        'Official Letter',
        'Compliance & IOCL',
        'Inventory & Material',
        'General',
      ],
    });
  }
);

officeDocumentsRouter.post(
  '/office-docs/folders',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const name = String(req.body?.name || '').trim().slice(0, 100);
    const description = String(req.body?.description || '').trim().slice(0, 300);
    const locationId = req.body?.location_id ? Number(req.body.location_id) : null;
    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let allowedRoles = String(req.body?.allowed_roles || 'admin,hr,accounts,manager')
      .toLowerCase()
      .split(',')
      .map((s) => s.trim())
      .filter((s) => ['admin', 'hr', 'accounts', 'manager', 'supervisor'].includes(s));

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Folder name must be at least 2 characters' });
      return;
    }
    if (user.role !== 'admin') {
      if (user.use_custom_permissions === 1 && !hasGranularPermission(user, 'folders_manage') && !hasGranularPermission(user, 'documents_upload')) {
        res.status(403).json({ error: 'You do not have permission to create folders' });
        return;
      }
      if (contractId && !canAccessContract(user, contractId)) {
        res.status(403).json({ error: 'Selected work order is outside your assignment' });
        return;
      }
      // Ensure creator can access the folder they create
      const myTokens = Array.from(getUserRoleTokens(user));
      for (const t of myTokens) {
        if (!allowedRoles.includes(t)) allowedRoles.push(t);
      }
    }
    if (!allowedRoles.includes('admin')) allowedRoles.unshift('admin');

    const resolvedLoc = contractId && !locationId ? resolveContractLocationId(contractId) : locationId;

    const officeFolderMatches = findTableDuplicates({
      table: 'office_folders',
      column: 'name',
      value: name,
      selectCols: ['description'],
      formatDetails: (r) => String(r.description || ''),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Online Documents',
        entityLabel: 'Online Document Folder',
        fieldLabel: 'Folder Name',
        attemptedValue: name,
        matches: officeFolderMatches,
      })
    ) {
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO office_folders (name, location_id, contract_id, allowed_roles, description, is_default, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
      )
      .run(name, resolvedLoc, contractId, allowedRoles.join(','), description, user.id, user.id);

    checkpointDatabase();
    logActivity(user, 'OFFICE_FOLDER_CREATED', 'Online Documents', info.lastInsertRowid, `Created folder "${name}"`);
    const created = db.prepare(`SELECT * FROM office_folders WHERE id = ?`).get(info.lastInsertRowid);
    res.status(201).json({ folder: created });
  }
);

officeDocumentsRouter.patch(
  '/office-docs/folders/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const folderId = Number(req.params.id);
    const folder = db
      .prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`)
      .get(folderId) as OfficeFolderRow | undefined;
    if (!folder) {
      res.status(404).json({ error: 'Folder not found' });
      return;
    }
    if (user.role !== 'admin' && folder.created_by !== user.id) {
      res.status(403).json({ error: 'Only Admin or the folder creator can modify folder settings' });
      return;
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 100) : folder.name;
    const description = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 300) : folder.description;
    let allowedRolesStr = folder.allowed_roles;
    if (user.role === 'admin' && req.body?.allowed_roles !== undefined) {
      const roles = String(req.body.allowed_roles)
        .toLowerCase()
        .split(',')
        .map((s) => s.trim())
        .filter((s) => ['admin', 'hr', 'accounts', 'manager', 'supervisor'].includes(s));
      if (!roles.includes('admin')) roles.unshift('admin');
      allowedRolesStr = roles.join(',');
    }
    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Folder name must be at least 2 characters' });
      return;
    }

    const editOfficeFolderMatches = findTableDuplicates({
      table: 'office_folders',
      column: 'name',
      value: name,
      excludeId: folderId,
      selectCols: ['description'],
      formatDetails: (r) => String(r.description || ''),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Online Documents',
        entityLabel: 'Online Document Folder',
        fieldLabel: 'Folder Name',
        attemptedValue: name,
        matches: editOfficeFolderMatches,
      })
    ) {
      return;
    }

    db.prepare(
      `UPDATE office_folders SET name = ?, description = ?, allowed_roles = ?, updated_by = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(name, description, allowedRolesStr, user.id, folderId);

    checkpointDatabase();
    logActivity(user, 'OFFICE_FOLDER_UPDATED', 'Online Documents', folderId, `Updated folder "${name}"`);
    res.json({ folder: db.prepare(`SELECT * FROM office_folders WHERE id = ?`).get(folderId) });
  }
);

officeDocumentsRouter.delete(
  '/office-docs/folders/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const folderId = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'Deletion reason (at least 3 characters) is required for audit compliance' });
      return;
    }
    const folder = db
      .prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`)
      .get(folderId) as OfficeFolderRow | undefined;
    if (!folder) {
      res.status(404).json({ error: 'Folder not found' });
      return;
    }
    const activeCount = (
      db.prepare(`SELECT COUNT(*) as c FROM office_documents WHERE folder_id = ? AND is_deleted = 0`).get(folderId) as { c: number }
    ).c;
    if (activeCount > 0) {
      res.status(400).json({ error: `Folder still contains ${activeCount} active document(s). Move or archive them first.` });
      return;
    }
    db.prepare(
      `UPDATE office_folders SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ? WHERE id = ?`
    ).run(user.id, reason, folderId);
    checkpointDatabase();
    logActivity(user, 'OFFICE_FOLDER_DELETED', 'Online Documents', folderId, `Archived folder "${folder.name}". Reason: ${reason}`);
    res.json({ ok: true });
  }
);

// ============================================================================
// 2. UPLOAD, CREATE NEW & IMPORT EXISTING FILE INTO ONLINE WORKSPACE
// ============================================================================

officeDocumentsRouter.post(
  '/office-docs/upload',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('file'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    if (!req.file) {
      res.status(400).json({ error: 'Please select an Excel (.xlsx, .xls) or Word (.docx, .doc) file to upload' });
      return;
    }
    ensureDefaultFoldersExist();

    const ext = path.extname(req.file.originalname || '').toLowerCase();
    if (!['.xlsx', '.xls', '.docx', '.doc'].includes(ext)) {
      res.status(400).json({ error: 'Only Excel (.xlsx, .xls) and Word (.docx, .doc) files are supported' });
      return;
    }
    const docType: 'excel' | 'word' = ext === '.xlsx' || ext === '.xls' ? 'excel' : 'word';

    const folderId = Number(req.body?.folder_id);
    const folder = (
      folderId
        ? db.prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`).get(folderId)
        : db.prepare(`SELECT * FROM office_folders WHERE is_deleted = 0 ORDER BY id ASC LIMIT 1`).get()
    ) as OfficeFolderRow | undefined;

    if (!folder) {
      res.status(404).json({ error: 'Target folder not found' });
      return;
    }
    if (!canAccessOfficeFolder(user, folder)) {
      res.status(403).json({ error: 'You do not have permission to upload into this folder' });
      return;
    }
    if (user.role !== 'admin' && user.use_custom_permissions === 1 && !hasGranularPermission(user, 'documents_upload') && !hasGranularPermission(user, 'expenses_add')) {
      res.status(403).json({ error: 'Your account does not have document upload permission' });
      return;
    }

    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : folder.contract_id;
    let locationId = req.body?.location_id ? Number(req.body.location_id) : folder.location_id;
    if (user.role !== 'admin' && contractId && !canAccessContract(user, contractId)) {
      res.status(403).json({ error: 'Selected work order is outside your assignment' });
      return;
    }
    if (contractId && !locationId) {
      locationId = resolveContractLocationId(contractId);
    }

    const displayName =
      String(req.body?.display_name || '').trim().slice(0, 160) ||
      sanitizeOriginalFilename(req.file.originalname).replace(/\.(xlsx|xls|docx|doc)$/i, '');
    const category = String(req.body?.category || (docType === 'excel' ? 'Site Expenses' : 'General')).trim().slice(0, 60) || 'General';
    const description = String(req.body?.description || '').trim().slice(0, 500);

    try {
      // Parse once to validate structure and capture compatibility warnings
      let warnings: string[] = [];
      if (docType === 'excel') {
        const parsed = await parseExcelBuffer(req.file.buffer, ext);
        warnings = parsed.warnings;
      } else {
        const parsed = await parseWordBuffer(req.file.buffer, ext);
        warnings = parsed.warnings;
      }

      const savedFile = savePrivateFile({
        file: req.file,
        module: 'office_doc',
        uploadedBy: user.id,
        locationId,
        contractId,
      });

      const docId = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO office_documents (
              folder_id, file_id, display_name, doc_type, file_ext, category, description,
              location_id, contract_id, current_version, size_bytes,
              last_edited_by, last_edited_at, compatibility_warnings_json, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, datetime('now'), ?, ?)`
          )
          .run(
            folder.id,
            savedFile.id,
            displayName,
            docType,
            ext,
            category,
            description,
            locationId,
            contractId,
            savedFile.size_bytes,
            user.id,
            JSON.stringify(warnings),
            user.id
          );
        const newId = Number(info.lastInsertRowid);
        db.prepare(
          `INSERT INTO office_document_versions (document_id, version_number, file_id, file_ext, size_bytes, change_note, created_by)
           VALUES (?, 1, ?, ?, ?, ?, ?)`
        ).run(newId, savedFile.id, ext, savedFile.size_bytes, 'Initial upload', user.id);
        return newId;
      })();

      checkpointDatabase();
      logActivity(
        user,
        'OFFICE_DOC_UPLOADED',
        'Online Documents',
        docId,
        `Uploaded ${docType.toUpperCase()} document "${displayName}${ext}" into folder "${folder.name}"`
      );

      const created = db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(docId);
      res.status(201).json({ document: created, warnings });
    } catch (err: unknown) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to validate and upload office document',
      });
    }
  }
);

officeDocumentsRouter.post(
  '/office-docs/create',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    ensureDefaultFoldersExist();

    const docType = req.body?.doc_type === 'word' ? 'word' : 'excel';
    const template = String(req.body?.template || 'blank').trim();
    const displayName = String(req.body?.display_name || '').trim().slice(0, 160);
    if (!displayName || displayName.length < 2) {
      res.status(400).json({ error: 'Document name must be at least 2 characters' });
      return;
    }
    const folderId = Number(req.body?.folder_id);
    const folder = (
      folderId
        ? db.prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`).get(folderId)
        : db.prepare(`SELECT * FROM office_folders WHERE is_deleted = 0 ORDER BY id ASC LIMIT 1`).get()
    ) as OfficeFolderRow | undefined;

    if (!folder || !canAccessOfficeFolder(user, folder)) {
      res.status(403).json({ error: 'Access denied to selected folder' });
      return;
    }

    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : folder.contract_id;
    let locationId = req.body?.location_id ? Number(req.body.location_id) : folder.location_id;
    if (user.role !== 'admin' && contractId && !canAccessContract(user, contractId)) {
      res.status(403).json({ error: 'Selected work order is outside your assignment' });
      return;
    }
    if (contractId && !locationId) locationId = resolveContractLocationId(contractId);

    const category = String(req.body?.category || (template === 'site_expense_register' ? 'Site Expenses' : 'General')).trim().slice(0, 60);
    const description = String(req.body?.description || '').trim().slice(0, 500);

    const docDupMatches = findTableDuplicates({
      table: 'office_documents',
      column: 'display_name',
      value: displayName,
      extraWhere: [{ sql: 'folder_id = ?', params: [folder.id] }],
      selectCols: ['doc_type', 'category'],
      formatDetails: (r) => [String(r.doc_type || '').toUpperCase(), String(r.category || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Online Documents',
        entityLabel: 'Online Document',
        fieldLabel: 'Document Name',
        attemptedValue: displayName,
        matches: docDupMatches,
      })
    ) {
      return;
    }

    try {
      let buffer: Buffer;
      let ext: '.xlsx' | '.docx';
      let mime: string;

      if (docType === 'excel') {
        ext = '.xlsx';
        mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        const sheet = createBlankSheet(template === 'site_expense_register' ? 'Site Expenses' : 'Sheet1');
        if (template === 'site_expense_register') {
          const headers = ['Date', 'Category', 'Vendor / Party', 'Description', 'Amount', 'Payment Mode', 'Voucher No'];
          headers.forEach((h, idx) => {
            const addr = `${String.fromCharCode(65 + idx)}1`;
            sheet.cells[addr] = {
              value: h,
              dataType: 'text',
              style: { bold: true, bgColor: '#1E3A5F', color: '#FFFFFF', align: 'center', border: true },
            };
            sheet.colWidths[idx + 1] = idx === 3 ? 240 : idx === 2 ? 160 : 120;
          });
          sheet.freeze = { row: 1, col: 0 };
          sheet.cells['A2'] = { value: new Date().toISOString().slice(0, 10), dataType: 'date', style: { numFmt: 'yyyy-mm-dd', border: true } };
          sheet.cells['B2'] = { value: 'Fuel', dataType: 'text', style: { border: true } };
          sheet.cells['C2'] = { value: 'Sample Fuel Pump', dataType: 'text', style: { border: true } };
          sheet.cells['D2'] = { value: 'Diesel for site generator', dataType: 'text', style: { border: true } };
          sheet.cells['E2'] = { value: 2500, dataType: 'number', style: { numFmt: '#,##0.00', align: 'right', border: true } };
          sheet.cells['F2'] = { value: 'Bank Transfer', dataType: 'text', style: { border: true } };
          sheet.cells['G2'] = { value: 'VCH-001', dataType: 'text', style: { numFmt: '@', border: true } };
          sheet.cells['D3'] = { value: 'Total', dataType: 'text', style: { bold: true, align: 'right' } };
          sheet.cells['E3'] = { value: 2500, formula: 'SUM(E2:E2)', dataType: 'formula', style: { bold: true, numFmt: '#,##0.00', align: 'right', bgColor: '#FEF3C7', border: true } };
        }
        buffer = await buildExcelBuffer({ sheets: [sheet], warnings: [], sourceFormat: '.xlsx' });
      } else {
        ext = '.docx';
        mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        const wordData = createBlankWordData(displayName);
        if (template === 'official_letter') {
          wordData.html = `
            <h1 style="text-align: center">M/s Gulshan Kumar</h1>
            <p style="text-align: center"><strong>Industrial Painting, Scaffolding &amp; Maintenance Contractor</strong></p>
            <p><strong>Date:</strong> ${new Date().toISOString().slice(0, 10)}</p>
            <p><strong>Ref No:</strong> GK/WO/2026/001</p>
            <p>To,<br />The Engineer-in-Charge,<br />Indian Oil Corporation Limited</p>
            <h2>Subject: ${displayName}</h2>
            <p>Respected Sir,</p>
            <p>With reference to the above subject, we hereby submit the required details for your kind perusal and necessary approval.</p>
            <p>Thanking you,<br /><strong>For M/s Gulshan Kumar</strong></p>
          `;
        }
        buffer = await buildDocxBuffer(wordData);
      }

      const fileName = `${sanitizeOriginalFilename(displayName)}${ext}`;
      const savedFile = savePrivateFile({
        file: makeFakeMulterFile(buffer, fileName, mime),
        module: 'office_doc',
        uploadedBy: user.id,
        locationId,
        contractId,
      });

      const docId = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO office_documents (
              folder_id, file_id, display_name, doc_type, file_ext, category, description,
              location_id, contract_id, current_version, size_bytes,
              last_edited_by, last_edited_at, compatibility_warnings_json, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, datetime('now'), '[]', ?)`
          )
          .run(folder.id, savedFile.id, displayName, docType, ext, category, description, locationId, contractId, savedFile.size_bytes, user.id, user.id);
        const newId = Number(info.lastInsertRowid);
        db.prepare(
          `INSERT INTO office_document_versions (document_id, version_number, file_id, file_ext, size_bytes, change_note, created_by)
           VALUES (?, 1, ?, ?, ?, ?, ?)`
        ).run(newId, savedFile.id, ext, savedFile.size_bytes, 'Created online', user.id);
        return newId;
      })();

      checkpointDatabase();
      logActivity(user, 'OFFICE_DOC_CREATED', 'Online Documents', docId, `Created new ${docType.toUpperCase()} document "${displayName}${ext}"`);
      res.status(201).json({ document: db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(docId) });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create document' });
    }
  }
);

/**
 * Bridge from Smart Site Expenses (or other private files):
 * Opens an already-uploaded private Excel/Word file directly in the Online Document Editor
 * without modifying the original archived source file.
 */
officeDocumentsRouter.post(
  '/office-docs/import-from-file',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const sourceFileId = String(req.body?.file_id || '').trim();
    if (!sourceFileId) {
      res.status(400).json({ error: 'Source file_id is required' });
      return;
    }

    const authFile = resolveAuthorizedFile(sourceFileId, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }

    const { record, diskPath } = authFile;
    const ext = path.extname(record.original_name || '').toLowerCase();
    if (!['.xlsx', '.xls', '.docx', '.doc'].includes(ext)) {
      res.status(400).json({ error: 'Only Excel (.xlsx, .xls) and Word (.docx, .doc) files can be opened in the Online Editor' });
      return;
    }

    // If this file is already an office_documents entry, return it directly
    const existing = db
      .prepare(`SELECT * FROM office_documents WHERE file_id = ? AND is_deleted = 0 LIMIT 1`)
      .get(sourceFileId) as OfficeDocumentRow | undefined;
    if (existing) {
      res.json({ document: existing, reused: true });
      return;
    }

    ensureDefaultFoldersExist();
    const expenseFolder = (
      db.prepare(`SELECT * FROM office_folders WHERE name = 'Site Expense Workbooks' AND is_deleted = 0 LIMIT 1`).get() ||
      db.prepare(`SELECT * FROM office_folders WHERE is_deleted = 0 ORDER BY id ASC LIMIT 1`).get()
    ) as OfficeFolderRow;

    if (!canAccessOfficeFolder(user, expenseFolder)) {
      res.status(403).json({ error: 'Access denied to Site Expense Workbooks folder' });
      return;
    }

    const buffer = fs.readFileSync(diskPath);
    const docType: 'excel' | 'word' = ext === '.xlsx' || ext === '.xls' ? 'excel' : 'word';
    const parsed = docType === 'excel' ? await parseExcelBuffer(buffer, ext) : await parseWordBuffer(buffer, ext);

    const savedCopy = savePrivateFile({
      file: makeFakeMulterFile(buffer, record.original_name, record.mime_type),
      module: 'office_doc',
      uploadedBy: user.id,
      locationId: record.location_id,
      contractId: record.contract_id,
    });

    const displayName = record.original_name.replace(/\.(xlsx|xls|docx|doc)$/i, '');
    const docId = db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO office_documents (
            folder_id, file_id, display_name, doc_type, file_ext, category, description,
            location_id, contract_id, current_version, size_bytes,
            last_edited_by, last_edited_at, compatibility_warnings_json, created_by
          ) VALUES (?, ?, ?, ?, ?, 'Site Expenses', ?, ?, ?, 1, ?, ?, datetime('now'), ?, ?)`
        )
        .run(
          expenseFolder.id,
          savedCopy.id,
          displayName,
          docType,
          ext,
          `Opened from ${record.module} (${record.original_name})`,
          record.location_id,
          record.contract_id,
          savedCopy.size_bytes,
          user.id,
          JSON.stringify(parsed.warnings),
          user.id
        );
      const newId = Number(info.lastInsertRowid);
      db.prepare(
        `INSERT INTO office_document_versions (document_id, version_number, file_id, file_ext, size_bytes, change_note, created_by)
         VALUES (?, 1, ?, ?, ?, ?, ?)`
      ).run(newId, savedCopy.id, ext, savedCopy.size_bytes, `Imported from ${record.original_name}`, user.id);
      return newId;
    })();

    checkpointDatabase();
    logActivity(user, 'OFFICE_DOC_OPENED_FROM_EXPENSES', 'Online Documents', docId, `Opened "${record.original_name}" in Online Document Editor`);
    res.status(201).json({ document: db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(docId), reused: false });
  }
);

// ============================================================================
// 3. OPEN, PERSISTENT SAVE (WITH OPTIMISTIC CONCURRENCY), SAVE AS, METADATA
// ============================================================================

officeDocumentsRouter.get(
  '/office-docs/:id/open',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc, folder } = loaded;
    const authFile = resolveAuthorizedFile(doc.file_id, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }

    try {
      const buffer = fs.readFileSync(authFile.diskPath);
      const editorUser = doc.last_edited_by
        ? (db.prepare(`SELECT full_name FROM users WHERE id = ?`).get(doc.last_edited_by) as { full_name?: string } | undefined)
        : undefined;

      if (doc.doc_type === 'excel') {
        const workbook = await parseExcelBuffer(buffer, doc.file_ext);
        res.json({
          document: {
            ...doc,
            folder_name: folder.name,
            last_edited_by_name: editorUser?.full_name || 'System',
            can_edit: canEditOfficeDoc(user, doc, folder),
          },
          workbook,
        });
      } else {
        const word = await parseWordBuffer(buffer, doc.file_ext);
        res.json({
          document: {
            ...doc,
            folder_name: folder.name,
            last_edited_by_name: editorUser?.full_name || 'System',
            can_edit: canEditOfficeDoc(user, doc, folder),
          },
          word,
        });
      }
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to open document' });
    }
  }
);

officeDocumentsRouter.put(
  '/office-docs/:id/save',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc, folder } = loaded;
    if (!canEditOfficeDoc(user, doc, folder)) {
      res.status(403).json({ error: 'You do not have edit permission for this document' });
      return;
    }

    const expectedVersion = Number(req.body?.expected_version);
    const forceOverwrite = Boolean(req.body?.force_overwrite);
    const changeNote = String(req.body?.change_note || '').trim().slice(0, 240);

    // Optimistic concurrency protection: prevent silent overwrites when another user/tab saved a newer version
    if (Number.isFinite(expectedVersion) && expectedVersion !== doc.current_version && !forceOverwrite) {
      const latestEditor = doc.last_edited_by
        ? (db.prepare(`SELECT full_name FROM users WHERE id = ?`).get(doc.last_edited_by) as { full_name?: string } | undefined)
        : undefined;
      res.status(409).json({
        code: 'VERSION_CONFLICT',
        error: `This document was updated to Version ${doc.current_version} by ${latestEditor?.full_name || 'another user'} at ${doc.last_edited_at}. Reload the latest version or choose to save your changes as Version ${doc.current_version + 1} (preserving Version ${doc.current_version} in history).`,
        current_version: doc.current_version,
        expected_version: expectedVersion,
        last_edited_by_name: latestEditor?.full_name || 'Another User',
        last_edited_at: doc.last_edited_at,
      });
      return;
    }

    try {
      let outBuffer: Buffer;
      let outExt: '.xlsx' | '.docx';
      let outMime: string;
      let warnings: string[] = [];

      if (doc.doc_type === 'excel') {
        const workbookPayload = req.body?.workbook as SpreadsheetWorkbookData | undefined;
        if (!workbookPayload || !Array.isArray(workbookPayload.sheets) || workbookPayload.sheets.length === 0) {
          res.status(400).json({ error: 'Valid spreadsheet workbook data is required to save' });
          return;
        }
        outExt = '.xlsx';
        outMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        outBuffer = await buildExcelBuffer(workbookPayload);
        warnings = Array.isArray(workbookPayload.warnings) ? workbookPayload.warnings.slice(0, 10) : [];
      } else {
        const wordPayload = req.body?.word as WordDocumentData | undefined;
        if (!wordPayload || typeof wordPayload.html !== 'string') {
          res.status(400).json({ error: 'Valid Word document content is required to save' });
          return;
        }
        outExt = '.docx';
        outMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        const sanitized: WordDocumentData = {
          ...wordPayload,
          html: sanitizeWordHtml(wordPayload.html),
        };
        outBuffer = await buildDocxBuffer(sanitized);
        warnings = Array.isArray(wordPayload.warnings) ? wordPayload.warnings.slice(0, 10) : [];
      }

      // Write a BRAND NEW private file UUID so previous version bytes are NEVER overwritten!
      const safeFileName = `${sanitizeOriginalFilename(doc.display_name)}${outExt}`;
      const newSavedFile = savePrivateFile({
        file: makeFakeMulterFile(outBuffer, safeFileName, outMime),
        module: 'office_doc',
        uploadedBy: user.id,
        locationId: doc.location_id,
        contractId: doc.contract_id,
      });

      const nextVersion = doc.current_version + 1;
      const effectiveNote =
        changeNote ||
        (forceOverwrite
          ? `Resolved version conflict and saved as v${nextVersion}`
          : doc.file_ext !== outExt
          ? `Saved & upgraded from ${doc.file_ext} to ${outExt}`
          : `Edited online by ${user.full_name}`);

      db.transaction(() => {
        db.prepare(
          `INSERT INTO office_document_versions (document_id, version_number, file_id, file_ext, size_bytes, change_note, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(doc.id, nextVersion, newSavedFile.id, outExt, newSavedFile.size_bytes, effectiveNote, user.id);

        db.prepare(
          `UPDATE office_documents
           SET file_id = ?,
               file_ext = ?,
               current_version = ?,
               size_bytes = ?,
               last_edited_by = ?,
               last_edited_at = datetime('now'),
               compatibility_warnings_json = ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(
          newSavedFile.id,
          outExt,
          nextVersion,
          newSavedFile.size_bytes,
          user.id,
          JSON.stringify(warnings),
          doc.id
        );
      })();

      checkpointDatabase();
      logActivity(
        user,
        'OFFICE_DOC_SAVED',
        'Online Documents',
        doc.id,
        `Saved ${doc.doc_type.toUpperCase()} "${doc.display_name}${outExt}" as v${nextVersion}${effectiveNote ? ` — ${effectiveNote}` : ''}`
      );

      const updated = db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(doc.id) as OfficeDocumentRow;
      res.json({
        ok: true,
        document: {
          ...updated,
          last_edited_by_name: user.full_name,
        },
        version_number: nextVersion,
        saved_at: updated.last_edited_at,
      });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save document' });
    }
  }
);

officeDocumentsRouter.post(
  '/office-docs/:id/save-as',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const sourceDocId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(sourceDocId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc: sourceDoc, folder: sourceFolder } = loaded;
    const newName = String(req.body?.display_name || '').trim().slice(0, 160);
    if (!newName || newName.length < 2) {
      res.status(400).json({ error: 'New document name must be at least 2 characters' });
      return;
    }

    const targetFolderId = req.body?.folder_id ? Number(req.body.folder_id) : sourceFolder.id;
    const targetFolder = db
      .prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`)
      .get(targetFolderId) as OfficeFolderRow | undefined;
    if (!targetFolder || !canAccessOfficeFolder(user, targetFolder)) {
      res.status(403).json({ error: 'Access denied to destination folder' });
      return;
    }

    try {
      let outBuffer: Buffer;
      let outExt: '.xlsx' | '.docx';
      let outMime: string;
      if (sourceDoc.doc_type === 'excel') {
        const workbookPayload = req.body?.workbook as SpreadsheetWorkbookData;
        outExt = '.xlsx';
        outMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        outBuffer = await buildExcelBuffer(workbookPayload);
      } else {
        const wordPayload = req.body?.word as WordDocumentData;
        outExt = '.docx';
        outMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
        outBuffer = await buildDocxBuffer({ ...wordPayload, html: sanitizeWordHtml(wordPayload.html) });
      }

      const savedFile = savePrivateFile({
        file: makeFakeMulterFile(outBuffer, `${sanitizeOriginalFilename(newName)}${outExt}`, outMime),
        module: 'office_doc',
        uploadedBy: user.id,
        locationId: sourceDoc.location_id,
        contractId: sourceDoc.contract_id,
      });

      const newDocId = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO office_documents (
              folder_id, file_id, display_name, doc_type, file_ext, category, description,
              location_id, contract_id, current_version, size_bytes,
              last_edited_by, last_edited_at, compatibility_warnings_json, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, datetime('now'), '[]', ?)`
          )
          .run(
            targetFolder.id,
            savedFile.id,
            newName,
            sourceDoc.doc_type,
            outExt,
            String(req.body?.category || sourceDoc.category).slice(0, 60),
            String(req.body?.description ?? sourceDoc.description).slice(0, 500),
            sourceDoc.location_id,
            sourceDoc.contract_id,
            savedFile.size_bytes,
            user.id,
            user.id
          );
        const nid = Number(info.lastInsertRowid);
        db.prepare(
          `INSERT INTO office_document_versions (document_id, version_number, file_id, file_ext, size_bytes, change_note, created_by)
           VALUES (?, 1, ?, ?, ?, ?, ?)`
        ).run(nid, savedFile.id, outExt, savedFile.size_bytes, `Saved As copy from "${sourceDoc.display_name}"`, user.id);
        return nid;
      })();

      checkpointDatabase();
      logActivity(user, 'OFFICE_DOC_SAVE_AS', 'Online Documents', newDocId, `Saved copy "${newName}${outExt}" from "${sourceDoc.display_name}"`);
      res.status(201).json({ document: db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(newDocId) });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to Save As new document' });
    }
  }
);

officeDocumentsRouter.patch(
  '/office-docs/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc, folder } = loaded;
    if (!canEditOfficeDoc(user, doc, folder)) {
      res.status(403).json({ error: 'You do not have permission to rename or update this document' });
      return;
    }

    const displayName = req.body?.display_name !== undefined ? String(req.body.display_name).trim().slice(0, 160) : doc.display_name;
    if (!displayName || displayName.length < 2) {
      res.status(400).json({ error: 'Document name must be at least 2 characters' });
      return;
    }
    const nextFolderId = req.body?.folder_id ? Number(req.body.folder_id) : doc.folder_id;
    if (nextFolderId !== doc.folder_id) {
      const targetFolder = db.prepare(`SELECT * FROM office_folders WHERE id = ? AND is_deleted = 0`).get(nextFolderId) as OfficeFolderRow | undefined;
      if (!targetFolder || !canAccessOfficeFolder(user, targetFolder)) {
        res.status(403).json({ error: 'Access denied to destination folder' });
        return;
      }
    }

    const category = req.body?.category !== undefined ? String(req.body.category).trim().slice(0, 60) : doc.category;
    const description = req.body?.description !== undefined ? String(req.body.description).trim().slice(0, 500) : doc.description;
    const locationId = req.body?.location_id !== undefined ? (req.body.location_id ? Number(req.body.location_id) : null) : doc.location_id;

    const editDocMatches = findTableDuplicates({
      table: 'office_documents',
      column: 'display_name',
      value: displayName,
      excludeId: doc.id,
      extraWhere: [{ sql: 'folder_id = ?', params: [nextFolderId] }],
      selectCols: ['doc_type', 'category'],
      formatDetails: (r) => [String(r.doc_type || '').toUpperCase(), String(r.category || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Online Documents',
        entityLabel: 'Online Document',
        fieldLabel: 'Document Name',
        attemptedValue: displayName,
        matches: editDocMatches,
      })
    ) {
      return;
    }

    db.prepare(
      `UPDATE office_documents
       SET display_name = ?, folder_id = ?, category = ?, description = ?, location_id = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(displayName, nextFolderId, category, description, locationId, doc.id);

    checkpointDatabase();
    logActivity(user, 'OFFICE_DOC_RENAMED', 'Online Documents', doc.id, `Updated metadata for "${displayName}"`);
    res.json({ document: db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(doc.id) });
  }
);

officeDocumentsRouter.delete(
  '/office-docs/:id',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      res.status(400).json({ error: 'A brief deletion reason (at least 3 characters) is required for audit compliance' });
      return;
    }
    const doc = db.prepare(`SELECT * FROM office_documents WHERE id = ? AND is_deleted = 0`).get(docId) as OfficeDocumentRow | undefined;
    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    db.prepare(
      `UPDATE office_documents SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ? WHERE id = ?`
    ).run(user.id, reason, doc.id);
    checkpointDatabase();
    logActivity(user, 'OFFICE_DOC_DELETED', 'Online Documents', doc.id, `Soft-deleted "${doc.display_name}${doc.file_ext}". Reason: ${reason}`);
    res.json({ ok: true });
  }
);

// ============================================================================
// 4. VERSION HISTORY, PREVIEW, DOWNLOAD & SAFE RESTORE
// ============================================================================

officeDocumentsRouter.get(
  '/office-docs/:id/versions',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const versions = db
      .prepare(
        `SELECT v.*, u.full_name as created_by_name
         FROM office_document_versions v
         LEFT JOIN users u ON u.id = v.created_by
         WHERE v.document_id = ?
         ORDER BY v.version_number DESC`
      )
      .all(docId);
    res.json({ current_version: loaded.doc.current_version, versions });
  }
);

officeDocumentsRouter.get(
  '/office-docs/:id/versions/:versionNumber/preview',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const versionNumber = Number(req.params.versionNumber);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const ver = db
      .prepare(`SELECT * FROM office_document_versions WHERE document_id = ? AND version_number = ?`)
      .get(docId, versionNumber) as { file_id: string; file_ext: string; version_number: number; change_note: string; created_at: string } | undefined;
    if (!ver) {
      res.status(404).json({ error: 'Version not found' });
      return;
    }
    const authFile = resolveAuthorizedFile(ver.file_id, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }
    const buffer = fs.readFileSync(authFile.diskPath);
    if (loaded.doc.doc_type === 'excel') {
      const workbook = await parseExcelBuffer(buffer, ver.file_ext || loaded.doc.file_ext);
      res.json({ version: ver, doc_type: 'excel', workbook });
    } else {
      const word = await parseWordBuffer(buffer, ver.file_ext || loaded.doc.file_ext);
      res.json({ version: ver, doc_type: 'word', word });
    }
  }
);

officeDocumentsRouter.get(
  '/office-docs/:id/versions/:versionNumber/download',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const versionNumber = Number(req.params.versionNumber);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const ver = db
      .prepare(`SELECT * FROM office_document_versions WHERE document_id = ? AND version_number = ?`)
      .get(docId, versionNumber) as { file_id: string; file_ext: string } | undefined;
    if (!ver) {
      res.status(404).json({ error: 'Version not found' });
      return;
    }
    const authFile = resolveAuthorizedFile(ver.file_id, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }
    const ext = ver.file_ext || loaded.doc.file_ext;
    const downloadName = sanitizeOriginalFilename(`${loaded.doc.display_name}_v${versionNumber}${ext}`);
    res.setHeader('Content-Type', authFile.record.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${downloadName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(authFile.diskPath);
  }
);

officeDocumentsRouter.post(
  '/office-docs/:id/versions/:versionNumber/restore',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const versionNumber = Number(req.params.versionNumber);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc, folder } = loaded;
    if (!canEditOfficeDoc(user, doc, folder)) {
      res.status(403).json({ error: 'You do not have permission to restore versions of this document' });
      return;
    }
    const targetVer = db
      .prepare(`SELECT * FROM office_document_versions WHERE document_id = ? AND version_number = ?`)
      .get(docId, versionNumber) as { file_id: string; file_ext: string; size_bytes: number } | undefined;
    if (!targetVer) {
      res.status(404).json({ error: 'Target version not found' });
      return;
    }
    const authFile = resolveAuthorizedFile(targetVer.file_id, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }

    const buffer = fs.readFileSync(authFile.diskPath);
    const ext = targetVer.file_ext || doc.file_ext;
    const newSavedFile = savePrivateFile({
      file: makeFakeMulterFile(buffer, `${sanitizeOriginalFilename(doc.display_name)}${ext}`, authFile.record.mime_type),
      module: 'office_doc',
      uploadedBy: user.id,
      locationId: doc.location_id,
      contractId: doc.contract_id,
    });

    const nextVersion = doc.current_version + 1;
    const note = `Restored from Version ${versionNumber} by ${user.full_name}`;

    db.transaction(() => {
      db.prepare(
        `INSERT INTO office_document_versions (document_id, version_number, file_id, file_ext, size_bytes, change_note, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(doc.id, nextVersion, newSavedFile.id, ext, newSavedFile.size_bytes, note, user.id);

      db.prepare(
        `UPDATE office_documents
         SET file_id = ?, file_ext = ?, current_version = ?, size_bytes = ?,
             last_edited_by = ?, last_edited_at = datetime('now'), updated_at = datetime('now')
         WHERE id = ?`
      ).run(newSavedFile.id, ext, nextVersion, newSavedFile.size_bytes, user.id, doc.id);
    })();

    checkpointDatabase();
    logActivity(user, 'OFFICE_DOC_VERSION_RESTORED', 'Online Documents', doc.id, `Restored "${doc.display_name}" from v${versionNumber} as new v${nextVersion}`);
    res.json({
      ok: true,
      restored_from: versionNumber,
      new_version: nextVersion,
      document: db.prepare(`SELECT * FROM office_documents WHERE id = ?`).get(doc.id),
    });
  }
);

// ============================================================================
// 5. SMART SITE EXPENSE PREVIEW & EXPLICIT USER-CONFIRMED IMPORT
// ============================================================================

function normalizeDateStrict(raw: unknown): { iso: string | null; error?: string } {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return { iso: raw.toISOString().slice(0, 10) };
  }
  if (typeof raw === 'number' && raw > 25000 && raw < 70000) {
    return { iso: new Date(Date.UTC(1899, 11, 30) + raw * 86400 * 1000).toISOString().slice(0, 10) };
  }
  const s = String(raw ?? '').trim();
  if (!s) return { iso: null, error: 'Missing date' };
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { iso: s };
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    let year = dmy[3];
    if (year.length === 2) year = Number(year) >= 70 ? `19${year}` : `20${year}`;
    return { iso: `${year}-${month}-${day}` };
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return { iso: parsed.toISOString().slice(0, 10) };
  return { iso: null, error: `Invalid date "${s}"` };
}

function classifyExpenseCat(text: string): ExpenseCategory {
  const lower = text.toLowerCase();
  if (/\b(diesel|petrol|fuel|hpcl|bpcl|iocl\s*pump|cng)\b/.test(lower)) return 'Fuel';
  if (/\b(transport|freight|tempo|truck|auto|cab|toll|travel|bus|train|logistics)\b/.test(lower)) return 'Transport';
  if (/\b(ration|kirana|grocery|rice|atta|dal|oil|provisions|vegetables|milk)\b/.test(lower)) return 'Ration';
  if (/\b(room\s*rent|quarters|accommodation|lodging|hostel|rent|electricity\s*bill)\b/.test(lower)) return 'Room Rent';
  if (/\b(food|tea|snacks|canteen|lunch|dinner|breakfast|meal)\b/.test(lower)) return 'Food';
  if (/\b(paint|primer|thinner|brush|roller|enamel|epoxy|putty)\b/.test(lower)) return 'Painting';
  if (/\b(scaffold|pipe|clamp|coupler|plank|ledger|jack|jalli)\b/.test(lower)) return 'Scaffolding';
  if (/\b(cement|sand|steel|hardware|bolt|nut|wire|ppe|helmet|gloves|safety|material|store)\b/.test(lower)) return 'Materials';
  if (/\b(wage|labour|labor|helper|fitter|muster|salary|contractor)\b/.test(lower)) return 'Labour';
  if (/\b(site\s*exp|site\s*misc|petty\s*cash|site\s*office|site\s*maintenance)\b/.test(lower)) return 'Site Expenses';
  return 'Other';
}

officeDocumentsRouter.post(
  '/office-docs/:id/expense-preview',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc } = loaded;
    if (doc.doc_type !== 'excel') {
      res.status(400).json({ error: 'Only Excel workbooks can be previewed for Site Expense import' });
      return;
    }

    const authFile = resolveAuthorizedFile(doc.file_id, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }

    const targetLocId = req.body?.location_id ? Number(req.body.location_id) : doc.location_id;
    const requestedSheet = String(req.body?.sheet_name || '').trim();
    const rowStart = req.body?.row_start ? Number(req.body.row_start) : null;
    const rowEnd = req.body?.row_end ? Number(req.body.row_end) : null;
    const onlyDebitExpenses = req.body?.only_debit_expenses !== false;
    const customColMap =
      req.body?.column_map && typeof req.body.column_map === 'object'
        ? (req.body.column_map as Record<string, unknown>)
        : null;

    try {
      const buffer = fs.readFileSync(authFile.diskPath);
      const wb = new ExcelJS.Workbook();
      const ab = new ArrayBuffer(buffer.byteLength);
      new Uint8Array(ab).set(buffer);
      await wb.xlsx.load(ab);

      const sheetNames = wb.worksheets.map((s) => s.name);
      const sheet = requestedSheet
        ? wb.worksheets.find((s) => s.name.toLowerCase() === requestedSheet.toLowerCase()) || wb.worksheets[0]
        : wb.worksheets[0];

      if (!sheet) {
        res.status(400).json({ error: 'Workbook contains no worksheets' });
        return;
      }

      const matrix: Array<{ rowNumber: number; values: unknown[] }> = [];
      sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        const rawVals = Array.isArray(row.values) ? row.values.slice(1) : [];
        const cleanVals = rawVals.map((v) => {
          if (v instanceof Date) return v;
          if (v && typeof v === 'object' && 'result' in v) return (v as { result: unknown }).result;
          if (v && typeof v === 'object' && 'text' in v) return (v as { text: unknown }).text;
          return v;
        });
        matrix.push({ rowNumber, values: cleanVals });
      });

      const warnings: string[] = [];
      if (doc.last_expense_import_at) {
        warnings.push(
          `Notice: ${doc.last_expense_import_count} expense row(s) were previously imported from Version ${doc.last_expense_import_version} on ${doc.last_expense_import_at}. Previously imported rows are flagged as duplicates and will NEVER be modified automatically.`
        );
      }

      if (matrix.length < 2) {
        res.json({
          document_version: doc.current_version,
          sheet_names: sheetNames,
          selected_sheet: sheet.name,
          detected_columns: [],
          column_map: { dateCol: 0, descCol: 1, amtCol: 2, catCol: -1, vendorCol: -1, modeCol: -1, refCol: -1 },
          skipped_non_expense_count: 0,
          rows: [],
          invalid_rows: [],
          warnings: [...warnings, 'No data rows found below the header row. Ensure your sheet has Date, Description, and Amount columns.'],
          month_summary: [],
        });
        return;
      }

      // Auto-detect header row (first row containing at least 2 known expense column keywords, else row 0)
      let headerIdx = 0;
      for (let i = 0; i < Math.min(matrix.length, 6); i++) {
        const cells = matrix[i].values.map((c) => String(c ?? '').trim().toLowerCase());
        let score = 0;
        if (cells.some((h) => /\b(date|expense\s*date|bill\s*date|txn\s*date)\b/.test(h))) score++;
        if (cells.some((h) => /\b(desc|description|particulars?|narration|items?|details?)\b/.test(h))) score++;
        if (cells.some((h) => /\b(amounts?|total|debits?|expenses?|cost|rs|inr)\b/.test(h))) score++;
        if (score >= 2) {
          headerIdx = i;
          break;
        }
      }

      const rawHeaderVals = matrix[headerIdx].values;
      const maxCols = Math.max(
        rawHeaderVals.length,
        ...matrix.slice(headerIdx, headerIdx + 15).map((m) => m.values.length)
      );
      const colLetter = (idx: number) => {
        let n = idx + 1;
        let out = '';
        while (n > 0) {
          const rem = (n - 1) % 26;
          out = String.fromCharCode(65 + rem) + out;
          n = Math.floor((n - 1) / 26);
        }
        return out || 'A';
      };
      const detectedColumns = Array.from({ length: maxCols }, (_, idx) => ({
        index: idx,
        letter: colLetter(idx),
        header: String(rawHeaderVals[idx] ?? '').trim() || `Column ${colLetter(idx)}`,
      }));

      const header = rawHeaderVals.map((c) => String(c ?? '').trim().toLowerCase());
      const findCol = (re: RegExp, fallback = -1) => {
        const idx = header.findIndex((h) => re.test(h));
        return idx !== -1 ? idx : fallback;
      };
      const parseOverride = (key: string, autoVal: number) => {
        if (!customColMap || customColMap[key] === undefined || customColMap[key] === null) return autoVal;
        const n = Number(customColMap[key]);
        return Number.isInteger(n) && n >= -1 && n < maxCols ? n : autoVal;
      };

      const dateCol = parseOverride('dateCol', findCol(/\b(date|expense\s*date|bill\s*date|txn\s*date)\b/, 0));
      const descCol = parseOverride('descCol', findCol(/\b(desc|description|particulars?|narration|items?|details?)\b/, 1));
      const amtCol = parseOverride('amtCol', findCol(/\b(debits?|dr|expense\s*amt|expenses?|amounts?|cost|rs|inr|total)\b/, 2));
      const crCol = findCol(/\b(credits?|cr|received|receipts?|deposits?)\b/, -1);
      const catCol = parseOverride('catCol', findCol(/\b(cat|category|head|type)\b/, -1));
      const vendorCol = parseOverride('vendorCol', findCol(/\b(vendors?|party|parties|suppliers?|merchant|shop)\b/, -1));
      const modeCol = parseOverride('modeCol', findCol(/\b(mode|payment\s*mode|method)\b/, -1));
      const refCol = parseOverride('refCol', findCol(/\b(vouchers?|bill\s*no|invoices?|ref|reference|utr)\b/, -1));

      const activeColumnMap = { dateCol, descCol, amtCol, catCol, vendorCol, modeCol, refCol };

      const validRows: Array<{
        row_number: number;
        temp_id: string;
        expense_date: string;
        expense_month: string;
        category: string;
        vendor_name: string;
        description: string;
        amount: number;
        payment_mode: string;
        voucher_number: string;
        fingerprint: string;
        is_duplicate: boolean;
        duplicate_reason: string;
      }> = [];

      const invalidRows: Array<{
        row_number: number;
        raw_date: string;
        raw_description: string;
        raw_amount: string;
        reason: string;
      }> = [];

      const seenBatch = new Set<string>();
      let skippedNonExpenseCount = 0;

      for (let i = headerIdx + 1; i < matrix.length; i++) {
        const entry = matrix[i];
        // Respect optional user-selected row range (Excel se sirf selected range lena)
        if (rowStart !== null && Number.isFinite(rowStart) && entry.rowNumber < rowStart) continue;
        if (rowEnd !== null && Number.isFinite(rowEnd) && entry.rowNumber > rowEnd) continue;

        const r = entry.values;
        const desc = descCol >= 0 ? String(r[descCol] ?? '').trim() : '';
        const rawAmtStr = amtCol >= 0 ? String(r[amtCol] ?? '').trim() : '';
        const rawDateStr =
          dateCol >= 0
            ? r[dateCol] instanceof Date
              ? (r[dateCol] as Date).toISOString().slice(0, 10)
              : String(r[dateCol] ?? '').trim()
            : '';

        // Skip summary/total/opening/closing balance rows cleanly
        if (
          /^(grand\s*total|sub\s*total|total|opening\s*balance|closing\s*balance|balance\s*b\/f|balance\s*c\/f|brought\s*forward|carried\s*forward|net\s*balance)$/i.test(desc) ||
          /^(grand\s*total|sub\s*total|total|opening\s*balance|closing\s*balance)$/i.test(rawDateStr)
        ) {
          skippedNonExpenseCount++;
          continue;
        }
        // Skip completely empty rows
        if (!rawDateStr && !desc && !rawAmtStr) continue;

        const parsedAmt = Number(rawAmtStr.replace(/[^0-9.-]/g, ''));
        // If sheet has a separate Credit/Received column and this row is a Credit-only row, skip it for Site Expenses
        if (onlyDebitExpenses && crCol >= 0 && crCol !== amtCol) {
          const parsedCr = Number(String(r[crCol] ?? '').replace(/[^0-9.-]/g, ''));
          if (Number.isFinite(parsedCr) && parsedCr > 0 && (!Number.isFinite(parsedAmt) || parsedAmt <= 0)) {
            skippedNonExpenseCount++;
            continue;
          }
        }

        const dateCheck = dateCol >= 0 ? normalizeDateStrict(r[dateCol]) : { iso: null, error: 'Date column skipped' };

        const rowErrors: string[] = [];
        if (!dateCheck.iso) rowErrors.push(dateCheck.error || 'Invalid date');
        if (!desc) rowErrors.push('Missing description');
        if (!Number.isFinite(parsedAmt) || parsedAmt <= 0) rowErrors.push(`Invalid amount "${rawAmtStr || 'empty'}"`);

        if (rowErrors.length > 0) {
          invalidRows.push({
            row_number: entry.rowNumber,
            raw_date: rawDateStr,
            raw_description: desc,
            raw_amount: rawAmtStr,
            reason: rowErrors.join('; '),
          });
          continue;
        }

        const expenseDate = dateCheck.iso!;
        const amount = Math.round(parsedAmt * 100) / 100;
        const vendorName = vendorCol >= 0 ? String(r[vendorCol] ?? '').trim().slice(0, 120) : '';
        const rawCat = catCol >= 0 ? String(r[catCol] ?? '').trim() : '';
        const category = EXPENSE_CATEGORIES.includes(rawCat as ExpenseCategory)
          ? rawCat
          : classifyExpenseCat(`${rawCat} ${vendorName} ${desc}`);
        const paymentMode = (modeCol >= 0 ? String(r[modeCol] ?? '').trim() : '') || 'Bank Transfer';
        const voucherNumber = refCol >= 0 ? String(r[refCol] ?? '').trim().slice(0, 60) : '';

        const fingerprint = buildExpenseFingerprint({
          locationId: targetLocId,
          expenseDate,
          amount,
          vendorName,
          description: desc,
        });

        let isDuplicate = false;
        let duplicateReason = '';
        if (seenBatch.has(fingerprint)) {
          isDuplicate = true;
          duplicateReason = 'Duplicate row inside this worksheet';
        } else {
          const existing = db
            .prepare(
              `SELECT id, expense_date FROM expenses
               WHERE status != 'Reversed'
                 AND (
                   fingerprint = ?
                   OR (
                     COALESCE(location_id, 0) = COALESCE(?, 0)
                     AND expense_date = ?
                     AND ABS(amount - ?) < 0.01
                     AND LOWER(TRIM(description)) = LOWER(TRIM(?))
                   )
                 )
               LIMIT 1`
            )
            .get(fingerprint, targetLocId, expenseDate, amount, desc) as { id: number; expense_date: string } | undefined;
          if (existing) {
            isDuplicate = true;
            duplicateReason = `Already exists in Site Expenses (#${existing.id} on ${existing.expense_date})`;
          }
        }
        seenBatch.add(fingerprint);

        validRows.push({
          row_number: entry.rowNumber,
          temp_id: `od-${entry.rowNumber}-${fingerprint.slice(0, 6)}`,
          expense_date: expenseDate,
          expense_month: expenseDate.slice(0, 7),
          category,
          vendor_name: vendorName,
          description: desc.slice(0, 240),
          amount,
          payment_mode: paymentMode,
          voucher_number: voucherNumber,
          fingerprint,
          is_duplicate: isDuplicate,
          duplicate_reason: duplicateReason,
        });
      }

      const monthMap = new Map<string, { month: string; count: number; total_amount: number }>();
      for (const row of validRows) {
        const cur = monthMap.get(row.expense_month) || { month: row.expense_month, count: 0, total_amount: 0 };
        cur.count += 1;
        cur.total_amount = Math.round((cur.total_amount + row.amount) * 100) / 100;
        monthMap.set(row.expense_month, cur);
      }

      res.json({
        document_version: doc.current_version,
        sheet_names: sheetNames,
        selected_sheet: sheet.name,
        detected_columns: detectedColumns,
        column_map: activeColumnMap,
        skipped_non_expense_count: skippedNonExpenseCount,
        rows: validRows,
        invalid_rows: invalidRows,
        warnings,
        month_summary: Array.from(monthMap.values()).sort((a, b) => a.month.localeCompare(b.month)),
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to preview expenses from workbook' });
    }
  }
);

officeDocumentsRouter.post(
  '/office-docs/:id/expense-import',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc } = loaded;
    if (doc.doc_type !== 'excel') {
      res.status(400).json({ error: 'Only Excel workbooks can be imported into Site Expenses' });
      return;
    }
    if (user.role !== 'admin' && user.use_custom_permissions === 1 && !hasGranularPermission(user, 'expenses_add')) {
      res.status(403).json({ error: 'You do not have permission to add Site Expenses' });
      return;
    }
    if (req.body?.confirm_import !== true) {
      res.status(400).json({ error: 'Explicit user confirmation (confirm_import: true) is required before posting financial transactions' });
      return;
    }

    const rows = req.body?.rows;
    if (!Array.isArray(rows) || rows.length === 0) {
      res.status(400).json({ error: 'Select at least one validated row to import into Site Expenses' });
      return;
    }

    const defaultConId = req.body?.contract_id ? Number(req.body.contract_id) : doc.contract_id;
    let defaultLocId = req.body?.location_id ? Number(req.body.location_id) : doc.location_id;
    if (user.role === 'manager') {
      if (!defaultConId || !canAccessContract(user, defaultConId)) {
        res.status(403).json({ error: 'Managers must select an assigned Work Order before importing expenses' });
        return;
      }
      defaultLocId = resolveContractLocationId(defaultConId) ?? defaultLocId;
    } else if (defaultConId && !defaultLocId) {
      defaultLocId = resolveContractLocationId(defaultConId);
    }

    const initialStatus = user.role === 'admin' ? 'Approved' : 'Pending';
    let inserted = 0;
    let skippedDuplicates = 0;
    const insertedIds: number[] = [];

    db.transaction(() => {
      for (const r of rows) {
        const amount = Math.round(Number(r.amount) * 100) / 100;
        const desc = String(r.description || '').trim().slice(0, 240);
        const expDate = String(r.expense_date || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expDate) || !desc || !Number.isFinite(amount) || amount <= 0) {
          continue;
        }
        const vendorName = String(r.vendor_name || '').trim().slice(0, 120);
        const category = String(r.category || 'Site Expenses').trim().slice(0, 60) || 'Site Expenses';
        const fp = buildExpenseFingerprint({
          locationId: defaultLocId,
          expenseDate: expDate,
          amount,
          vendorName,
          description: desc,
        });

        const dup = db
          .prepare(`SELECT id FROM expenses WHERE fingerprint = ? AND status != 'Reversed' LIMIT 1`)
          .get(fp);
        if (dup) {
          skippedDuplicates++;
          continue;
        }

        const voucherNumber = String(r.voucher_number || '').trim().slice(0, 60) || generateNextVoucherNumber();
        const info = db
          .prepare(
            `INSERT INTO expenses (
              voucher_number, location_id, contract_id, expense_date, category, vendor_name, spent_by, description, amount,
              payment_mode, deduct_from_salary, receipt_file_id, status, source, fingerprint, approved_by, approved_at, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'PdfOcr', ?, ?, ?, ?)`
          )
          .run(
            voucherNumber,
            defaultLocId,
            defaultConId,
            expDate,
            category,
            vendorName,
            String(r.spent_by || user.full_name || '').trim().slice(0, 120),
            desc,
            amount,
            String(r.payment_mode || 'Bank Transfer').trim() || 'Bank Transfer',
            doc.file_id,
            initialStatus,
            fp,
            initialStatus === 'Approved' ? user.id : null,
            initialStatus === 'Approved' ? new Date().toISOString() : null,
            user.id
          );
        insertedIds.push(Number(info.lastInsertRowid));
        inserted++;
      }

      if (inserted > 0) {
        db.prepare(
          `UPDATE office_documents
           SET last_expense_import_at = datetime('now'),
               last_expense_import_version = ?,
               last_expense_import_count = last_expense_import_count + ?
           WHERE id = ?`
        ).run(doc.current_version, inserted, doc.id);
      }
    })();

    checkpointDatabase();
    logActivity(
      user,
      'OFFICE_DOC_EXPENSES_IMPORTED',
      'Expenses',
      doc.id,
      `Imported ${inserted} expense(s) (${skippedDuplicates} duplicate(s) skipped) from "${doc.display_name}" v${doc.current_version} as ${initialStatus}`
    );

    res.status(201).json({
      ok: true,
      inserted,
      skippedDuplicates,
      inserted_ids: insertedIds,
      status: initialStatus,
    });
  }
);

// ==================== 8. EXCEL WORKER MATCHING (EXISTING WORKER ID & VALIDATED NAME) ====================

function normalizePersonName(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizePhoneLast10(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function namesAreCompatible(excelName: string, dbName: string): boolean {
  const a = normalizePersonName(excelName);
  const b = normalizePersonName(dbName);
  if (!a || !b) return false;
  if (a === b) return true;
  const aTokens = a.split(' ').filter((t) => t.length > 1);
  const bTokens = b.split(' ').filter((t) => t.length > 1);
  if (aTokens.length === 0 || bTokens.length === 0) return a === b;
  const overlap = aTokens.filter((t) => bTokens.includes(t)).length;
  const minLen = Math.min(aTokens.length, bTokens.length);
  return overlap >= minLen && overlap / Math.max(aTokens.length, bTokens.length) >= 0.65;
}

officeDocumentsRouter.post(
  '/office-docs/:id/match-workers',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res) => {
    const user = req.user!;
    const docId = Number(req.params.id);
    const loaded = loadAuthorizedDoc(docId, user);
    if ('error' in loaded) {
      res.status(loaded.status).json({ error: loaded.error });
      return;
    }
    const { doc } = loaded;
    if (doc.doc_type !== 'excel') {
      res.status(400).json({ error: 'Only Excel workbooks can be matched against worker records' });
      return;
    }

    const authFile = resolveAuthorizedFile(doc.file_id, user, false);
    if ('error' in authFile) {
      res.status(authFile.status).json({ error: authFile.error });
      return;
    }

    const requestedSheet = String(req.body?.sheet_name || '').trim();

    try {
      const buffer = fs.readFileSync(authFile.diskPath);
      const wb = new ExcelJS.Workbook();
      const ab = new ArrayBuffer(buffer.byteLength);
      new Uint8Array(ab).set(buffer);
      await wb.xlsx.load(ab);

      const sheetNames = wb.worksheets.map((ws) => ws.name);
      const sheet = requestedSheet
        ? wb.worksheets.find((ws) => ws.name === requestedSheet) || wb.worksheets[0]
        : wb.worksheets[0];

      if (!sheet) {
        res.status(400).json({ error: 'Workbook contains no worksheets' });
        return;
      }

      // Load ONLY workers within the user's authorized scope (never expose bank/Aadhaar/PAN here)
      const wParams: unknown[] = [];
      const wScope = user.role === 'admin' ? '1=1' : buildWorkOrderScopeSql(user, 'w.contract_id', wParams);
      const authorizedWorkers = db
        .prepare(
          `SELECT w.id, w.staff_code, w.name, w.mobile, w.work_type, w.daily_wage,
                  l.name as location_name, c.work_order_number
           FROM workers w
           LEFT JOIN locations l ON l.id = w.location_id
           LEFT JOIN contracts c ON c.id = w.contract_id
           WHERE w.is_deleted = 0 AND ${wScope}`
        )
        .all(...wParams) as Array<{
        id: number;
        staff_code: string;
        name: string;
        mobile: string;
        work_type: string;
        daily_wage: number;
        location_name: string | null;
        work_order_number: string | null;
      }>;

      const byCode = new Map<string, (typeof authorizedWorkers)[number]>();
      const byNormName = new Map<string, Array<(typeof authorizedWorkers)[number]>>();
      for (const w of authorizedWorkers) {
        const codeKey = String(w.staff_code || '').trim().toUpperCase();
        if (codeKey) byCode.set(codeKey, w);
        const nameKey = normalizePersonName(w.name);
        if (nameKey) {
          const arr = byNormName.get(nameKey) || [];
          arr.push(w);
          byNormName.set(nameKey, arr);
        }
      }

      const cellToStr = (val: ExcelJS.CellValue): string => {
        if (val === null || val === undefined) return '';
        if (typeof val === 'string') return val.trim();
        if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
        if (val instanceof Date) return val.toISOString().slice(0, 10);
        if (typeof val === 'object') {
          if ('result' in val && val.result !== undefined && val.result !== null) return String(val.result).trim();
          if ('richText' in val && Array.isArray(val.richText)) {
            return val.richText.map((rt) => rt.text || '').join('').trim();
          }
          if ('text' in val && typeof val.text === 'string') return val.text.trim();
        }
        return '';
      };

      // Detect header row within first 15 rows
      let headerRowNum = 1;
      let idCol = -1;
      let nameCol = -1;
      let mobileCol = -1;
      let roleCol = -1;
      const detectedColumns: Array<{ index: number; header: string }> = [];

      const maxScanRow = Math.min(15, sheet.rowCount || 15);
      for (let r = 1; r <= maxScanRow; r++) {
        const row = sheet.getRow(r);
        let foundId = -1;
        let foundName = -1;
        let foundMobile = -1;
        let foundRole = -1;
        const maxCol = Math.min(40, Math.max(row.cellCount, sheet.columnCount || 15));
        for (let c = 1; c <= maxCol; c++) {
          const h = cellToStr(row.getCell(c).value).toLowerCase();
          if (!h) continue;
          if (foundId < 0 && /(worker\s*id|staff\s*code|staff\s*id|emp\s*id|employee\s*id|employee\s*code|id\s*no|gate\s*pass)/i.test(h)) {
            foundId = c;
          } else if (foundName < 0 && /(worker\s*name|employee\s*name|staff\s*name|labour\s*name|person\s*name|^name$)/i.test(h)) {
            foundName = c;
          } else if (foundMobile < 0 && /(mobile|phone|contact)/i.test(h)) {
            foundMobile = c;
          } else if (foundRole < 0 && /(designation|trade|work\s*type|category|role)/i.test(h)) {
            foundRole = c;
          }
        }
        if (foundId > 0 || foundName > 0) {
          headerRowNum = r;
          idCol = foundId;
          nameCol = foundName;
          mobileCol = foundMobile;
          roleCol = foundRole;
          for (let c = 1; c <= maxCol; c++) {
            const label = cellToStr(row.getCell(c).value);
            if (label) detectedColumns.push({ index: c, header: label });
          }
          break;
        }
      }

      // Allow explicit column overrides from UI
      if (req.body?.id_col && Number.isInteger(Number(req.body.id_col))) idCol = Number(req.body.id_col);
      if (req.body?.name_col && Number.isInteger(Number(req.body.name_col))) nameCol = Number(req.body.name_col);
      if (req.body?.mobile_col && Number.isInteger(Number(req.body.mobile_col))) mobileCol = Number(req.body.mobile_col);

      // Fallback column detection if no explicit headers found
      if (detectedColumns.length === 0) {
        const firstRow = sheet.getRow(1);
        const maxCol = Math.min(25, Math.max(firstRow.cellCount, sheet.columnCount || 10));
        for (let c = 1; c <= maxCol; c++) {
          const label = cellToStr(firstRow.getCell(c).value) || `Column ${c}`;
          detectedColumns.push({ index: c, header: label });
        }
      }

      type MatchStatus = 'matched_id' | 'matched_name' | 'id_name_mismatch' | 'ambiguous' | 'unmatched';
      interface WorkerMatchRow {
        row_number: number;
        excel_worker_id: string;
        excel_name: string;
        excel_mobile: string;
        excel_role: string;
        status: MatchStatus;
        note: string;
        matched_worker: {
          id: number;
          staff_code: string;
          name: string;
          mobile: string;
          work_type: string;
          daily_wage: number;
          location_name: string;
          work_order_number: string;
        } | null;
      }

      const matches: WorkerMatchRow[] = [];
      const maxRow = Math.min(sheet.rowCount || 0, 2000);
      for (let r = headerRowNum + 1; r <= maxRow; r++) {
        const row = sheet.getRow(r);
        let rawId = idCol > 0 ? cellToStr(row.getCell(idCol).value) : '';
        let rawName = nameCol > 0 ? cellToStr(row.getCell(nameCol).value) : '';
        const rawMobile = mobileCol > 0 ? cellToStr(row.getCell(mobileCol).value) : '';
        const rawRole = roleCol > 0 ? cellToStr(row.getCell(roleCol).value) : '';

        // If no header was mapped yet, scan row for SL-YYYY-XXXX pattern
        if (idCol < 0 && nameCol < 0) {
          const maxCol = Math.min(15, row.cellCount || 10);
          for (let c = 1; c <= maxCol; c++) {
            const v = cellToStr(row.getCell(c).value);
            if (!rawId && /^SL-\d{4}-\d{3,}$/i.test(v)) rawId = v;
            else if (!rawName && /^[A-Za-z][A-Za-z\s.]{2,60}$/.test(v)) rawName = v;
          }
        }

        if (!rawId && !rawName) continue;
        if (/^(total|grand\s*total|sub\s*total|summary)$/i.test(rawName || rawId)) continue;

        const codeKey = rawId.trim().toUpperCase();
        const normName = normalizePersonName(rawName);
        const normPhone = normalizePhoneLast10(rawMobile);

        let status: MatchStatus = 'unmatched';
        let note = 'No matching existing worker found in authorized work orders';
        let matched: (typeof authorizedWorkers)[number] | null = null;

        if (codeKey && byCode.has(codeKey)) {
          const w = byCode.get(codeKey)!;
          matched = w;
          if (!normName || namesAreCompatible(rawName, w.name)) {
            status = 'matched_id';
            note = normName ? 'Verified Worker ID & Name match' : 'Verified existing Worker ID match';
          } else {
            status = 'id_name_mismatch';
            note = `Existing Worker ID ${w.staff_code} belongs to "${w.name}" (Excel has "${rawName}"). Review before applying.`;
          }
        } else if (normName) {
          const exactCandidates = byNormName.get(normName) || [];
          if (exactCandidates.length === 1) {
            const w = exactCandidates[0];
            const dbPhone = normalizePhoneLast10(w.mobile);
            if (normPhone && dbPhone && normPhone !== dbPhone) {
              status = 'ambiguous';
              matched = w;
              note = `Name matches "${w.name}" (${w.staff_code}), but mobile differs (${rawMobile} vs ${w.mobile})`;
            } else {
              status = 'matched_name';
              matched = w;
              note = codeKey
                ? `Excel ID "${rawId}" not found; validated unique name match to existing ${w.staff_code}`
                : `Validated unique name match -> existing ID ${w.staff_code}`;
            }
          } else if (exactCandidates.length > 1) {
            // Try disambiguating by phone
            const phoneHit = normPhone
              ? exactCandidates.filter((c) => normalizePhoneLast10(c.mobile) === normPhone)
              : [];
            if (phoneHit.length === 1) {
              status = 'matched_name';
              matched = phoneHit[0];
              note = `Disambiguated by mobile -> existing ID ${phoneHit[0].staff_code}`;
            } else {
              status = 'ambiguous';
              note = `Multiple workers named "${rawName}" (${exactCandidates.map((c) => c.staff_code).join(', ')}). Specify Worker ID.`;
            }
          }
        }

        matches.push({
          row_number: r,
          excel_worker_id: rawId,
          excel_name: rawName,
          excel_mobile: rawMobile,
          excel_role: rawRole,
          status,
          note,
          matched_worker: matched
            ? {
                id: matched.id,
                staff_code: matched.staff_code,
                name: matched.name,
                mobile: matched.mobile,
                work_type: matched.work_type,
                daily_wage: matched.daily_wage,
                location_name: matched.location_name || '',
                work_order_number: matched.work_order_number || '',
              }
            : null,
        });
      }

      const summary = {
        total: matches.length,
        matched_id: matches.filter((m) => m.status === 'matched_id').length,
        matched_name: matches.filter((m) => m.status === 'matched_name').length,
        id_name_mismatch: matches.filter((m) => m.status === 'id_name_mismatch').length,
        ambiguous: matches.filter((m) => m.status === 'ambiguous').length,
        unmatched: matches.filter((m) => m.status === 'unmatched').length,
      };

      logActivity(
        user,
        'OFFICE_DOC_WORKERS_MATCHED',
        'OfficeDocuments',
        doc.id,
        `Matched ${summary.matched_id + summary.matched_name}/${summary.total} Excel rows against existing workers in "${doc.display_name}" (${sheet.name})`
      );

      res.json({
        document_version: doc.current_version,
        sheet_names: sheetNames,
        selected_sheet: sheet.name,
        header_row: headerRowNum,
        id_col: idCol,
        name_col: nameCol,
        mobile_col: mobileCol,
        detected_columns: detectedColumns,
        summary,
        rows: matches,
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to match workers from Excel sheet' });
    }
  }
);
