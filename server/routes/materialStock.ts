import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { GoogleGenAI, Type } from '@google/genai';
import { extractText } from 'unpdf';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessContract,
  hasSupervisorPermission,
  isSupervisorUser,
  logActivity,
  requireAuth,
  requireRole,
  resolveContractLocationId,
  type AuthedRequest,
} from '../auth.ts';
import { savePrivateFile } from '../fileStorage.ts';

export const materialStockRouter = Router();

// Safe non-destructive schema migration: ensure material_items has contract_id for strict Work-Order isolation
try {
  const cols = db.prepare(`PRAGMA table_info(material_items)`).all() as Array<{ name: string }>;
  if (cols.length > 0 && !cols.some((c) => c.name === 'contract_id')) {
    db.exec(`ALTER TABLE material_items ADD COLUMN contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_material_items_contract ON material_items(contract_id)`);
  }
} catch {
  // Ignore if table not yet initialized
}

const ALLOWED_MAT_DOC_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.xls', '.xlsx', '.csv']);
const materialDocUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
});

function materialWorkOrderScopeSql(req: AuthedRequest, contractCol: string): { clause: string; params: unknown[] } {
  const params: unknown[] = [];
  const clause = buildWorkOrderScopeSql(req.user!, contractCol, params);
  return { clause, params };
}

function roundQty(v: number): number {
  return Math.round((Number(v) || 0) * 1000) / 1000;
}

function computeStockStatus(available: number, minStockLevel: number): 'In Stock' | 'Low Stock' | 'Out of Stock' | 'Negative Stock' {
  if (available < 0) return 'Negative Stock';
  if (available === 0) return 'Out of Stock';
  if (minStockLevel > 0 && available <= minStockLevel) return 'Low Stock';
  return 'In Stock';
}

function generateMaterialCode(name: string, locationId: number): string {
  const prefix =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 4) || 'MAT';
  const row = db
    .prepare(`SELECT COUNT(*) as cnt FROM material_items WHERE location_id = ?`)
    .get(locationId) as { cnt: number };
  const seq = String(Number(row?.cnt || 0) + 1).padStart(4, '0');
  return `${prefix}-${locationId}-${seq}`;
}

/**
 * Non-destructive reconciliation: if pre-existing entries exist in the legacy `materials` table
 * that are not yet reflected in `material_stock_transactions`, mirror them cleanly into
 * `material_items` + `material_stock_transactions` using deterministic fingerprints so zero
 * historical material entries are ever lost or double-counted.
 */
function ensureLegacyMaterialsReconciled(): void {
  const legacyRows = db
    .prepare(
      `SELECT id, location_id, contract_id, entry_type, description, quantity, unit, unit_rate,
              entry_date, supplier, challan_number, amount, transfer_group_id, counterpart_location_id,
              remarks, created_by, created_at
       FROM materials
       WHERE COALESCE(is_deleted, 0) = 0
       ORDER BY id ASC`
    )
    .all() as Array<{
    id: number;
    location_id: number;
    contract_id: number | null;
    entry_type: string;
    description: string;
    quantity: number;
    unit: string;
    unit_rate: number;
    entry_date: string;
    supplier: string;
    challan_number: string;
    amount: number;
    transfer_group_id: string;
    counterpart_location_id: number | null;
    remarks: string;
    created_by: number | null;
    created_at: string;
  }>;

  if (legacyRows.length === 0) return;

  const mapType = (t: string): 'Received' | 'Issued' | 'Returned' | 'Transfer Out' | 'Transfer In' => {
    if (t === 'Inward') return 'Received';
    if (t === 'Return') return 'Returned';
    if (t === 'Transfer Out') return 'Transfer Out';
    if (t === 'Transfer In') return 'Transfer In';
    return 'Issued'; // Outward / Consumption
  };

  const checkFp = db.prepare(`SELECT id FROM material_stock_transactions WHERE fingerprint = ? LIMIT 1`);
  const findItem = db.prepare(
    `SELECT id FROM material_items
     WHERE location_id = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
       AND LOWER(name) = LOWER(?) AND LOWER(unit) = LOWER(?) AND COALESCE(is_deleted, 0) = 0
     LIMIT 1`
  );
  const insertItem = db.prepare(
    `INSERT INTO material_items (material_code, name, category, location_id, contract_id, opening_stock, min_stock_level, unit, created_by, updated_by, created_at, updated_at)
     VALUES (?, ?, 'General', ?, ?, 0, 0, ?, ?, ?, ?, ?)`
  );
  const insertTx = db.prepare(
    `INSERT INTO material_stock_transactions (
      material_item_id, location_id, contract_id, transaction_type, quantity, unit, unit_rate, amount,
      supplier_name, invoice_number, transaction_date, target_location_id, linked_transfer_id,
      remarks, approval_status, fingerprint, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Approved', ?, ?, ?)`
  );

  let changed = false;
  db.transaction(() => {
    for (const row of legacyRows) {
      const fp = `legacy_material_${row.id}`;
      if (checkFp.get(fp)) continue;

      const name = String(row.description || 'Material Item').trim().slice(0, 140);
      const unit = String(row.unit || 'Nos').trim().slice(0, 30) || 'Nos';
      let item = findItem.get(row.location_id, row.contract_id, name, unit) as { id: number } | undefined;
      if (!item) {
        const code = generateMaterialCode(name, row.location_id);
        const info = insertItem.run(
          code,
          name,
          row.location_id,
          row.contract_id,
          unit,
          row.created_by,
          row.created_by,
          row.created_at || new Date().toISOString(),
          row.created_at || new Date().toISOString()
        );
        item = { id: Number(info.lastInsertRowid) };
      }

      insertTx.run(
        item.id,
        row.location_id,
        row.contract_id,
        mapType(row.entry_type),
        Math.abs(Number(row.quantity || 0)),
        unit,
        Number(row.unit_rate || 0),
        Number(row.amount || 0),
        row.supplier || '',
        row.challan_number || '',
        row.entry_date || new Date().toISOString().slice(0, 10),
        row.counterpart_location_id,
        row.transfer_group_id || '',
        row.remarks || '',
        fp,
        row.created_by,
        row.created_at || new Date().toISOString()
      );
      changed = true;
    }
  })();

  if (changed) checkpointDatabase();
}

// ================= MATERIAL STOCK OVERVIEW (DASHBOARD + FULL STOCK TABLE) =================

