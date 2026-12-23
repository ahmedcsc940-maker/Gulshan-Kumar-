import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  canAccessContract,
  getUserWorkOrderIds,
  hasSupervisorPermission,
  isSupervisorUser,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { memoryUpload, resolveAuthorizedFile, savePrivateFile } from '../fileStorage.ts';
import { convertQuantityToWords } from '../../shared/quantityToWords.ts';
import {
  generateMaterialApplicationPdfBuffer,
  type LetterheadAssetInput,
  type MaterialApplicationPdfInput,
} from '../materialApplicationPdfGenerator.ts';
import { enforceNoDuplicateEntity, findTableDuplicates } from '../duplicateGuard.ts';

export const materialApplicationsRouter = Router();

interface LetterheadDbRow {
  id: number;
  name: string;
  file_id: string;
  file_type: 'pdf' | 'jpg' | 'png';
  original_name: string;
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm: number;
  right_margin_mm: number;
  apply_on_all_pages: number;
  is_default: number;
  is_deleted: number;
  uploaded_by: number | null;
  uploaded_by_name?: string;
  created_at: string;
  updated_at: string;
}

interface ApplicationDbRow {
  id: number;
  application_code: string;
  status: 'Draft' | 'Finalized';
  letterhead_id: number | null;
  location_id: number | null;
  contract_id: number | null;
  application_date: string;
  recipient_name: string;
  recipient_address: string;
  reference_number: string;
  work_order_number: string;
  work_order_date: string;
  name_of_work: string;
  subject: string;
  application_body: string;
  material_category: string;
  pass_type: 'RETURNABLE' | 'NON-RETURNABLE';
  movement_type: 'MATERIAL IN' | 'MATERIAL OUT';
  vehicle_number: string;
  driver_name: string;
  driver_mobile: string;
  driver_gate_pass_no: string;
  destination_location: string;
  expected_return_date: string;
  remarks: string;
  signatory_name: string;
  signatory_designation: string;
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm: number;
  right_margin_mm: number;
  apply_letterhead_all_pages: number;
  pdf_file_id: string | null;
  pdf_generated_at: string | null;
  linked_batch_ref: string;
  is_deleted: number;
  created_by: number | null;
  updated_by: number | null;
  finalized_by: number | null;
  finalized_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ApplicationItemInput {
  id?: number | null;
  material_item_id?: number | null;
  category?: string;
  description?: string;
  quantity_raw?: string | number;
  unit?: string;
  expected_return_date?: string;
}

function cleanText(val: unknown, maxLen = 500): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function clampMargin(val: unknown, fallback: number, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n * 10) / 10));
}

function checkMaterialReadAccess(req: AuthedRequest, res: Response): boolean {
  if (isSupervisorUser(req.user) && !hasSupervisorPermission(req.user, 'can_view_materials')) {
    res.status(403).json({ error: 'Material access is not enabled for your Supervisor account.' });
    return false;
  }
  return true;
}

function checkMaterialWriteAccess(req: AuthedRequest, res: Response): boolean {
  if (isSupervisorUser(req.user) && !hasSupervisorPermission(req.user, 'can_record_material_issue')) {
    res.status(403).json({ error: 'Your Supervisor account does not have permission to create or modify material applications.' });
    return false;
  }
  return true;
}