materialStockRouter.get(
  '/material-stock/overview',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user) && !hasSupervisorPermission(req.user, 'can_view_materials')) {
      res.status(403).json({ error: 'Material Stock access is not enabled for your Supervisor account.' });
      return;
    }

    try {
      ensureLegacyMaterialsReconciled();
    } catch {
      // non-fatal guard
    }

    const scope = materialWorkOrderScopeSql(req, 'mi.contract_id');
    const params: unknown[] = [...scope.params];
    let itemWhere = `COALESCE(mi.is_deleted, 0) = 0 AND ${scope.clause}`;

    if (req.query.location_id) {
      itemWhere += ' AND mi.location_id = ?';
      params.push(Number(req.query.location_id));
    }
    if (req.query.contract_id) {
      const reqConId = Number(req.query.contract_id);
      if (req.user!.role !== 'admin' && !canAccessContract(req.user!, reqConId)) {
        res.status(403).json({ error: 'Access denied for the requested work order.' });
        return;
      }
      itemWhere += ' AND mi.contract_id = ?';
      params.push(reqConId);
    }

    const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim() : '';
    if (categoryFilter && categoryFilter !== 'All') {
      itemWhere += ' AND LOWER(mi.category) = LOWER(?)';
      params.push(categoryFilter);
    }

    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    if (search) {
      const like = `%${search}%`;
      itemWhere += ` AND (LOWER(mi.name) LIKE ? OR LOWER(mi.material_code) LIKE ? OR LOWER(mi.category) LIKE ? OR LOWER(l.name) LIKE ? OR LOWER(COALESCE(c.work_order_number, '')) LIKE ?)`;
      params.push(like, like, like, like, like);
    }

    const dateFrom = typeof req.query.date_from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date_from)
      ? req.query.date_from
      : '';
    const dateTo = typeof req.query.date_to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date_to)
      ? req.query.date_to
      : '';

    const items = db
      .prepare(
        `SELECT mi.id, mi.material_code, mi.name, mi.category, mi.location_id, mi.contract_id,
                l.name as location_name, c.work_order_number,
                mi.opening_stock, mi.min_stock_level, mi.unit, mi.remarks, mi.created_at, mi.updated_at
         FROM material_items mi
         JOIN locations l ON l.id = mi.location_id
         LEFT JOIN contracts c ON c.id = mi.contract_id
         WHERE ${itemWhere}
         ORDER BY l.name ASC, mi.name ASC`
      )
      .all(...params) as Array<{
      id: number;
      material_code: string;
      name: string;
      category: string;
      location_id: number;
      contract_id: number | null;
      location_name: string;
      work_order_number: string | null;
      opening_stock: number;
      min_stock_level: number;
      unit: string;
      remarks: string;
      created_at: string;
      updated_at: string;
    }>;

    // Fetch all approved non-deleted transactions for these items
    const txByItem = new Map<
      number,
      {
        totalReceived: number;
        totalIssued: number;
        totalReturned: number;
        totalAdjustments: number;
        periodReceived: number;
        periodIssued: number;
        lastTxAt: string | null;
      }
    >();

    if (items.length > 0) {
      const itemIds = items.map((i) => i.id);
      const txs = db
        .prepare(
          `SELECT material_item_id, transaction_type, quantity, transaction_date, created_at
           FROM material_stock_transactions
           WHERE material_item_id IN (${itemIds.map(() => '?').join(',')})
             AND COALESCE(is_deleted, 0) = 0
             AND approval_status = 'Approved'`
        )
        .all(...itemIds) as Array<{
        material_item_id: number;
        transaction_type: string;
        quantity: number;
        transaction_date: string;
        created_at: string;
      }>;

      for (const tx of txs) {
        const agg = txByItem.get(tx.material_item_id) || {
          totalReceived: 0,
          totalIssued: 0,
          totalReturned: 0,
          totalAdjustments: 0,
          periodReceived: 0,
          periodIssued: 0,
          lastTxAt: null,
        };
        const q = Number(tx.quantity || 0);
        const inPeriod =
          (!dateFrom || tx.transaction_date >= dateFrom) && (!dateTo || tx.transaction_date <= dateTo);

        const isSiteFiltered = Boolean(req.query.location_id);
        if (tx.transaction_type === 'Received' || tx.transaction_type === 'Transfer In') {
          agg.totalReceived += Math.abs(q);
          if (inPeriod && (isSiteFiltered || tx.transaction_type === 'Received')) {
            agg.periodReceived += Math.abs(q);
          }
        } else if (tx.transaction_type === 'Issued' || tx.transaction_type === 'Transfer Out') {
          agg.totalIssued += Math.abs(q);
          if (inPeriod && (isSiteFiltered || tx.transaction_type === 'Issued')) {
            agg.periodIssued += Math.abs(q);
          }
        } else if (tx.transaction_type === 'Returned') {
          agg.totalReturned += Math.abs(q);
        } else if (tx.transaction_type === 'Adjustment') {
          agg.totalAdjustments += q; // signed adjustment
        }

        const stamp = tx.created_at || tx.transaction_date;
        if (!agg.lastTxAt || stamp > agg.lastTxAt) {
          agg.lastTxAt = stamp;
        }
        txByItem.set(tx.material_item_id, agg);
      }
    }

    const availableByUnit: Record<string, number> = {};
    const receivedByUnit: Record<string, number> = {};
    const issuedByUnit: Record<string, number> = {};
    const siteMap = new Map<
      number,
      {
        location_id: number;
        location_name: string;
        item_count: number;
        low_stock_count: number;
        out_of_stock_count: number;
        negative_stock_count: number;
        available_by_unit: Record<string, number>;
      }
    >();

    const computedRows = items.map((item) => {
      const agg = txByItem.get(item.id) || {
        totalReceived: 0,
        totalIssued: 0,
        totalReturned: 0,
        totalAdjustments: 0,
        periodReceived: 0,
        periodIssued: 0,
        lastTxAt: null,
      };
      const opening = roundQty(item.opening_stock);
      const received = roundQty(agg.totalReceived);
      const issued = roundQty(agg.totalIssued);
      const returned = roundQty(agg.totalReturned);
      const adjustments = roundQty(agg.totalAdjustments);
      // Exact formula: Available = Opening + Received - Issued + Returns ± Approved Adjustments
      const available = roundQty(opening + received - issued + returned + adjustments);
      const minLevel = roundQty(item.min_stock_level);
      const status = computeStockStatus(available, minLevel);
      const unitKey = item.unit || 'Nos';

      availableByUnit[unitKey] = roundQty((availableByUnit[unitKey] || 0) + available);
      receivedByUnit[unitKey] = roundQty((receivedByUnit[unitKey] || 0) + roundQty(agg.periodReceived));
      issuedByUnit[unitKey] = roundQty((issuedByUnit[unitKey] || 0) + roundQty(agg.periodIssued));

      const siteEntry = siteMap.get(item.location_id) || {
        location_id: item.location_id,
        location_name: item.location_name,
        item_count: 0,
        low_stock_count: 0,
        out_of_stock_count: 0,
        negative_stock_count: 0,
        available_by_unit: {},
      };
      siteEntry.item_count += 1;
      if (status === 'Low Stock') siteEntry.low_stock_count += 1;
      if (status === 'Out of Stock') siteEntry.out_of_stock_count += 1;
      if (status === 'Negative Stock') siteEntry.negative_stock_count += 1;
      siteEntry.available_by_unit[unitKey] = roundQty((siteEntry.available_by_unit[unitKey] || 0) + available);
      siteMap.set(item.location_id, siteEntry);

      return {
        id: item.id,
        material_name: item.name,
        material_code: item.material_code,
        category: item.category,
        location_id: item.location_id,
        location_name: item.location_name,
        contract_id: item.contract_id,
        work_order_number: item.work_order_number || '',
        opening_stock: opening,
        received_qty: received,
        issued_qty: issued,
        returned_qty: returned,
        adjustments_qty: adjustments,
        available_stock: available,
        min_stock_level: minLevel,
        unit: unitKey,
        last_updated: agg.lastTxAt || item.updated_at || item.created_at,
        stock_status: status,
        remarks: item.remarks,
        period_received_qty: roundQty(agg.periodReceived),
        period_issued_qty: roundQty(agg.periodIssued),
      };
    });

    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const filteredRows =
      statusFilter && ['In Stock', 'Low Stock', 'Out of Stock', 'Negative Stock'].includes(statusFilter)
        ? computedRows.filter((r) => r.stock_status === statusFilter)
        : computedRows;

    const lowStockAlerts = computedRows.filter((r) => r.stock_status === 'Low Stock');
    const outOfStockAlerts = computedRows.filter((r) => r.stock_status === 'Out of Stock');
    const negativeStockAlerts = computedRows.filter((r) => r.stock_status === 'Negative Stock');

    const categories = Array.from(new Set(computedRows.map((r) => r.category).filter(Boolean))).sort();

    res.json({
      is_empty: computedRows.length === 0,
      summary: {
        total_items: computedRows.length,
        available_by_unit: availableByUnit,
        received_by_unit: receivedByUnit,
        issued_by_unit: issuedByUnit,
        low_stock_count: lowStockAlerts.length,
        out_of_stock_count: outOfStockAlerts.length,
        negative_stock_count: negativeStockAlerts.length,
      },
      site_breakdown: Array.from(siteMap.values()),
      alerts: [...negativeStockAlerts, ...outOfStockAlerts, ...lowStockAlerts],
      items: filteredRows,
      categories,
      permissions: {
        can_manage_items: req.user!.role === 'admin' || !isSupervisorUser(req.user),
        can_record_transactions:
          req.user!.role === 'admin' ||
          !isSupervisorUser(req.user) ||
          hasSupervisorPermission(req.user, 'can_record_material_issue'),
      },
    });
  }
);

// ================= CREATE MATERIAL ITEM MASTER =================