function loadLetterheadAsset(letterheadId: number | null, req: AuthedRequest): LetterheadAssetInput | null {
  if (!letterheadId || !Number.isInteger(letterheadId) || letterheadId <= 0) return null;
  const lh = db
    .prepare(`SELECT * FROM material_letterheads WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
    .get(letterheadId) as LetterheadDbRow | undefined;
  if (!lh) return null;
  const resolved = resolveAuthorizedFile(lh.file_id, req.user!);
  if ('error' in resolved) return null;
  if (!fs.existsSync(resolved.diskPath)) return null;
  const buffer = fs.readFileSync(resolved.diskPath);
  const ext = path.extname(lh.original_name || resolved.record.original_name || '').toLowerCase();
  const fileType: 'pdf' | 'jpg' | 'png' =
    lh.file_type === 'pdf' || ext === '.pdf'
      ? 'pdf'
      : lh.file_type === 'jpg' || ext === '.jpg' || ext === '.jpeg'
      ? 'jpg'
      : 'png';
  return { buffer, fileType };
}

function buildWorkOrderScope(req: AuthedRequest, alias = 'ma'): { clause: string; params: unknown[] } {
  if (req.user!.role === 'admin') {
    return { clause: '1=1', params: [] };
  }
  const assigned = getUserWorkOrderIds(req.user!.id);
  if (assigned.length === 0) {
    return { clause: `${alias}.created_by = ?`, params: [req.user!.id] };
  }
  const placeholders = assigned.map(() => '?').join(',');
  return {
    clause: `(${alias}.contract_id IN (${placeholders}) OR (${alias}.contract_id IS NULL AND ${alias}.created_by = ?))`,
    params: [...assigned, req.user!.id],
  };
}

function sanitizeAndParseItems(
  rawItems: unknown,
  defaultCategory: string,
  defaultExpectedReturn: string,
  passType: 'RETURNABLE' | 'NON-RETURNABLE'
): Array<{
  sl_no: number;
  material_item_id: number | null;
  category: string;
  description: string;
  quantity_raw: string;
  quantity_num: number;
  unit: string;
  quantity_in_words: string;
  expected_return_date: string;
  return_status: string;
}> {
  if (!Array.isArray(rawItems)) return [];
  const out: Array<{
    sl_no: number;
    material_item_id: number | null;
    category: string;
    description: string;
    quantity_raw: string;
    quantity_num: number;
    unit: string;
    quantity_in_words: string;
    expected_return_date: string;
    return_status: string;
  }> = [];

  for (let i = 0; i < Math.min(rawItems.length, 200); i++) {
    const it = rawItems[i] as ApplicationItemInput;
    const desc = String(it?.description ?? '').trim().slice(0, 2000);
    const qtyRaw = String(it?.quantity_raw ?? '').trim().slice(0, 40);
    const unit = String(it?.unit ?? 'NOS.').trim().slice(0, 30) || 'NOS.';
    if (!desc && !qtyRaw) continue;

    const parsed = convertQuantityToWords(qtyRaw, unit);
    out.push({
      sl_no: out.length + 1,
      material_item_id:
        it?.material_item_id && Number.isInteger(Number(it.material_item_id)) ? Number(it.material_item_id) : null,
      category: cleanText(it?.category || defaultCategory, 80) || defaultCategory,
      description: desc || '-',
      quantity_raw: qtyRaw,
      quantity_num: parsed.valid ? parsed.numericValue : 0,
      unit,
      quantity_in_words: parsed.valid ? parsed.wordsOnly : '',
      expected_return_date: cleanText(it?.expected_return_date || defaultExpectedReturn, 20),
      return_status: passType === 'RETURNABLE' ? 'Pending Return' : 'N/A',
    });
  }
  return out;
}

// ==================== LETTERHEAD MANAGEMENT ====================

materialApplicationsRouter.get(
  '/material-applications/letterheads',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialReadAccess(req, res)) return;

    const rows = db
      .prepare(
        `SELECT ml.*, u.full_name as uploaded_by_name
         FROM material_letterheads ml
         LEFT JOIN users u ON u.id = ml.uploaded_by
         WHERE COALESCE(ml.is_deleted, 0) = 0
         ORDER BY ml.is_default DESC, ml.id DESC`
      )
      .all() as LetterheadDbRow[];

    res.json({ ok: true, letterheads: rows });
  }
);

materialApplicationsRouter.post(
  '/material-applications/letterheads',
  requireAuth,
  requireRole('admin', 'manager'),
  memoryUpload.single('letterhead_file'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialWriteAccess(req, res)) return;
    if (!req.file) {
      res.status(400).json({ error: 'Please choose a PDF, JPG, or PNG letterhead file to upload.' });
      return;
    }

    const ext = path.extname(req.file.originalname || '').toLowerCase();
    if (!['.pdf', '.jpg', '.jpeg', '.png'].includes(ext)) {
      res.status(400).json({ error: 'Letterhead must be a PDF, JPG, or PNG file.' });
      return;
    }

    let savedFile;
    try {
      savedFile = savePrivateFile({
        file: req.file,
        module: 'material_letterhead',
        uploadedBy: req.user!.id,
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid letterhead file' });
      return;
    }

    const fileType: 'pdf' | 'jpg' | 'png' = ext === '.pdf' ? 'pdf' : ext === '.png' ? 'png' : 'jpg';
    const name =
      cleanText(req.body?.name, 140) ||
      path.basename(req.file.originalname || 'Company Letterhead', ext).slice(0, 120) ||
      'Company Letterhead';
    const topMarginMm = clampMargin(req.body?.top_margin_mm, 48, 10, 120);
    const bottomMarginMm = clampMargin(req.body?.bottom_margin_mm, 26, 10, 80);
    const leftMarginMm = clampMargin(req.body?.left_margin_mm, 15, 8, 40);
    const rightMarginMm = clampMargin(req.body?.right_margin_mm, 15, 8, 40);
    const applyAll = req.body?.apply_on_all_pages === 'false' || req.body?.apply_on_all_pages === false ? 0 : 1;
    const isDefault = req.body?.is_default === 'true' || req.body?.is_default === true ? 1 : 0;

    const lhMatches = findTableDuplicates({
      table: 'material_letterheads',
      column: 'name',
      value: name,
      selectCols: ['file_type', 'original_name'],
      formatDetails: (r) => [String(r.file_type || '').toUpperCase(), String(r.original_name || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Material Application',
        entityLabel: 'Company Letterhead',
        fieldLabel: 'Letterhead Name',
        attemptedValue: name,
        matches: lhMatches,
      })
    ) {
      return;
    }

    let createdId = 0;
    db.transaction(() => {
      if (isDefault === 1) {
        db.prepare(`UPDATE material_letterheads SET is_default = 0 WHERE COALESCE(is_deleted, 0) = 0`).run();
      }
      const info = db
        .prepare(
          `INSERT INTO material_letterheads (
            name, file_id, file_type, original_name,
            top_margin_mm, bottom_margin_mm, left_margin_mm, right_margin_mm,
            apply_on_all_pages, is_default, is_deleted, uploaded_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
        )
        .run(
          name,
          savedFile.id,
          fileType,
          savedFile.original_name,
          topMarginMm,
          bottomMarginMm,
          leftMarginMm,
          rightMarginMm,
          applyAll,
          isDefault,
          req.user!.id
        );
      createdId = Number(info.lastInsertRowid);
    })();

    checkpointDatabase();
    const created = db
      .prepare(
        `SELECT ml.*, u.full_name as uploaded_by_name
         FROM material_letterheads ml
         LEFT JOIN users u ON u.id = ml.uploaded_by
         WHERE ml.id = ?`
      )
      .get(createdId);

    logActivity(
      req.user,
      'MATERIAL_LETTERHEAD_UPLOADED',
      'Material Application',
      createdId,
      `Uploaded company letterhead "${name}" (${fileType.toUpperCase()})`
    );

    res.status(201).json({ ok: true, letterhead: created });
  }
);

materialApplicationsRouter.patch(
  '/material-applications/letterheads/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialWriteAccess(req, res)) return;
    const id = Number(req.params.id);
    const existing = db
      .prepare(`SELECT * FROM material_letterheads WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as LetterheadDbRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Letterhead not found.' });
      return;
    }

    const name = req.body?.name !== undefined ? cleanText(req.body.name, 140) || existing.name : existing.name;
    const topMarginMm =
      req.body?.top_margin_mm !== undefined ? clampMargin(req.body.top_margin_mm, existing.top_margin_mm, 10, 120) : existing.top_margin_mm;
    const bottomMarginMm =
      req.body?.bottom_margin_mm !== undefined ? clampMargin(req.body.bottom_margin_mm, existing.bottom_margin_mm, 10, 80) : existing.bottom_margin_mm;
    const leftMarginMm =
      req.body?.left_margin_mm !== undefined ? clampMargin(req.body.left_margin_mm, existing.left_margin_mm, 8, 40) : existing.left_margin_mm;
    const rightMarginMm =
      req.body?.right_margin_mm !== undefined ? clampMargin(req.body.right_margin_mm, existing.right_margin_mm, 8, 40) : existing.right_margin_mm;
    const applyAll =
      req.body?.apply_on_all_pages !== undefined ? (req.body.apply_on_all_pages ? 1 : 0) : existing.apply_on_all_pages;
    const isDefault = req.body?.is_default !== undefined ? (req.body.is_default ? 1 : 0) : existing.is_default;

    const lhEditMatches = findTableDuplicates({
      table: 'material_letterheads',
      column: 'name',
      value: name,
      excludeId: id,
      selectCols: ['file_type', 'original_name'],
      formatDetails: (r) => [String(r.file_type || '').toUpperCase(), String(r.original_name || '')].filter(Boolean).join(' · '),
    });
    if (
      !enforceNoDuplicateEntity(req, res, {
        entityType: 'Material Application',
        entityLabel: 'Company Letterhead',
        fieldLabel: 'Letterhead Name',
        attemptedValue: name,
        matches: lhEditMatches,
      })
    ) {
      return;
    }

    db.transaction(() => {
      if (isDefault === 1) {
        db.prepare(`UPDATE material_letterheads SET is_default = 0 WHERE COALESCE(is_deleted, 0) = 0`).run();
      }
      db.prepare(
        `UPDATE material_letterheads
         SET name = ?, top_margin_mm = ?, bottom_margin_mm = ?, left_margin_mm = ?, right_margin_mm = ?,
             apply_on_all_pages = ?, is_default = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(name, topMarginMm, bottomMarginMm, leftMarginMm, rightMarginMm, applyAll, isDefault, id);
    })();

    checkpointDatabase();
    const updated = db.prepare(`SELECT * FROM material_letterheads WHERE id = ?`).get(id);
    res.json({ ok: true, letterhead: updated });
  }
);