materialStockRouter.post(
  '/material-stock/items',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Only Admin or Location Manager can create new material master items.' });
      return;
    }

    const name = String(req.body?.name || '').trim().slice(0, 140);
    const rawCode = String(req.body?.material_code || '').trim().toUpperCase().slice(0, 40);
    const category = String(req.body?.category || 'General').trim().slice(0, 80) || 'General';
    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let locationId = req.body?.location_id ? Number(req.body.location_id) : 0;
    const openingStock = roundQty(Number(req.body?.opening_stock || 0));
    const minStockLevel = Math.max(0, roundQty(Number(req.body?.min_stock_level || 0)));
    const unit = String(req.body?.unit || 'Nos').trim().slice(0, 30) || 'Nos';
    const remarks = String(req.body?.remarks || '').trim().slice(0, 400);

    if (!name || name.length < 2) {
      res.status(400).json({ error: 'Material Name is required (at least 2 characters).' });
      return;
    }
    if (req.user!.role !== 'admin') {
      if (!contractId || !canAccessContract(req.user!, contractId)) {
        res.status(403).json({ error: 'You must select one of your assigned Work Orders.' });
        return;
      }
      locationId = resolveContractLocationId(contractId) ?? locationId;
    } else if (contractId && !locationId) {
      locationId = resolveContractLocationId(contractId) ?? locationId;
    }
    if (!Number.isInteger(locationId) || locationId <= 0) {
      res.status(400).json({ error: 'Valid Site/Location or Work Order is required.' });
      return;
    }

    const materialCode = rawCode || generateMaterialCode(name, locationId);

    const dup = db
      .prepare(
        `SELECT id FROM material_items
         WHERE location_id = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0) AND LOWER(material_code) = LOWER(?) AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`
      )
      .get(locationId, contractId, materialCode);
    if (dup) {
      res.status(409).json({ error: `Material code "${materialCode}" already exists for this work order/site.` });
      return;
    }

    const info = db
      .prepare(
        `INSERT INTO material_items (
          material_code, name, category, location_id, contract_id, opening_stock, min_stock_level, unit, remarks,
          created_by, updated_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
      )
      .run(materialCode, name, category, locationId, contractId, openingStock, minStockLevel, unit, remarks, req.user!.id, req.user!.id);

    checkpointDatabase();
    const item = db.prepare(`SELECT * FROM material_items WHERE id = ?`).get(info.lastInsertRowid);
    logActivity(
      req.user,
      'MATERIAL_ITEM_CREATED',
      'Material Stock',
      info.lastInsertRowid,
      `Added material master ${name} (${materialCode}, ${unit}) with opening stock ${openingStock}`
    );
    res.status(201).json({ item });
  }
);

// ================= UPDATE MATERIAL ITEM MASTER =================

materialStockRouter.patch(
  '/material-stock/items/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Only Admin or Location Manager can edit material master items.' });
      return;
    }

    const id = Number(req.params.id);
    const existing = db
      .prepare(`SELECT * FROM material_items WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(id) as
      | {
          id: number;
          material_code: string;
          name: string;
          category: string;
          location_id: number;
          contract_id: number | null;
          opening_stock: number;
          min_stock_level: number;
          unit: string;
          remarks: string;
          row_version?: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Material item not found' });
      return;
    }
    if (!canAccessContract(req.user!, existing.contract_id)) {
      res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order.' });
      return;
    }

    const expectedVersionRaw =
      req.body?.expected_version !== undefined ? req.body.expected_version : req.body?.row_version;
    const expectedVersion = expectedVersionRaw !== undefined && expectedVersionRaw !== null && expectedVersionRaw !== ''
      ? Number(expectedVersionRaw)
      : null;
    const currentVersion = Number(existing.row_version || 1);
    if (expectedVersion !== null && Number.isFinite(expectedVersion) && expectedVersion !== currentVersion) {
      res.status(409).json({
        error: 'This material item was updated by another user. Reload the latest version before saving.',
        code: 'VERSION_CONFLICT',
        current_version: currentVersion,
      });
      return;
    }

    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 140) : existing.name;
    const category = req.body?.category !== undefined ? String(req.body.category).trim().slice(0, 80) : existing.category;
    const openingStock =
      req.body?.opening_stock !== undefined ? roundQty(Number(req.body.opening_stock)) : existing.opening_stock;
    const minStockLevel =
      req.body?.min_stock_level !== undefined
        ? Math.max(0, roundQty(Number(req.body.min_stock_level)))
        : existing.min_stock_level;
    const unit = req.body?.unit !== undefined ? String(req.body.unit).trim().slice(0, 30) : existing.unit;
    const remarks = req.body?.remarks !== undefined ? String(req.body.remarks).trim().slice(0, 400) : existing.remarks;

    db.prepare(
      `UPDATE material_items
       SET name = ?, category = ?, opening_stock = ?, min_stock_level = ?, unit = ?, remarks = ?,
           row_version = COALESCE(row_version, 1) + 1,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(name, category, openingStock, minStockLevel, unit, remarks, req.user!.id, id);

    checkpointDatabase();
    const updated = db.prepare(`SELECT * FROM material_items WHERE id = ?`).get(id);
    logActivity(req.user, 'MATERIAL_ITEM_UPDATED', 'Material Stock', id, `Updated material ${name} (${existing.material_code})`);
    res.json({ item: updated });
  }
);

// ================= RECORD MATERIAL STOCK TRANSACTION (RECEIVED / ISSUED / RETURNED / ADJUSTMENT / TRANSFER) =================

materialStockRouter.post(
  '/material-stock/transactions',
  requireAuth,
  requireRole('admin', 'manager'),
  materialDocUpload.single('proof_file'),
  (req: AuthedRequest, res: Response) => {
    const isSup = isSupervisorUser(req.user);
    if (isSup && !hasSupervisorPermission(req.user, 'can_record_material_issue')) {
      res.status(403).json({ error: 'Your Supervisor account does not have permission to record material transactions.' });
      return;
    }

    const materialItemId = Number(req.body?.material_item_id);
    const txType = String(req.body?.transaction_type || '').trim();
    const rawQty = Number(req.body?.quantity);
    const unitRate = Math.max(0, Number(req.body?.unit_rate || 0));
    const supplierName = String(req.body?.supplier_name || '').trim().slice(0, 140);
    const invoiceNumber = String(req.body?.invoice_number || '').trim().slice(0, 100);
    const transactionDate =
      String(req.body?.transaction_date || '').trim() || new Date().toISOString().slice(0, 10);
    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    const workerId = req.body?.worker_id ? Number(req.body.worker_id) : null;
    const targetLocationId = req.body?.target_location_id ? Number(req.body.target_location_id) : null;
    const remarks = String(req.body?.remarks || '').trim().slice(0, 400);
    const clientNonce = String(req.body?.request_id || '').trim();

    if (!Number.isInteger(materialItemId) || materialItemId <= 0) {
      res.status(400).json({ error: 'Please select a valid Material Item.' });
      return;
    }
    if (!['Received', 'Issued', 'Returned', 'Adjustment', 'Transfer'].includes(txType)) {
      res.status(400).json({ error: 'Transaction type must be Received, Issued, Returned, Adjustment, or Transfer.' });
      return;
    }
    if (isSup && !['Issued', 'Returned'].includes(txType)) {
      res.status(403).json({ error: 'Supervisors can only record Issued or Returned material entries.' });
      return;
    }
    if (txType === 'Adjustment' && req.user!.role !== 'admin') {
      res.status(403).json({ error: 'Only Admin can post approved Stock Adjustments.' });
      return;
    }
    if (!Number.isFinite(rawQty) || rawQty === 0) {
      res.status(400).json({ error: 'Quantity must be a non-zero number.' });
      return;
    }
    if (txType !== 'Adjustment' && rawQty < 0) {
      res.status(400).json({ error: 'Quantity must be greater than 0 (only Adjustments may be negative).' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) {
      res.status(400).json({ error: 'Valid transaction date (YYYY-MM-DD) is required.' });
      return;
    }

    const item = db
      .prepare(
        `SELECT mi.*, l.name as location_name
         FROM material_items mi
         JOIN locations l ON l.id = mi.location_id
         WHERE mi.id = ? AND COALESCE(mi.is_deleted, 0) = 0`
      )
      .get(materialItemId) as
      | {
          id: number;
          material_code: string;
          name: string;
          category: string;
          location_id: number;
          contract_id: number | null;
          location_name: string;
          opening_stock: number;
          min_stock_level: number;
          unit: string;
        }
      | undefined;

    if (!item) {
      res.status(404).json({ error: 'Material item not found.' });
      return;
    }
    if (!canAccessContract(req.user!, item.contract_id)) {
      res.status(403).json({ error: 'You do not have access to this material item (outside your assigned work orders).' });
      return;
    }
    if (req.user!.role !== 'admin' && contractId && !canAccessContract(req.user!, contractId)) {
      res.status(403).json({ error: 'You do not have access to the selected work order.' });
      return;
    }

    if (txType === 'Transfer') {
      if (!targetLocationId || !Number.isInteger(targetLocationId) || targetLocationId === item.location_id) {
        res.status(400).json({ error: 'Select a different destination Site/Location for inter-site Transfer.' });
        return;
      }
      if (req.user!.role !== 'admin') {
        const targetContractId = req.body?.target_contract_id ? Number(req.body.target_contract_id) : null;
        if (!targetContractId || !canAccessContract(req.user!, targetContractId)) {
          res.status(403).json({ error: 'Only Admin or users assigned to the destination Work Order can perform inter-site transfers.' });
          return;
        }
      }
      const destLoc = db.prepare(`SELECT id FROM locations WHERE id = ? AND COALESCE(is_deleted, 0) = 0`).get(targetLocationId);
      if (!destLoc) {
        res.status(404).json({ error: 'Destination site/location not found.' });
        return;
      }
    }

    if (req.file) {
      const ext = path.extname(req.file.originalname || '').toLowerCase();
      if (!ALLOWED_MAT_DOC_EXTS.has(ext)) {
        res.status(400).json({ error: 'Invoice/Challan attachment must be PDF, JPG, PNG, WebP, XLS, XLSX, or CSV.' });
        return;
      }
    }

    let proofFileId: string | null = null;
    if (req.file) {
      try {
        const saved = savePrivateFile({
          file: req.file,
          module: 'material_doc',
          uploadedBy: req.user!.id,
          locationId: item.location_id,
          contractId,
          locationLabel: item.location_name,
        });
        proofFileId = saved.id;
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store invoice/challan attachment' });
        return;
      }
    }

    const qty = roundQty(rawQty);
    const amount = Math.round(Math.abs(qty) * unitRate * 100) / 100;
    const headerIdem = String(req.headers['x-idempotency-key'] || '').trim();
    const effectiveNonce = (clientNonce || headerIdem).slice(0, 120);
    const allowNegativeOverride =
      req.user!.role === 'admin' &&
      (req.body?.allow_negative_override === true ||
        String(req.body?.allow_negative_override || '').toLowerCase() === 'true');

    // 1. Idempotent replay when client supplies request_id / X-Idempotency-Key
    if (effectiveNonce) {
      const nonceFp = crypto.createHash('sha256').update(`nonce:${effectiveNonce}`).digest('hex').slice(0, 40);
      const existingByNonce = db
        .prepare(
          `SELECT id, linked_transfer_id FROM material_stock_transactions
           WHERE fingerprint IN (?, ?) AND COALESCE(is_deleted, 0) = 0
           LIMIT 1`
        )
        .get(nonceFp, `${nonceFp}_out`) as { id: number; linked_transfer_id: string } | undefined;
      if (existingByNonce) {
        const replayTx = db.prepare(`SELECT * FROM material_stock_transactions WHERE id = ?`).get(existingByNonce.id);
        res.status(200).json({
          id: existingByNonce.id,
          idempotent_replay: true,
          linked_transfer_id: existingByNonce.linked_transfer_id || '',
          transaction: replayTx,
        });
        return;
      }
    }

    // 2. Invoice duplicate guard (same item + same invoice + same quantity on Received)
    if (txType === 'Received' && invoiceNumber) {
      const invoiceDup = db
        .prepare(
          `SELECT id FROM material_stock_transactions
           WHERE material_item_id = ? AND transaction_type = 'Received'
             AND LOWER(invoice_number) = LOWER(?) AND ABS(quantity - ?) < 0.0001
             AND COALESCE(is_deleted, 0) = 0
           LIMIT 1`
        )
        .get(item.id, invoiceNumber, Math.abs(qty));
      if (invoiceDup) {
        res.status(409).json({
          error: `Duplicate invoice entry prevented: invoice "${invoiceNumber}" for this item and quantity is already recorded.`,
        });
        return;
      }
    }

    // 3. Rapid double-click guard (15-second window; allows legitimate same-day repeat issues with blank remarks)
    const dbTxTypeForCheck = txType === 'Transfer' ? 'Transfer Out' : txType;
    const rapidDup = db
      .prepare(
        `SELECT id FROM material_stock_transactions
         WHERE material_item_id = ? AND transaction_type = ?
           AND ABS(quantity - ?) < 0.0001 AND transaction_date = ?
           AND created_by = ? AND COALESCE(is_deleted, 0) = 0
           AND created_at >= datetime('now', '-15 seconds')
         LIMIT 1`
      )
      .get(item.id, dbTxTypeForCheck, txType === 'Adjustment' ? qty : Math.abs(qty), transactionDate, req.user!.id);
    if (rapidDup) {
      res.status(409).json({
        error: 'Duplicate click detected within 15 seconds for the exact same material and quantity. Please wait a moment before submitting another entry.',
      });
      return;
    }

    const fpSeed = effectiveNonce
      ? `nonce:${effectiveNonce}`
      : `auto:${crypto.randomUUID()}:${item.id}:${txType}:${qty}:${transactionDate}`;
    const fingerprint = crypto.createHash('sha256').update(fpSeed).digest('hex').slice(0, 40);

    // 4. Atomic negative-stock protection inside transaction (blocks non-Admin; Admin requires explicit allow_negative_override)
    const stockDelta =
      txType === 'Issued' || txType === 'Transfer'
        ? -Math.abs(qty)
        : txType === 'Adjustment'
        ? qty
        : Math.abs(qty);

    let createdTxId: number;
    let linkedTransferId = '';
    try {
      createdTxId = db.transaction(() => {
        if (stockDelta < 0) {
          const aggRow = db
            .prepare(
              `SELECT
                 COALESCE(SUM(CASE WHEN transaction_type IN ('Received', 'Transfer In') THEN ABS(quantity) ELSE 0 END), 0) as recv_q,
                 COALESCE(SUM(CASE WHEN transaction_type IN ('Issued', 'Transfer Out') THEN ABS(quantity) ELSE 0 END), 0) as iss_q,
                 COALESCE(SUM(CASE WHEN transaction_type = 'Returned' THEN ABS(quantity) ELSE 0 END), 0) as ret_q,
                 COALESCE(SUM(CASE WHEN transaction_type = 'Adjustment' THEN quantity ELSE 0 END), 0) as adj_q
               FROM material_stock_transactions
               WHERE material_item_id = ? AND COALESCE(is_deleted, 0) = 0 AND approval_status = 'Approved'`
            )
            .get(item.id) as { recv_q: number; iss_q: number; ret_q: number; adj_q: number };
          const currentAvailable = roundQty(
            Number(item.opening_stock || 0) +
              Number(aggRow?.recv_q || 0) -
              Number(aggRow?.iss_q || 0) +
              Number(aggRow?.ret_q || 0) +
              Number(aggRow?.adj_q || 0)
          );
          const projected = roundQty(currentAvailable + stockDelta);
          if (projected < 0 && !allowNegativeOverride) {
            const err = new Error(
              req.user!.role === 'admin'
                ? `Insufficient stock: available balance is ${currentAvailable} ${item.unit}, so posting ${Math.abs(stockDelta)} ${item.unit} would make stock negative (${projected} ${item.unit}). Check "Allow Negative Stock Override" to proceed.`
                : `Insufficient stock: available balance is ${currentAvailable} ${item.unit}. You cannot issue or transfer more than available stock.`
            ) as Error & { statusCode?: number; code?: string; available_stock?: number; projected_stock?: number };
            err.statusCode = 409;
            err.code = 'NEGATIVE_STOCK_BLOCKED';
            err.available_stock = currentAvailable;
            err.projected_stock = projected;
            throw err;
          }
        }

        if (txType === 'Transfer' && targetLocationId) {
          linkedTransferId = `TRF-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

          // 1) Atomic Transfer Out at source site
          const outInfo = db
            .prepare(
              `INSERT INTO material_stock_transactions (
                material_item_id, location_id, contract_id, transaction_type, quantity, unit, unit_rate, amount,
                supplier_name, invoice_number, transaction_date, worker_id, target_location_id, linked_transfer_id,
                proof_file_id, remarks, approval_status, approved_by, approved_at, fingerprint, created_by, created_at
              ) VALUES (?, ?, ?, 'Transfer Out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Approved', ?, datetime('now'), ?, ?, datetime('now'))`
            )
            .run(
              item.id,
              item.location_id,
              contractId,
              Math.abs(qty),
              item.unit,
              unitRate,
              amount,
              supplierName,
              invoiceNumber,
              transactionDate,
              workerId,
              targetLocationId,
              linkedTransferId,
              proofFileId,
              remarks || `Transferred out to destination site (${linkedTransferId})`,
              req.user!.id,
              `${fingerprint}_out`,
              req.user!.id
            );

          // 2) Find or create matching material master item at destination site
          let destItem = db
            .prepare(
              `SELECT id FROM material_items
               WHERE location_id = ? AND LOWER(name) = LOWER(?) AND LOWER(unit) = LOWER(?) AND COALESCE(is_deleted, 0) = 0
               LIMIT 1`
            )
            .get(targetLocationId, item.name, item.unit) as { id: number } | undefined;

          if (!destItem) {
            const destCode = generateMaterialCode(item.name, targetLocationId);
            const di = db
              .prepare(
                `INSERT INTO material_items (
                  material_code, name, category, location_id, opening_stock, min_stock_level, unit, remarks,
                  created_by, updated_by, created_at, updated_at
                ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
              )
              .run(
                destCode,
                item.name,
                item.category,
                targetLocationId,
                item.min_stock_level,
                item.unit,
                `Auto-created via inter-site transfer from ${item.location_name}`,
                req.user!.id,
                req.user!.id
              );
            destItem = { id: Number(di.lastInsertRowid) };
          }

          // 3) Atomic Transfer In at destination site (linked so totals never double-count)
          db.prepare(
            `INSERT INTO material_stock_transactions (
              material_item_id, location_id, contract_id, transaction_type, quantity, unit, unit_rate, amount,
              supplier_name, invoice_number, transaction_date, worker_id, target_location_id, linked_transfer_id,
              proof_file_id, remarks, approval_status, approved_by, approved_at, fingerprint, created_by, created_at
            ) VALUES (?, ?, ?, 'Transfer In', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Approved', ?, datetime('now'), ?, ?, datetime('now'))`
          ).run(
            destItem.id,
            targetLocationId,
            contractId,
            Math.abs(qty),
            item.unit,
            unitRate,
            amount,
            supplierName,
            invoiceNumber,
            transactionDate,
            workerId,
            item.location_id,
            linkedTransferId,
            proofFileId,
            remarks || `Transferred in from ${item.location_name} (${linkedTransferId})`,
            req.user!.id,
            `${fingerprint}_in`,
            req.user!.id
          );

          db.prepare(`UPDATE material_items SET updated_at = datetime('now') WHERE id IN (?, ?)`).run(
            item.id,
            destItem.id
          );

          return Number(outInfo.lastInsertRowid);
        }

        const info = db
          .prepare(
            `INSERT INTO material_stock_transactions (
              material_item_id, location_id, contract_id, transaction_type, quantity, unit, unit_rate, amount,
              supplier_name, invoice_number, transaction_date, worker_id, target_location_id, linked_transfer_id,
              proof_file_id, remarks, approval_status, approved_by, approved_at, fingerprint, created_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, '', ?, ?, 'Approved', ?, datetime('now'), ?, ?, datetime('now'))`
          )
          .run(
            item.id,
            item.location_id,
            contractId,
            txType,
            txType === 'Adjustment' ? qty : Math.abs(qty),
            item.unit,
            unitRate,
            amount,
            supplierName,
            invoiceNumber,
            transactionDate,
            workerId,
            proofFileId,
            remarks,
            req.user!.id,
            fingerprint,
            req.user!.id
          );

        db.prepare(`UPDATE material_items SET updated_at = datetime('now') WHERE id = ?`).run(item.id);
        return Number(info.lastInsertRowid);
      })();
    } catch (err: unknown) {
      const typedErr = err as Error & { statusCode?: number; code?: string; available_stock?: number; projected_stock?: number };
      const msg = typedErr?.message || 'Failed to record stock transaction';
      if (typedErr?.statusCode === 409) {
        res.status(409).json({
          error: msg,
          code: typedErr.code || 'CONFLICT',
          available_stock: typedErr.available_stock,
          projected_stock: typedErr.projected_stock,
        });
        return;
      }
      if (msg.includes('UNIQUE constraint failed') && msg.includes('fingerprint')) {
        res.status(409).json({ error: 'Duplicate stock transaction prevented.' });
        return;
      }
      res.status(500).json({ error: msg });
      return;
    }

    // Recompute current available stock to surface any Low/Out/Negative stock warning immediately
    const deltaRow = db
      .prepare(
        `SELECT COALESCE(SUM(CASE
           WHEN transaction_type IN ('Received', 'Returned', 'Transfer In') THEN quantity
           WHEN transaction_type IN ('Issued', 'Transfer Out') THEN -quantity
           WHEN transaction_type = 'Adjustment' THEN quantity
           ELSE 0 END), 0) as delta
         FROM material_stock_transactions
         WHERE material_item_id = ? AND COALESCE(is_deleted, 0) = 0 AND approval_status = 'Approved'`
      )
      .get(item.id) as { delta: number };

    const newAvailable = roundQty(Number(item.opening_stock || 0) + Number(deltaRow?.delta || 0));
    const newStatus = computeStockStatus(newAvailable, Number(item.min_stock_level || 0));

    checkpointDatabase();
    logActivity(
      req.user,
      'MATERIAL_STOCK_TX',
      'Material Stock',
      createdTxId,
      `${txType} ${qty} ${item.unit} of ${item.name} (${item.material_code}) at ${item.location_name}${linkedTransferId ? ` [${linkedTransferId}]` : ''}`
    );

    res.status(201).json({
      id: createdTxId,
      linked_transfer_id: linkedTransferId || null,
      available_stock: newAvailable,
      stock_status: newStatus,
      warning:
        newStatus === 'Negative Stock'
          ? `Warning: Stock for ${item.name} is now NEGATIVE (${newAvailable} ${item.unit}). Review receipts or post an Admin adjustment.`
          : newStatus === 'Out of Stock'
          ? `Alert: ${item.name} is now Out of Stock (0 ${item.unit}).`
          : newStatus === 'Low Stock'
          ? `Low Stock Alert: ${item.name} is at ${newAvailable} ${item.unit} (Min: ${item.min_stock_level} ${item.unit}).`
          : null,
    });
  }
);