materialApplicationsRouter.delete(
  '/material-applications/letterheads/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const existing = db
      .prepare(`SELECT * FROM material_letterheads WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as LetterheadDbRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Letterhead not found.' });
      return;
    }
    if (req.user!.role !== 'admin' && existing.uploaded_by !== req.user!.id) {
      res.status(403).json({ error: 'Only Admin or the uploader can remove this letterhead.' });
      return;
    }

    db.prepare(`UPDATE material_letterheads SET is_deleted = 1, is_default = 0, updated_at = datetime('now') WHERE id = ?`).run(id);
    checkpointDatabase();
    logActivity(req.user, 'MATERIAL_LETTERHEAD_ARCHIVED', 'Material Application', id, `Archived letterhead "${existing.name}"`);
    res.json({ ok: true });
  }
);

materialApplicationsRouter.get(
  '/material-applications/letterheads/:id/file',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialReadAccess(req, res)) return;
    const id = Number(req.params.id);
    const lh = db
      .prepare(`SELECT * FROM material_letterheads WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as LetterheadDbRow | undefined;
    if (!lh) {
      res.status(404).json({ error: 'Letterhead not found.' });
      return;
    }
    const resolved = resolveAuthorizedFile(lh.file_id, req.user!);
    if ('error' in resolved) {
      res.status(resolved.status).json({ error: resolved.error });
      return;
    }
    if (!fs.existsSync(resolved.diskPath)) {
      res.status(404).json({ error: 'Letterhead file missing on disk.' });
      return;
    }
    res.setHeader('Content-Type', resolved.record.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${resolved.record.original_name.replace(/"/g, '')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(resolved.diskPath).pipe(res);
  }
);

// ==================== MATERIAL APPLICATIONS CRUD ====================

materialApplicationsRouter.get(
  '/material-applications',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialReadAccess(req, res)) return;

    const scope = buildWorkOrderScope(req, 'ma');
    const params: unknown[] = [...scope.params];
    let where = `COALESCE(ma.is_deleted, 0) = 0 AND ${scope.clause}`;

    const statusFilter = cleanText(req.query.status, 30);
    if (statusFilter === 'Draft' || statusFilter === 'Finalized') {
      where += ' AND ma.status = ?';
      params.push(statusFilter);
    }
    const passTypeFilter = cleanText(req.query.pass_type, 30).toUpperCase();
    if (passTypeFilter === 'RETURNABLE' || passTypeFilter === 'NON-RETURNABLE') {
      where += ' AND ma.pass_type = ?';
      params.push(passTypeFilter);
    }
    const moveFilter = cleanText(req.query.movement_type, 30).toUpperCase();
    if (moveFilter === 'MATERIAL IN' || moveFilter === 'MATERIAL OUT') {
      where += ' AND ma.movement_type = ?';
      params.push(moveFilter);
    }
    const catFilter = cleanText(req.query.category, 80);
    if (catFilter && catFilter !== 'All') {
      where += ' AND LOWER(ma.material_category) = LOWER(?)';
      params.push(catFilter);
    }
    const search = cleanText(req.query.search, 120).toLowerCase();
    if (search) {
      const like = `%${search}%`;
      where += ` AND (LOWER(ma.application_code) LIKE ? OR LOWER(ma.reference_number) LIKE ? OR LOWER(ma.subject) LIKE ? OR LOWER(ma.recipient_name) LIKE ? OR LOWER(ma.work_order_number) LIKE ? OR LOWER(ma.vehicle_number) LIKE ? OR LOWER(ma.driver_name) LIKE ?)`;
      params.push(like, like, like, like, like, like, like);
    }

    const rows = db
      .prepare(
        `SELECT ma.*,
                ml.name as letterhead_name,
                l.name as location_name,
                u.full_name as created_by_name,
                (SELECT COUNT(*) FROM material_application_items mai WHERE mai.application_id = ma.id) as item_count,
                (SELECT COALESCE(SUM(CASE WHEN mai.return_status IN ('Pending Return', 'Partially Returned') THEN 1 ELSE 0 END), 0)
                 FROM material_application_items mai WHERE mai.application_id = ma.id) as pending_return_items
         FROM material_applications ma
         LEFT JOIN material_letterheads ml ON ml.id = ma.letterhead_id
         LEFT JOIN locations l ON l.id = ma.location_id
         LEFT JOIN users u ON u.id = ma.created_by
         WHERE ${where}
         ORDER BY ma.updated_at DESC, ma.id DESC
         LIMIT 200`
      )
      .all(...params);

    res.json({ ok: true, applications: rows });
  }
);

materialApplicationsRouter.get(
  '/material-applications/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialReadAccess(req, res)) return;
    const id = Number(req.params.id);
    const appRow = db
      .prepare(
        `SELECT ma.*, ml.name as letterhead_name, l.name as location_name, u.full_name as created_by_name
         FROM material_applications ma
         LEFT JOIN material_letterheads ml ON ml.id = ma.letterhead_id
         LEFT JOIN locations l ON l.id = ma.location_id
         LEFT JOIN users u ON u.id = ma.created_by
         WHERE ma.id = ? AND COALESCE(ma.is_deleted, 0) = 0`
      )
      .get(id) as (ApplicationDbRow & { letterhead_name?: string; location_name?: string; created_by_name?: string }) | undefined;

    if (!appRow) {
      res.status(404).json({ error: 'Material application not found.' });
      return;
    }
    if (req.user!.role !== 'admin') {
      if (appRow.contract_id && !canAccessContract(req.user!, appRow.contract_id)) {
        res.status(403).json({ error: 'Access denied for this work order.' });
        return;
      }
    }

    const items = db
      .prepare(`SELECT * FROM material_application_items WHERE application_id = ? ORDER BY sl_no ASC, id ASC`)
      .all(id);
    const returnLogs = db
      .prepare(`SELECT * FROM material_application_return_logs WHERE application_id = ? ORDER BY id DESC`)
      .all(id);

    res.json({ ok: true, application: appRow, items, return_logs: returnLogs });
  }
);

function extractApplicationPayload(body: Record<string, unknown>) {
  const applicationDate = cleanText(body.application_date, 20) || new Date().toISOString().slice(0, 10);
  const passTypeRaw = cleanText(body.pass_type, 30).toUpperCase();
  const pass_type: 'RETURNABLE' | 'NON-RETURNABLE' = passTypeRaw === 'RETURNABLE' ? 'RETURNABLE' : 'NON-RETURNABLE';
  const moveRaw = cleanText(body.movement_type, 30).toUpperCase();
  const movement_type: 'MATERIAL IN' | 'MATERIAL OUT' = moveRaw === 'MATERIAL OUT' ? 'MATERIAL OUT' : 'MATERIAL IN';
  const statusRaw = cleanText(body.status, 20);
  const status: 'Draft' | 'Finalized' = statusRaw === 'Finalized' ? 'Finalized' : 'Draft';

  return {
    status,
    letterhead_id: body.letterhead_id && Number(body.letterhead_id) > 0 ? Number(body.letterhead_id) : null,
    location_id: body.location_id && Number(body.location_id) > 0 ? Number(body.location_id) : null,
    contract_id: body.contract_id && Number(body.contract_id) > 0 ? Number(body.contract_id) : null,
    application_date: /^\d{4}-\d{2}-\d{2}$/.test(applicationDate) ? applicationDate : new Date().toISOString().slice(0, 10),
    recipient_name: cleanText(body.recipient_name, 200),
    recipient_address: String(body.recipient_address ?? '').trim().slice(0, 600),
    reference_number: cleanText(body.reference_number, 120),
    work_order_number: cleanText(body.work_order_number, 120),
    work_order_date: cleanText(body.work_order_date, 20),
    name_of_work: String(body.name_of_work ?? '').trim().slice(0, 500),
    subject: String(body.subject ?? '').trim().slice(0, 400),
    application_body: String(body.application_body ?? '').trim().slice(0, 5000),
    material_category: cleanText(body.material_category, 80) || 'PAINTING MATERIAL',
    pass_type,
    movement_type,
    vehicle_number: cleanText(body.vehicle_number, 40).toUpperCase(),
    driver_name: cleanText(body.driver_name, 120),
    driver_mobile: cleanText(body.driver_mobile, 30),
    driver_gate_pass_no: cleanText(body.driver_gate_pass_no, 80),
    destination_location: cleanText(body.destination_location, 240),
    expected_return_date: cleanText(body.expected_return_date, 20),
    remarks: String(body.remarks ?? '').trim().slice(0, 1000),
    signatory_name: cleanText(body.signatory_name, 140),
    signatory_designation: cleanText(body.signatory_designation, 160),
    top_margin_mm: clampMargin(body.top_margin_mm, 48, 10, 120),
    bottom_margin_mm: clampMargin(body.bottom_margin_mm, 26, 10, 80),
    left_margin_mm: clampMargin(body.left_margin_mm, 15, 8, 40),
    right_margin_mm: clampMargin(body.right_margin_mm, 15, 8, 40),
    apply_letterhead_all_pages: body.apply_letterhead_all_pages === false || body.apply_letterhead_all_pages === 0 ? 0 : 1,
  };
}