// ================= ITEM STOCK MOVEMENT HISTORY LEDGER =================

materialStockRouter.get(
  '/material-stock/items/:id/ledger',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user) && !hasSupervisorPermission(req.user, 'can_view_materials')) {
      res.status(403).json({ error: 'Material Stock access is not enabled for your Supervisor account.' });
      return;
    }

    const id = Number(req.params.id);
    const item = db
      .prepare(
        `SELECT mi.*, l.name as location_name
         FROM material_items mi
         JOIN locations l ON l.id = mi.location_id
         WHERE mi.id = ? AND COALESCE(mi.is_deleted, 0) = 0`
      )
      .get(id) as
      | {
          id: number;
          material_code: string;
          name: string;
          category: string;
          location_id: number;
          contract_id: number | null;
          location_name: string;
          opening_stock: number;
          min_stock_level: number;
          unit: string;
        }
      | undefined;

    if (!item) {
      res.status(404).json({ error: 'Material item not found.' });
      return;
    }
    if (!canAccessContract(req.user!, item.contract_id)) {
      res.status(403).json({ error: 'Access denied: material item belongs to an unassigned work order.' });
      return;
    }

    const txs = db
      .prepare(
        `SELECT t.*,
                u.full_name as created_by_name,
                w.name as worker_name,
                tl.name as target_location_name,
                f.original_name as proof_file_name
         FROM material_stock_transactions t
         LEFT JOIN users u ON u.id = t.created_by
         LEFT JOIN workers w ON w.id = t.worker_id
         LEFT JOIN locations tl ON tl.id = t.target_location_id
         LEFT JOIN files f ON f.id = t.proof_file_id AND COALESCE(f.is_deleted, 0) = 0
         WHERE t.material_item_id = ? AND COALESCE(t.is_deleted, 0) = 0
         ORDER BY t.transaction_date ASC, t.id ASC`
      )
      .all(id) as Array<Record<string, unknown>>;

    let running = roundQty(item.opening_stock);
    const ledger = txs.map((t) => {
      const type = String(t.transaction_type || '');
      const qty = Number(t.quantity || 0);
      let signed = 0;
      if (t.approval_status === 'Approved') {
        if (type === 'Received' || type === 'Returned' || type === 'Transfer In') signed = Math.abs(qty);
        else if (type === 'Issued' || type === 'Transfer Out') signed = -Math.abs(qty);
        else if (type === 'Adjustment') signed = qty;
        running = roundQty(running + signed);
      }
      return {
        ...t,
        signed_quantity: signed,
        running_balance: running,
      };
    });

    res.json({
      item,
      opening_stock: roundQty(item.opening_stock),
      current_balance: running,
      stock_status: computeStockStatus(running, Number(item.min_stock_level || 0)),
      ledger: ledger.reverse(), // newest first for UI display
    });
  }
);