materialApplicationsRouter.post(
  '/material-applications',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialWriteAccess(req, res)) return;

    const p = extractApplicationPayload((req.body || {}) as Record<string, unknown>);
    if (req.user!.role !== 'admin' && p.contract_id && !canAccessContract(req.user!, p.contract_id)) {
      res.status(403).json({ error: 'Selected work order is outside your assigned access.' });
      return;
    }

    const items = sanitizeAndParseItems(req.body?.items, p.material_category, p.expected_return_date, p.pass_type);
    if (p.status === 'Finalized' && items.length === 0) {
      res.status(400).json({ error: 'Add at least one material item before saving the final application.' });
      return;
    }

    const appCode = `MATAPP-${p.application_date.replace(/-/g, '')}-${crypto.randomUUID().slice(0, 5).toUpperCase()}`;
    let createdId = 0;

    db.transaction(() => {
      const info = db
        .prepare(
          `INSERT INTO material_applications (
            application_code, status, letterhead_id, location_id, contract_id,
            application_date, recipient_name, recipient_address, reference_number,
            work_order_number, work_order_date, name_of_work, subject, application_body,
            material_category, pass_type, movement_type,
            vehicle_number, driver_name, driver_mobile, driver_gate_pass_no,
            destination_location, expected_return_date, remarks,
            signatory_name, signatory_designation,
            top_margin_mm, bottom_margin_mm, left_margin_mm, right_margin_mm, apply_letterhead_all_pages,
            created_by, updated_by, finalized_by, finalized_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          appCode,
          p.status,
          p.letterhead_id,
          p.location_id,
          p.contract_id,
          p.application_date,
          p.recipient_name,
          p.recipient_address,
          p.reference_number,
          p.work_order_number,
          p.work_order_date,
          p.name_of_work,
          p.subject,
          p.application_body,
          p.material_category,
          p.pass_type,
          p.movement_type,
          p.vehicle_number,
          p.driver_name,
          p.driver_mobile,
          p.driver_gate_pass_no,
          p.destination_location,
          p.expected_return_date,
          p.remarks,
          p.signatory_name,
          p.signatory_designation,
          p.top_margin_mm,
          p.bottom_margin_mm,
          p.left_margin_mm,
          p.right_margin_mm,
          p.apply_letterhead_all_pages,
          req.user!.id,
          req.user!.id,
          p.status === 'Finalized' ? req.user!.id : null,
          p.status === 'Finalized' ? new Date().toISOString() : null
        );
      createdId = Number(info.lastInsertRowid);

      const insItem = db.prepare(
        `INSERT INTO material_application_items (
          application_id, sl_no, material_item_id, category, description,
          quantity_raw, quantity_num, unit, quantity_in_words,
          returned_qty, expected_return_date, actual_return_date, return_status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '', ?)`
      );
      for (const it of items) {
        insItem.run(
          createdId,
          it.sl_no,
          it.material_item_id,
          it.category,
          it.description,
          it.quantity_raw,
          it.quantity_num,
          it.unit,
          it.quantity_in_words,
          it.expected_return_date,
          it.return_status
        );
      }
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      p.status === 'Finalized' ? 'MATERIAL_APP_FINALIZED' : 'MATERIAL_APP_DRAFT_SAVED',
      'Material Application',
      createdId,
      `${p.status} ${appCode} [${p.pass_type} / ${p.movement_type}] with ${items.length} item(s)`
    );

    const savedApp = db.prepare(`SELECT * FROM material_applications WHERE id = ?`).get(createdId);
    const savedItems = db
      .prepare(`SELECT * FROM material_application_items WHERE application_id = ? ORDER BY sl_no ASC`)
      .all(createdId);

    res.status(201).json({ ok: true, application: savedApp, items: savedItems });
  }
);

materialApplicationsRouter.put(
  '/material-applications/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialWriteAccess(req, res)) return;
    const id = Number(req.params.id);
    const existing = db
      .prepare(`SELECT * FROM material_applications WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as ApplicationDbRow | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Material application not found.' });
      return;
    }
    if (req.user!.role !== 'admin' && existing.contract_id && !canAccessContract(req.user!, existing.contract_id)) {
      res.status(403).json({ error: 'Access denied for this work order.' });
      return;
    }

    const p = extractApplicationPayload((req.body || {}) as Record<string, unknown>);
    if (req.user!.role !== 'admin' && p.contract_id && !canAccessContract(req.user!, p.contract_id)) {
      res.status(403).json({ error: 'Selected work order is outside your assigned access.' });
      return;
    }

    const items = sanitizeAndParseItems(req.body?.items, p.material_category, p.expected_return_date, p.pass_type);
    if (p.status === 'Finalized' && items.length === 0) {
      res.status(400).json({ error: 'Add at least one material item before finalizing.' });
      return;
    }

    // Preserve any verified return progress on existing items by matching row id or sl_no
    const existingItems = db
      .prepare(`SELECT * FROM material_application_items WHERE application_id = ?`)
      .all(id) as Array<{
      id: number;
      sl_no: number;
      returned_qty: number;
      actual_return_date: string;
      return_status: string;
      return_verified_by: number | null;
      return_verified_at: string | null;
      return_remarks: string;
    }>;
    const prevBySl = new Map(existingItems.map((e) => [e.sl_no, e]));

    db.transaction(() => {
      db.prepare(
        `UPDATE material_applications SET
          status = ?, letterhead_id = ?, location_id = ?, contract_id = ?,
          application_date = ?, recipient_name = ?, recipient_address = ?, reference_number = ?,
          work_order_number = ?, work_order_date = ?, name_of_work = ?, subject = ?, application_body = ?,
          material_category = ?, pass_type = ?, movement_type = ?,
          vehicle_number = ?, driver_name = ?, driver_mobile = ?, driver_gate_pass_no = ?,
          destination_location = ?, expected_return_date = ?, remarks = ?,
          signatory_name = ?, signatory_designation = ?,
          top_margin_mm = ?, bottom_margin_mm = ?, left_margin_mm = ?, right_margin_mm = ?,
          apply_letterhead_all_pages = ?,
          updated_by = ?, updated_at = datetime('now'),
          finalized_by = CASE WHEN ? = 'Finalized' THEN COALESCE(finalized_by, ?) ELSE finalized_by END,
          finalized_at = CASE WHEN ? = 'Finalized' THEN COALESCE(finalized_at, datetime('now')) ELSE finalized_at END
         WHERE id = ?`
      ).run(
        p.status,
        p.letterhead_id,
        p.location_id,
        p.contract_id,
        p.application_date,
        p.recipient_name,
        p.recipient_address,
        p.reference_number,
        p.work_order_number,
        p.work_order_date,
        p.name_of_work,
        p.subject,
        p.application_body,
        p.material_category,
        p.pass_type,
        p.movement_type,
        p.vehicle_number,
        p.driver_name,
        p.driver_mobile,
        p.driver_gate_pass_no,
        p.destination_location,
        p.expected_return_date,
        p.remarks,
        p.signatory_name,
        p.signatory_designation,
        p.top_margin_mm,
        p.bottom_margin_mm,
        p.left_margin_mm,
        p.right_margin_mm,
        p.apply_letterhead_all_pages,
        req.user!.id,
        p.status,
        req.user!.id,
        p.status,
        id
      );

      db.prepare(`DELETE FROM material_application_items WHERE application_id = ?`).run(id);
      const insItem = db.prepare(
        `INSERT INTO material_application_items (
          application_id, sl_no, material_item_id, category, description,
          quantity_raw, quantity_num, unit, quantity_in_words,
          returned_qty, expected_return_date, actual_return_date, return_status,
          return_verified_by, return_verified_at, return_remarks
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const it of items) {
        const prev = prevBySl.get(it.sl_no);
        const keptReturned = p.pass_type === 'RETURNABLE' && prev ? prev.returned_qty : 0;
        const computedRetStatus =
          p.pass_type !== 'RETURNABLE'
            ? 'N/A'
            : keptReturned >= it.quantity_num && it.quantity_num > 0
            ? 'Returned'
            : keptReturned > 0
            ? 'Partially Returned'
            : 'Pending Return';
        insItem.run(
          id,
          it.sl_no,
          it.material_item_id,
          it.category,
          it.description,
          it.quantity_raw,
          it.quantity_num,
          it.unit,
          it.quantity_in_words,
          keptReturned,
          it.expected_return_date,
          prev?.actual_return_date || '',
          computedRetStatus,
          prev?.return_verified_by || null,
          prev?.return_verified_at || null,
          prev?.return_remarks || ''
        );
      }
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      p.status === 'Finalized' ? 'MATERIAL_APP_FINALIZED' : 'MATERIAL_APP_UPDATED',
      'Material Application',
      id,
      `Updated ${existing.application_code} (${p.status}) with ${items.length} item(s)`
    );

    const savedApp = db.prepare(`SELECT * FROM material_applications WHERE id = ?`).get(id);
    const savedItems = db
      .prepare(`SELECT * FROM material_application_items WHERE application_id = ? ORDER BY sl_no ASC`)
      .all(id);

    res.json({ ok: true, application: savedApp, items: savedItems });
  }
);

materialApplicationsRouter.delete(
  '/material-applications/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    const id = Number(req.params.id);
    const existing = db
      .prepare(`SELECT * FROM material_applications WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as ApplicationDbRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Application not found.' });
      return;
    }
    if (req.user!.role !== 'admin' && (existing.status === 'Finalized' || existing.created_by !== req.user!.id)) {
      res.status(403).json({ error: 'Only Admin can archive finalized applications.' });
      return;
    }

    db.prepare(`UPDATE material_applications SET is_deleted = 1, updated_by = ?, updated_at = datetime('now') WHERE id = ?`).run(
      req.user!.id,
      id
    );
    checkpointDatabase();
    logActivity(req.user, 'MATERIAL_APP_ARCHIVED', 'Material Application', id, `Archived ${existing.application_code}`);
    res.json({ ok: true });
  }
);

// ==================== VERIFIED RETURN TRACKING FOR RETURNABLE APPLICATIONS ====================

materialApplicationsRouter.post(
  '/material-applications/:id/items/:itemId/record-return',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (!checkMaterialWriteAccess(req, res)) return;
    const appId = Number(req.params.id);
    const itemId = Number(req.params.itemId);

    const appRow = db
      .prepare(`SELECT * FROM material_applications WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(appId) as ApplicationDbRow | undefined;
    if (!appRow) {
      res.status(404).json({ error: 'Material application not found.' });
      return;
    }
    if (req.user!.role !== 'admin' && appRow.contract_id && !canAccessContract(req.user!, appRow.contract_id)) {
      res.status(403).json({ error: 'Access denied for this work order.' });
      return;
    }
    if (appRow.pass_type !== 'RETURNABLE') {
      res.status(400).json({ error: 'Returns can only be recorded for RETURNABLE material passes.' });
      return;
    }

    const item = db
      .prepare(`SELECT * FROM material_application_items WHERE id = ? AND application_id = ?`)
      .get(itemId, appId) as
      | {
          id: number;
          description: string;
          quantity_num: number;
          returned_qty: number;
          unit: string;
        }
      | undefined;
    if (!item) {
      res.status(404).json({ error: 'Material item not found in this application.' });
      return;
    }

    const addQty = Number(req.body?.returned_qty);
    if (!Number.isFinite(addQty) || addQty <= 0) {
      res.status(400).json({ error: 'Returned quantity must be a positive number.' });
      return;
    }
    const outstanding = Math.max(0, Math.round((item.quantity_num - item.returned_qty) * 1000) / 1000);
    if (addQty > outstanding + 0.0001) {
      res.status(400).json({ error: `Cannot return ${addQty} ${item.unit}; only ${outstanding} ${item.unit} outstanding.` });
      return;
    }

    const actualReturnDate =
      cleanText(req.body?.actual_return_date, 20) || new Date().toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(actualReturnDate)) {
      res.status(400).json({ error: 'Valid Actual Return Date (YYYY-MM-DD) is required.' });
      return;
    }
    const remarks = cleanText(req.body?.remarks, 400);
    const newReturnedTotal = Math.round((item.returned_qty + addQty) * 1000) / 1000;
    const newStatus = newReturnedTotal >= item.quantity_num - 0.0001 ? 'Returned' : 'Partially Returned';

    db.transaction(() => {
      db.prepare(
        `UPDATE material_application_items
         SET returned_qty = ?, actual_return_date = ?, return_status = ?,
             return_verified_by = ?, return_verified_at = datetime('now'),
             return_remarks = CASE WHEN ? != '' THEN ? ELSE return_remarks END
         WHERE id = ?`
      ).run(newReturnedTotal, actualReturnDate, newStatus, req.user!.id, remarks, remarks, itemId);

      db.prepare(
        `INSERT INTO material_application_return_logs (
          application_id, application_item_id, returned_qty, actual_return_date, remarks, verified_by, verified_by_name
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(appId, itemId, addQty, actualReturnDate, remarks, req.user!.id, req.user!.full_name || req.user!.email);
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      'MATERIAL_APP_RETURN_VERIFIED',
      'Material Application',
      appId,
      `Verified return of ${addQty} ${item.unit} for "${item.description.slice(0, 60)}" on ${appRow.application_code} (${newStatus})`
    );

    const updatedItems = db
      .prepare(`SELECT * FROM material_application_items WHERE application_id = ? ORDER BY sl_no ASC`)
      .all(appId);
    const returnLogs = db
      .prepare(`SELECT * FROM material_application_return_logs WHERE application_id = ? ORDER BY id DESC`)
      .all(appId);

    res.json({ ok: true, items: updatedItems, return_logs: returnLogs });
  }
);

// ==================== A4 PDF PREVIEW & PERSISTENT GENERATION ====================

materialApplicationsRouter.post(
  '/material-applications/preview-pdf',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res: Response) => {
    if (!checkMaterialReadAccess(req, res)) return;
    try {
      const p = extractApplicationPayload((req.body || {}) as Record<string, unknown>);
      const items = sanitizeAndParseItems(req.body?.items, p.material_category, p.expected_return_date, p.pass_type);
      const lhAsset = loadLetterheadAsset(p.letterhead_id, req);

      const pdfInput: MaterialApplicationPdfInput = {
        application_code: cleanText(req.body?.application_code, 60) || undefined,
        application_date: p.application_date,
        recipient_name: p.recipient_name,
        recipient_address: p.recipient_address,
        reference_number: p.reference_number,
        work_order_number: p.work_order_number,
        work_order_date: p.work_order_date,
        name_of_work: p.name_of_work,
        subject: p.subject,
        application_body: p.application_body,
        material_category: p.material_category,
        pass_type: p.pass_type,
        movement_type: p.movement_type,
        vehicle_number: p.vehicle_number,
        driver_name: p.driver_name,
        driver_mobile: p.driver_mobile,
        driver_gate_pass_no: p.driver_gate_pass_no,
        destination_location: p.destination_location,
        expected_return_date: p.expected_return_date,
        remarks: p.remarks,
        signatory_name: p.signatory_name,
        signatory_designation: p.signatory_designation,
        top_margin_mm: p.top_margin_mm,
        bottom_margin_mm: p.bottom_margin_mm,
        left_margin_mm: p.left_margin_mm,
        right_margin_mm: p.right_margin_mm,
        apply_letterhead_all_pages: p.apply_letterhead_all_pages === 1,
        items,
      };

      const { buffer, pageCount } = await generateMaterialApplicationPdfBuffer(pdfInput, lhAsset);
      const safeFile = `Material-Application-${p.application_date}.pdf`;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${safeFile}"`);
      res.setHeader('X-PDF-Page-Count', String(pageCount));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buffer);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate A4 PDF preview' });
    }
  }
);

materialApplicationsRouter.post(
  '/material-applications/:id/generate-pdf',
  requireAuth,
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res: Response) => {
    if (!checkMaterialReadAccess(req, res)) return;
    const id = Number(req.params.id);
    const appRow = db
      .prepare(`SELECT * FROM material_applications WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as ApplicationDbRow | undefined;

    if (!appRow) {
      res.status(404).json({ error: 'Material application not found.' });
      return;
    }
    if (req.user!.role !== 'admin' && appRow.contract_id && !canAccessContract(req.user!, appRow.contract_id)) {
      res.status(403).json({ error: 'Access denied for this work order.' });
      return;
    }

    const items = db
      .prepare(`SELECT * FROM material_application_items WHERE application_id = ? ORDER BY sl_no ASC, id ASC`)
      .all(id) as Array<{
      sl_no: number;
      description: string;
      quantity_raw: string;
      unit: string;
      quantity_in_words: string;
    }>;

    try {
      const lhAsset = loadLetterheadAsset(appRow.letterhead_id, req);
      const { buffer, pageCount } = await generateMaterialApplicationPdfBuffer(
        {
          application_code: appRow.application_code,
          application_date: appRow.application_date,
          recipient_name: appRow.recipient_name,
          recipient_address: appRow.recipient_address,
          reference_number: appRow.reference_number,
          work_order_number: appRow.work_order_number,
          work_order_date: appRow.work_order_date,
          name_of_work: appRow.name_of_work,
          subject: appRow.subject,
          application_body: appRow.application_body,
          material_category: appRow.material_category,
          pass_type: appRow.pass_type,
          movement_type: appRow.movement_type,
          vehicle_number: appRow.vehicle_number,
          driver_name: appRow.driver_name,
          driver_mobile: appRow.driver_mobile,
          driver_gate_pass_no: appRow.driver_gate_pass_no,
          destination_location: appRow.destination_location,
          expected_return_date: appRow.expected_return_date,
          remarks: appRow.remarks,
          signatory_name: appRow.signatory_name,
          signatory_designation: appRow.signatory_designation,
          top_margin_mm: appRow.top_margin_mm,
          bottom_margin_mm: appRow.bottom_margin_mm,
          left_margin_mm: appRow.left_margin_mm,
          right_margin_mm: appRow.right_margin_mm,
          apply_letterhead_all_pages: appRow.apply_letterhead_all_pages === 1,
          items,
        },
        lhAsset
      );

      const safeFileName = `${appRow.application_code}.pdf`;
      const pseudoFile = {
        originalname: safeFileName,
        mimetype: 'application/pdf',
        buffer,
        size: buffer.length,
      } as Express.Multer.File;

      const savedPdf = savePrivateFile({
        file: pseudoFile,
        module: 'material_application_pdf',
        uploadedBy: req.user!.id,
        locationId: appRow.location_id,
        contractId: appRow.contract_id,
        workOrderNumber: appRow.work_order_number,
      });

      db.prepare(
        `UPDATE material_applications
         SET pdf_file_id = ?, pdf_generated_at = datetime('now'), updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(savedPdf.id, req.user!.id, id);

      checkpointDatabase();
      logActivity(
        req.user,
        'MATERIAL_APP_PDF_GENERATED',
        'Material Application',
        id,
        `Generated A4 PDF (${pageCount} page(s)) for ${appRow.application_code}`
      );

      if (String(req.query.stream || '') === '1') {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
        res.setHeader('X-PDF-Page-Count', String(pageCount));
        res.setHeader('X-PDF-File-Id', savedPdf.id);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.send(buffer);
        return;
      }

      res.json({
        ok: true,
        pdf_file_id: savedPdf.id,
        file_name: safeFileName,
        page_count: pageCount,
      });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate A4 PDF' });
    }
  }
);