// ================= AI MATERIAL INVOICE AUTO-DETECT & ATOMIC STOCK IMPORT =================

const ALLOWED_INVOICE_PARSE_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);
const MATERIAL_INVOICE_CATEGORIES = [
  'Paints & Primers',
  'Thinner & Solvents',
  'Abrasives & Grit',
  'Scaffolding',
  'PPE & Safety',
  'Tools & Consumables',
  'Hardware',
  'General',
] as const;

const invoiceParseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
});

function detectInvoiceMimeAndMagic(buf: Buffer, ext: string): string | null {
  if (!buf || buf.length < 4) return null;
  if (ext === '.pdf') {
    return buf.subarray(0, 5).toString('ascii') === '%PDF-' ? 'application/pdf' : null;
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? 'image/jpeg' : null;
  }
  if (ext === '.png') {
    return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 ? 'image/png' : null;
  }
  if (ext === '.webp') {
    return buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
      ? 'image/webp'
      : null;
  }
  return null;
}

function normalizeInvoiceIsoDate(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (y < 100) y = y >= 70 ? 1900 + y : 2000 + y;
    if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const monthNames: Record<string, number> = {
    jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
    jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  };
  const textDate = s.match(/^(\d{1,2})[\s./-]+([A-Za-z]{3,9})[\s.,/-]+(\d{2,4})$/);
  if (textDate) {
    const d = Number(textDate[1]);
    const m = monthNames[textDate[2].toLowerCase().slice(0, 4)] || monthNames[textDate[2].toLowerCase().slice(0, 3)];
    let y = Number(textDate[3]);
    if (y < 100) y = y >= 70 ? 1900 + y : 2000 + y;
    if (m && y >= 1990 && y <= 2100 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return new Date().toISOString().slice(0, 10);
}

function normalizeMaterialUnit(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase().replace(/\./g, '');
  if (!s) return 'Nos';
  if (['l', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters', 'lt'].includes(s)) return 'Litre';
  if (['kg', 'kgs', 'kilogram', 'kilograms', 'kilo'].includes(s)) return 'KG';
  if (['mt', 'ton', 'tons', 'tonne', 'tonnes', 'metric ton'].includes(s)) return 'MT';
  if (['pc', 'pcs', 'piece', 'pieces'].includes(s)) return 'Piece';
  if (['no', 'nos', 'number', 'numbers', 'unit', 'units', 'ea', 'each'].includes(s)) return 'Nos';
  if (['drum', 'drums', 'bbl', 'barrel', 'tin', 'tins', 'can', 'cans', 'bucket', 'buckets', 'pail', 'pails'].includes(s)) return 'Drum';
  if (['bag', 'bags', 'sack', 'sacks', 'pkt', 'packet', 'packets'].includes(s)) return 'Bag';
  if (['box', 'boxes', 'ctn', 'carton', 'cartons', 'pack', 'packs'].includes(s)) return 'Box';
  if (['set', 'sets', 'kit', 'kits', 'pair', 'pairs'].includes(s)) return 'Set';
  if (['m', 'mtr', 'mtrs', 'meter', 'meters', 'metre', 'metres', 'rmt', 'rft', 'ft'].includes(s)) return 'Metre';
  if (['sqm', 'sqmtr', 'sqft', 'm2'].includes(s)) return 'Sqm';
  if (['roll', 'rolls', 'coil', 'coils', 'bundle', 'bundles'].includes(s)) return 'Roll';
  return String(raw || 'Nos').trim().slice(0, 24) || 'Nos';
}

function normalizeMaterialCategory(rawCategory: unknown, itemName: string): string {
  const cleaned = String(rawCategory || '').trim();
  const exact = MATERIAL_INVOICE_CATEGORIES.find((c) => c.toLowerCase() === cleaned.toLowerCase());
  if (exact) return exact;

  const text = `${cleaned} ${itemName}`.toLowerCase();
  if (/\b(thinner|solvent|xylene|toluene|turpentine|cleaner|reducer)\b/.test(text)) return 'Thinner & Solvents';
  if (/\b(paint|primer|epoxy|pu\b|polyurethane|enamel|zinc|coating|hardener|putty|bitumen|aluminium\s*paint|red\s*oxide)\b/.test(text)) {
    return 'Paints & Primers';
  }
  if (/\b(grit|garnet|slag|copper\s*slag|sand|abrasive|shot|blasting|emery)\b/.test(text)) return 'Abrasives & Grit';
  if (/\b(scaffold|pipe|coupler|clamp|ledger|plank|jalli|jack|base\s*plate|swivel|prop|span|tube)\b/.test(text)) {
    return 'Scaffolding';
  }
  if (/\b(helmet|glove|harness|goggle|mask|respirator|shoe|boot|vest|jacket|ppe|safety|earplug|belt)\b/.test(text)) {
    return 'PPE & Safety';
  }
  if (/\b(brush|roller|tray|nozzle|hose|gun|scraper|wire\s*brush|disc|wheel|blade|tape|cotton|rag|consumable|tool|spanners?)\b/.test(text)) {
    return 'Tools & Consumables';
  }
  if (/\b(bolt|nut|washer|screw|nail|wire|chain|lock|hinge|clamp|rod|angle|channel|plate|steel|hardware)\b/.test(text)) {
    return 'Hardware';
  }
  return 'General';
}

function createMaterialGeminiClient(): GoogleGenAI | null {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

materialStockRouter.post(
  '/material-stock/invoice-parse',
  requireAuth,
  requireRole('admin', 'manager'),
  invoiceParseUpload.single('invoice_file'),
  async (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Only Admin or Location Manager can import material invoices into stock.' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'Please upload a material invoice file (PDF, JPG, PNG, or WebP).' });
      return;
    }

    const ext = path.extname(req.file.originalname || '').toLowerCase();
    if (!ALLOWED_INVOICE_PARSE_EXTS.has(ext)) {
      res.status(400).json({ error: 'Supported invoice formats are PDF, JPG, PNG, and WebP.' });
      return;
    }

    const detectedMime = detectInvoiceMimeAndMagic(req.file.buffer, ext);
    if (!detectedMime) {
      res.status(400).json({ error: 'Uploaded file content does not match a valid PDF or image format.' });
      return;
    }

    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let locationId = req.body?.location_id ? Number(req.body.location_id) : 0;

    if (req.user!.role !== 'admin') {
      if (!contractId || !canAccessContract(req.user!, contractId)) {
        res.status(403).json({ error: 'Please select one of your assigned Work Orders before uploading an invoice.' });
        return;
      }
      locationId = resolveContractLocationId(contractId) ?? locationId;
    } else if (contractId && !locationId) {
      locationId = resolveContractLocationId(contractId) ?? locationId;
    }

    if (!Number.isInteger(locationId) || locationId <= 0) {
      res.status(400).json({ error: 'Please select a valid Site/Location or Work Order.' });
      return;
    }

    const locRow = db
      .prepare(`SELECT id, name FROM locations WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(locationId) as { id: number; name: string } | undefined;
    if (!locRow) {
      res.status(404).json({ error: 'Selected Site/Location was not found.' });
      return;
    }

    const ai = createMaterialGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Invoice auto-detection service is not configured (GEMINI_API_KEY missing in Settings > Secrets).',
      });
      return;
    }

    // Store the uploaded invoice privately right away so committing stock attaches it without re-uploading
    let savedInvoiceFile: { id: string; original_name: string };
    try {
      const saved = savePrivateFile({
        file: req.file,
        module: 'material_doc',
        uploadedBy: req.user!.id,
        locationId: locRow.id,
        contractId,
        locationLabel: locRow.name,
      });
      savedInvoiceFile = { id: saved.id, original_name: saved.original_name };
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store uploaded invoice file.' });
      return;
    }

    let extractedPdfText = '';
    if (detectedMime === 'application/pdf') {
      try {
        const parsed = await extractText(new Uint8Array(req.file.buffer), { mergePages: true });
        extractedPdfText = String(parsed?.text || '').trim().slice(0, 24000);
      } catch {
        // Scanned/image PDF — Gemini multimodal will read inlineData directly
      }
    }

    const promptText = [
      'You are an expert Indian industrial contracting procurement accountant.',
      'Extract ALL purchased material line items and header details from this supplier tax invoice / delivery challan / bill.',
      'Rules:',
      '1. Extract supplier_name (seller/vendor company name), supplier_gstin (if visible), invoice_number (Invoice No / Bill No / Challan No), invoice_date (YYYY-MM-DD), and grand_total (number in INR).',
      '2. For EVERY material line item row in the invoice table, extract:',
      '   - material_name: clean, specific material description (include paint shade, grade, or pack size if printed, e.g. "Epoxy Primer Grey 20L", "Copper Slag Grit", "MS Scaffolding Pipe 6m"). Do NOT include summary rows like CGST, SGST, IGST, Freight, Round Off, or Grand Total as material items.',
      '   - category: choose the closest from ["Paints & Primers", "Thinner & Solvents", "Abrasives & Grit", "Scaffolding", "PPE & Safety", "Tools & Consumables", "Hardware", "General"].',
      '   - hsn_code: HSN/SAC code if visible, else "".',
      '   - quantity: numeric quantity purchased (must be > 0).',
      '   - unit: standard unit such as Litre, KG, Piece, Nos, Drum, Bag, Box, Set, Metre, Sqm, MT, Roll.',
      '   - unit_rate: rate per unit in INR (number; if only taxable amount and qty are visible, compute amount/quantity).',
      '   - gst_percent: GST percentage if visible (e.g. 18), else 0.',
      '   - amount: line total amount in INR (number; include tax only if line total column is inclusive, otherwise taxable line value).',
      '   - remarks: brief extra detail like batch/pack size if printed, else "".',
      '3. Be accurate to the printed numbers. Never invent items that are not in the document.',
      extractedPdfText ? `\nSupplementary extracted PDF text:\n${extractedPdfText}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: detectedMime,
                data: req.file.buffer.toString('base64'),
              },
            },
            { text: promptText },
          ],
        },
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              supplier_name: { type: Type.STRING },
              supplier_gstin: { type: Type.STRING },
              invoice_number: { type: Type.STRING },
              invoice_date: { type: Type.STRING },
              grand_total: { type: Type.NUMBER },
              notes: { type: Type.STRING },
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    material_name: { type: Type.STRING },
                    category: { type: Type.STRING },
                    hsn_code: { type: Type.STRING },
                    quantity: { type: Type.NUMBER },
                    unit: { type: Type.STRING },
                    unit_rate: { type: Type.NUMBER },
                    gst_percent: { type: Type.NUMBER },
                    amount: { type: Type.NUMBER },
                    remarks: { type: Type.STRING },
                  },
                  required: ['material_name', 'quantity', 'unit'],
                },
              },
            },
            required: ['supplier_name', 'invoice_number', 'items'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        res.status(502).json({ error: 'Invoice auto-detection returned an empty response. Please try a clearer image or PDF.' });
        return;
      }

      const parsedJson = JSON.parse(rawText) as {
        supplier_name?: string;
        supplier_gstin?: string;
        invoice_number?: string;
        invoice_date?: string;
        grand_total?: number;
        notes?: string;
        items?: Array<{
          material_name?: string;
          category?: string;
          hsn_code?: string;
          quantity?: number;
          unit?: string;
          unit_rate?: number;
          gst_percent?: number;
          amount?: number;
          remarks?: string;
        }>;
      };

      const supplierName = String(parsedJson.supplier_name || '').trim().slice(0, 140);
      const supplierGstin = String(parsedJson.supplier_gstin || '').trim().slice(0, 32);
      const invoiceNumber = String(parsedJson.invoice_number || '').trim().slice(0, 100);
      const invoiceDate = normalizeInvoiceIsoDate(parsedJson.invoice_date);

      // Load existing material_items for this location + work order to auto-match against current stock
      const existingItems = db
        .prepare(
          `SELECT mi.id, mi.material_code, mi.name, mi.category, mi.unit, mi.opening_stock, mi.min_stock_level,
                  COALESCE((
                    SELECT SUM(CASE
                      WHEN t.transaction_type IN ('Received', 'Returned', 'Transfer In') THEN ABS(t.quantity)
                      WHEN t.transaction_type IN ('Issued', 'Transfer Out') THEN -ABS(t.quantity)
                      WHEN t.transaction_type = 'Adjustment' THEN t.quantity
                      ELSE 0 END)
                    FROM material_stock_transactions t
                    WHERE t.material_item_id = mi.id AND COALESCE(t.is_deleted, 0) = 0 AND t.approval_status = 'Approved'
                  ), 0) as tx_delta
           FROM material_items mi
           WHERE mi.location_id = ? AND COALESCE(mi.contract_id, 0) = COALESCE(?, 0)
             AND COALESCE(mi.is_deleted, 0) = 0`
        )
        .all(locRow.id, contractId) as Array<{
        id: number;
        material_code: string;
        name: string;
        category: string;
        unit: string;
        opening_stock: number;
        min_stock_level: number;
        tx_delta: number;
      }>;

      const normalizeKey = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const dupCheckStmt = db.prepare(
        `SELECT id FROM material_stock_transactions
         WHERE material_item_id = ? AND transaction_type = 'Received'
           AND LOWER(invoice_number) = LOWER(?) AND ABS(quantity - ?) < 0.0001
           AND COALESCE(is_deleted, 0) = 0
         LIMIT 1`
      );

      const rawItems = Array.isArray(parsedJson.items) ? parsedJson.items : [];
      const detectedItems = rawItems
        .map((row, index) => {
          const materialName = String(row.material_name || '').trim().slice(0, 140);
          const qty = roundQty(Math.abs(Number(row.quantity || 0)));
          if (!materialName || qty <= 0) return null;

          const unit = normalizeMaterialUnit(row.unit);
          const category = normalizeMaterialCategory(row.category, materialName);
          let unitRate = Math.max(0, Number(row.unit_rate || 0));
          let amount = Math.max(0, Number(row.amount || 0));
          if (unitRate <= 0 && amount > 0 && qty > 0) {
            unitRate = Math.round((amount / qty) * 100) / 100;
          } else if (amount <= 0 && unitRate > 0 && qty > 0) {
            amount = Math.round(unitRate * qty * 100) / 100;
          } else {
            unitRate = Math.round(unitRate * 100) / 100;
            amount = Math.round(amount * 100) / 100;
          }

          const targetKey = normalizeKey(materialName);
          const matched =
            existingItems.find(
              (ex) => normalizeKey(ex.name) === targetKey && ex.unit.toLowerCase() === unit.toLowerCase()
            ) ||
            existingItems.find((ex) => normalizeKey(ex.name) === targetKey);

          const isDuplicate = Boolean(
            matched && invoiceNumber && dupCheckStmt.get(matched.id, invoiceNumber, qty)
          );

          const hsn = String(row.hsn_code || '').trim().slice(0, 24);
          const gstPct = Math.max(0, Math.min(100, Number(row.gst_percent || 0)));
          const extraRemarks = [
            String(row.remarks || '').trim(),
            hsn ? `HSN: ${hsn}` : '',
            gstPct > 0 ? `GST: ${gstPct}%` : '',
          ]
            .filter(Boolean)
            .join(' · ')
            .slice(0, 300);

          return {
            row_id: `inv-row-${index + 1}`,
            material_name: materialName,
            category: matched ? matched.category : category,
            hsn_code: hsn,
            quantity: qty,
            unit: matched ? matched.unit : unit,
            unit_rate: unitRate,
            gst_percent: gstPct,
            amount,
            remarks: extraRemarks,
            existing_item_id: matched ? matched.id : null,
            existing_item_code: matched ? matched.material_code : null,
            existing_available_stock: matched ? roundQty(Number(matched.opening_stock || 0) + Number(matched.tx_delta || 0)) : null,
            is_duplicate: isDuplicate,
            selected: !isDuplicate,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      const computedTotal = Math.round(detectedItems.reduce((s, r) => s + r.amount, 0) * 100) / 100;
      const grandTotal =
        Number.isFinite(Number(parsedJson.grand_total)) && Number(parsedJson.grand_total) > 0
          ? Math.round(Number(parsedJson.grand_total) * 100) / 100
          : computedTotal;

      logActivity(
        req.user,
        'MATERIAL_INVOICE_PARSED',
        'Material Stock',
        savedInvoiceFile.id,
        `Auto-detected ${detectedItems.length} material item(s) from invoice "${invoiceNumber || savedInvoiceFile.original_name}" (${supplierName || 'Unknown Supplier'})`
      );

      res.json({
        proof_file_id: savedInvoiceFile.id,
        proof_file_name: savedInvoiceFile.original_name,
        location_id: locRow.id,
        location_name: locRow.name,
        contract_id: contractId,
        invoice: {
          supplier_name: supplierName,
          supplier_gstin: supplierGstin,
          invoice_number: invoiceNumber,
          invoice_date: invoiceDate,
          grand_total: grandTotal,
          notes: String(parsedJson.notes || '').trim().slice(0, 400),
        },
        items: detectedItems,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to analyze invoice document';
      const isQuota = /RESOURCE_EXHAUSTED|429|quota/i.test(msg);
      const isAuthErr = /API_KEY_INVALID|PERMISSION_DENIED|403/i.test(msg);
      res.status(isQuota ? 429 : isAuthErr ? 403 : 502).json({
        error: isAuthErr
          ? 'Gemini API key was rejected. Please verify GEMINI_API_KEY in Settings > Secrets.'
          : isQuota
          ? 'Gemini API quota reached temporarily. Please retry in a moment or check Settings > Secrets.'
          : `Could not auto-detect items from this invoice: ${msg}`,
      });
    }
  }
);

materialStockRouter.post(
  '/material-stock/invoice-commit',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    if (isSupervisorUser(req.user)) {
      res.status(403).json({ error: 'Only Admin or Location Manager can save invoice items into material stock.' });
      return;
    }

    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    let locationId = req.body?.location_id ? Number(req.body.location_id) : 0;

    if (req.user!.role !== 'admin') {
      if (!contractId || !canAccessContract(req.user!, contractId)) {
        res.status(403).json({ error: 'Access denied: please select one of your assigned Work Orders.' });
        return;
      }
      locationId = resolveContractLocationId(contractId) ?? locationId;
    } else if (contractId && !locationId) {
      locationId = resolveContractLocationId(contractId) ?? locationId;
    }

    if (!Number.isInteger(locationId) || locationId <= 0) {
      res.status(400).json({ error: 'Valid Site/Location or Work Order is required.' });
      return;
    }

    const locRow = db
      .prepare(`SELECT id, name FROM locations WHERE id = ? AND COALESCE(is_deleted, 0) = 0`)
      .get(locationId) as { id: number; name: string } | undefined;
    if (!locRow) {
      res.status(404).json({ error: 'Selected Site/Location not found.' });
      return;
    }

    const supplierName = String(req.body?.supplier_name || '').trim().slice(0, 140);
    const invoiceNumber = String(req.body?.invoice_number || '').trim().slice(0, 100);
    const invoiceDate = normalizeInvoiceIsoDate(req.body?.invoice_date);
    const paymentStatus = req.body?.payment_status === 'Pending' ? 'Pending' : 'Paid';
    const headerRemarks = String(req.body?.remarks || '').trim().slice(0, 300);
    const skipDuplicates = req.body?.skip_duplicates !== false;

    let proofFileId: string | null = null;
    if (typeof req.body?.proof_file_id === 'string' && req.body.proof_file_id.trim()) {
      const f = db
        .prepare(`SELECT id FROM files WHERE id = ? AND COALESCE(is_deleted, 0) = 0 LIMIT 1`)
        .get(req.body.proof_file_id.trim()) as { id: string } | undefined;
      if (f) proofFileId = f.id;
    }

    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Select at least one material line item from the invoice to stock.' });
      return;
    }
    if (rawItems.length > 200) {
      res.status(400).json({ error: 'Maximum 200 line items per invoice commit.' });
      return;
    }

    const findItemById = db.prepare(
      `SELECT id, material_code, name, unit FROM material_items
       WHERE id = ? AND location_id = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0) AND COALESCE(is_deleted, 0) = 0
       LIMIT 1`
    );
    const findItemByNameUnit = db.prepare(
      `SELECT id, material_code, name, unit FROM material_items
       WHERE location_id = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
         AND LOWER(name) = LOWER(?) AND LOWER(unit) = LOWER(?) AND COALESCE(is_deleted, 0) = 0
       LIMIT 1`
    );
    const insertItemStmt = db.prepare(
      `INSERT INTO material_items (
        material_code, name, category, location_id, contract_id, opening_stock, min_stock_level, unit, remarks,
        created_by, updated_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`
    );
    const dupCheckStmt = db.prepare(
      `SELECT id FROM material_stock_transactions
       WHERE material_item_id = ? AND transaction_type = 'Received'
         AND LOWER(invoice_number) = LOWER(?) AND ABS(quantity - ?) < 0.0001
         AND COALESCE(is_deleted, 0) = 0
       LIMIT 1`
    );
    const insertLegacyMaterialStmt = db.prepare(
      `INSERT INTO materials (
        location_id, contract_id, entry_type, description, quantity, unit, unit_rate,
        entry_date, supplier, challan_number, amount, payment_status, remarks, created_by, created_at
      ) VALUES (?, ?, 'Inward', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    );
    const insertStockTxStmt = db.prepare(
      `INSERT INTO material_stock_transactions (
        material_item_id, location_id, contract_id, transaction_type, quantity, unit, unit_rate, amount,
        supplier_name, invoice_number, transaction_date, worker_id, target_location_id, linked_transfer_id,
        proof_file_id, remarks, approval_status, approved_by, approved_at, fingerprint, created_by, created_at
      ) VALUES (?, ?, ?, 'Received', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '', ?, ?, 'Approved', ?, datetime('now'), ?, ?, datetime('now'))`
    );
    const touchItemStmt = db.prepare(`UPDATE material_items SET updated_at = datetime('now') WHERE id = ?`);

    let itemsCreated = 0;
    let itemsUpdated = 0;
    let transactionsAdded = 0;
    let totalAmount = 0;
    const skippedDuplicates: Array<{ material_name: string; quantity: number; unit: string }> = [];
    const savedItems: Array<{
      material_item_id: number;
      material_code: string;
      material_name: string;
      category: string;
      quantity: number;
      unit: string;
      unit_rate: number;
      amount: number;
      action: 'created' | 'stocked';
    }> = [];

    db.transaction(() => {
      for (const raw of rawItems) {
        const materialName = String(raw?.material_name || '').trim().slice(0, 140);
        const qty = roundQty(Math.abs(Number(raw?.quantity || 0)));
        if (materialName.length < 2 || qty <= 0) continue;

        const unit = normalizeMaterialUnit(raw?.unit);
        const category = normalizeMaterialCategory(raw?.category, materialName);
        const minStockLevel = Math.max(0, roundQty(Number(raw?.min_stock_level || 0)));
        let unitRate = Math.max(0, Number(raw?.unit_rate || 0));
        let amount = Math.max(0, Number(raw?.amount || 0));
        if (amount <= 0 && unitRate > 0) {
          amount = Math.round(qty * unitRate * 100) / 100;
        } else if (unitRate <= 0 && amount > 0) {
          unitRate = Math.round((amount / qty) * 100) / 100;
        } else {
          unitRate = Math.round(unitRate * 100) / 100;
          amount = Math.round(amount * 100) / 100;
        }

        const itemRemarks = [String(raw?.remarks || '').trim(), headerRemarks]
          .filter(Boolean)
          .join(' · ')
          .slice(0, 380);

        let targetItem: { id: number; material_code: string; name: string; unit: string } | undefined;
        if (raw?.existing_item_id) {
          targetItem = findItemById.get(Number(raw.existing_item_id), locRow.id, contractId) as
            | { id: number; material_code: string; name: string; unit: string }
            | undefined;
        }
        if (!targetItem) {
          targetItem = findItemByNameUnit.get(locRow.id, contractId, materialName, unit) as
            | { id: number; material_code: string; name: string; unit: string }
            | undefined;
        }

        let action: 'created' | 'stocked' = 'stocked';
        if (!targetItem) {
          const code = generateMaterialCode(materialName, locRow.id);
          const created = insertItemStmt.run(
            code,
            materialName,
            category,
            locRow.id,
            contractId,
            minStockLevel,
            unit,
            `Auto-created from Invoice ${invoiceNumber || invoiceDate}`,
            req.user!.id,
            req.user!.id
          );
          targetItem = { id: Number(created.lastInsertRowid), material_code: code, name: materialName, unit };
          itemsCreated += 1;
          action = 'created';
        } else {
          itemsUpdated += 1;
        }

        if (skipDuplicates && invoiceNumber && dupCheckStmt.get(targetItem.id, invoiceNumber, qty)) {
          skippedDuplicates.push({ material_name: materialName, quantity: qty, unit: targetItem.unit });
          continue;
        }

        // 1. Insert into legacy `materials` table (Inward) so Movement Ledger & Purchase Financials stay synchronized
        const matInfo = insertLegacyMaterialStmt.run(
          locRow.id,
          contractId,
          targetItem.name,
          qty,
          targetItem.unit,
          unitRate,
          invoiceDate,
          supplierName,
          invoiceNumber,
          amount,
          paymentStatus,
          itemRemarks || `Auto-stocked via invoice ${invoiceNumber || invoiceDate}`,
          req.user!.id
        );
        const matId = Number(matInfo.lastInsertRowid);

        // 2. Insert matching Approved 'Received' stock transaction with deterministic legacy_material_<id> fingerprint
        //    so ensureLegacyMaterialsReconciled() never double-counts this invoice import.
        insertStockTxStmt.run(
          targetItem.id,
          locRow.id,
          contractId,
          qty,
          targetItem.unit,
          unitRate,
          amount,
          supplierName,
          invoiceNumber,
          invoiceDate,
          proofFileId,
          itemRemarks || `Auto-stocked via invoice ${invoiceNumber || invoiceDate}`,
          req.user!.id,
          `legacy_material_${matId}`,
          req.user!.id
        );

        touchItemStmt.run(targetItem.id);
        transactionsAdded += 1;
        totalAmount = Math.round((totalAmount + amount) * 100) / 100;
        savedItems.push({
          material_item_id: targetItem.id,
          material_code: targetItem.material_code,
          material_name: targetItem.name,
          category,
          quantity: qty,
          unit: targetItem.unit,
          unit_rate: unitRate,
          amount,
          action,
        });
      }
    })();

    checkpointDatabase();
    logActivity(
      req.user,
      'MATERIAL_INVOICE_STOCKED',
      'Material Stock',
      proofFileId || locRow.id,
      `Auto-stocked ${transactionsAdded} item(s) (${itemsCreated} new, ${itemsUpdated} existing, ${skippedDuplicates.length} duplicate skipped) from Invoice "${invoiceNumber || 'N/A'}" (${supplierName || 'Supplier'}) at ${locRow.name} — Total INR ${totalAmount}`
    );

    res.status(201).json({
      ok: true,
      items_created: itemsCreated,
      items_updated: itemsUpdated,
      transactions_added: transactionsAdded,
      skipped_duplicates: skippedDuplicates,
      total_amount: totalAmount,
      proof_file_id: proofFileId,
      saved_items: savedItems,
    });
  }
);

