import { Router } from 'express';
import { db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessContract,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { recoverPrivateFile, softDeletePrivateFile } from '../fileStorage.ts';

export const siteFinancialsRouter = Router();

// ================= FILE SOFT-DELETE & ADMIN RECOVERY =================

siteFinancialsRouter.delete('/files/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const fileId = String(req.params.id);
  const reason = String(req.body?.reason || req.query.reason || '').trim();
  const result = softDeletePrivateFile({ fileId, user: req.user!, reason });
  if ('error' in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

siteFinancialsRouter.get('/admin/deleted-files', requireAuth, requireRole('admin'), (_req, res) => {
  const deletedFiles = db
    .prepare(
      `SELECT f.id, f.original_name, f.mime_type, f.module, f.size_bytes, f.uploaded_at, f.deleted_at, f.delete_reason,
              u.full_name as uploaded_by_name, u.role as uploaded_by_role,
              du.full_name as deleted_by_name, du.role as deleted_by_role, du.email as deleted_by_email,
              l.name as location_name, w.name as worker_name, w.staff_code as worker_staff_code
       FROM files f
       LEFT JOIN users u ON u.id = f.uploaded_by
       LEFT JOIN users du ON du.id = f.deleted_by
       LEFT JOIN locations l ON l.id = f.location_id
       LEFT JOIN workers w ON w.id = f.worker_id
       WHERE f.is_deleted = 1
       ORDER BY f.deleted_at DESC`
    )
    .all();

  const deletionLogs = db
    .prepare(
      `SELECT id, user_id, user_name, user_role, action, module, entity_id, details, created_at
       FROM activity_logs
       WHERE action IN ('FILE_SOFT_DELETED', 'FILE_RECOVERED')
       ORDER BY created_at DESC, id DESC
       LIMIT 200`
    )
    .all();

  res.json({ deletedFiles, deletionLogs });
});

siteFinancialsRouter.post('/admin/files/:id/recover', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const result = recoverPrivateFile(String(req.params.id), req.user!);
  if ('error' in result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.json({ ok: true });
});

siteFinancialsRouter.post('/admin/files/bulk-delete', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const { file_ids, reason = '', confirmation = '' } = req.body ?? {};
  if (!Array.isArray(file_ids) || file_ids.length === 0) {
    res.status(400).json({ error: 'Select at least one file to archive/delete' });
    return;
  }
  if (String(confirmation).trim() !== 'DELETE SELECTED FILES') {
    res.status(400).json({ error: 'Type DELETE SELECTED FILES exactly to confirm bulk file deletion' });
    return;
  }
  const cleanReason = String(reason).trim();
  if (cleanReason.length < 3) {
    res.status(400).json({ error: 'A deletion reason (at least 3 characters) is required for audit compliance' });
    return;
  }

  let deletedCount = 0;
  for (const id of file_ids) {
    const r = softDeletePrivateFile({ fileId: String(id), user: req.user!, reason: cleanReason });
    if ('ok' in r) deletedCount++;
  }
  res.json({ ok: true, deletedCount });
});

siteFinancialsRouter.post('/admin/files/delete-category', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const { module: categoryModule, reason = '', confirmation = '' } = req.body ?? {};
  const cleanModule = String(categoryModule || '').trim();
  if (!cleanModule) {
    res.status(400).json({ error: 'Select a valid file category' });
    return;
  }
  if (String(confirmation).trim() !== 'DELETE ALL IN CATEGORY') {
    res.status(400).json({ error: 'Type DELETE ALL IN CATEGORY exactly to confirm category-wide file deletion' });
    return;
  }
  const cleanReason = String(reason).trim();
  if (cleanReason.length < 5) {
    res.status(400).json({ error: 'A detailed reason (at least 5 characters) is required for category-wide file deletion' });
    return;
  }

  const targetFiles = db
    .prepare(`SELECT id FROM files WHERE module = ? AND is_deleted = 0`)
    .all(cleanModule) as Array<{ id: string }>;

  let deletedCount = 0;
  for (const f of targetFiles) {
    const r = softDeletePrivateFile({ fileId: f.id, user: req.user!, reason: `[Category: ${cleanModule}] ${cleanReason}` });
    if ('ok' in r) deletedCount++;
  }
  logActivity(
    req.user,
    'FILES_CATEGORY_BULK_DELETED',
    'Files',
    cleanModule,
    `Soft-deleted ${deletedCount} file(s) in category "${cleanModule}" (imported bank transactions & ledgers preserved). Reason: ${cleanReason}`
  );
  res.json({ ok: true, deletedCount });
});

// ================= CUSTOMER RECEIPTS & INCOME (NO DUPLICATE INCOME COUNTING) =================

siteFinancialsRouter.get('/customer-receipts', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const params: unknown[] = [];
  let where = 'cr.is_deleted = 0';

  if (user.role === 'manager') {
    const woSql = buildWorkOrderScopeSql(user, 'cr.contract_id', params);
    where += ` AND ${woSql}`;
  }
  if (req.query.location_id) {
    where += ' AND cr.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    const reqConId = Number(req.query.contract_id);
    if (user.role === 'manager' && !canAccessContract(user, reqConId)) {
      res.json({ receipts: [] });
      return;
    }
    where += ' AND cr.contract_id = ?';
    params.push(reqConId);
  }

  const receipts = db
    .prepare(
      `SELECT cr.*, l.name as location_name, c.work_order_number, c.client_name,
              rb.bill_number as ra_bill_number, u.full_name as created_by_name
       FROM customer_receipts cr
       JOIN locations l ON l.id = cr.location_id
       JOIN contracts c ON c.id = cr.contract_id
       LEFT JOIN ra_bills rb ON rb.id = cr.ra_bill_id
       LEFT JOIN users u ON u.id = cr.created_by
       WHERE ${where}
       ORDER BY cr.receipt_date DESC, cr.id DESC`
    )
    .all(...params);

  res.json({ receipts });
});

siteFinancialsRouter.post('/customer-receipts', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const {
    receipt_number,
    receipt_date,
    location_id,
    contract_id,
    ra_bill_id = null,
    bank_tx_id = null,
    amount,
    payment_mode = 'Bank Transfer',
    bank_reference = '',
    remarks = '',
  } = req.body ?? {};

  if (!receipt_number || !receipt_date || !location_id || !contract_id || !amount || Number(amount) <= 0) {
    res.status(400).json({ error: 'Receipt number, date, location, contract, and positive amount are required' });
    return;
  }

  try {
    const createdId = db.transaction(() => {
      const cleanReceiptNo = String(receipt_number).trim();
      const cleanBankRef = String(bank_reference).trim();
      const numAmt = Math.round(Number(amount) * 100) / 100;

      const contractRow = db
        .prepare(`SELECT id, location_id FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(Number(contract_id)) as { id: number; location_id: number } | undefined;
      if (!contractRow) {
        throw new Error('Selected work order / contract does not exist or is archived');
      }
      if (contractRow.location_id !== Number(location_id)) {
        throw new Error('Selected work order does not belong to the chosen site location');
      }

      const dupNo = db
        .prepare(`SELECT id FROM customer_receipts WHERE LOWER(TRIM(receipt_number)) = LOWER(?) AND is_deleted = 0 LIMIT 1`)
        .get(cleanReceiptNo) as { id: number } | undefined;
      if (dupNo) {
        throw new Error(`Duplicate receipt blocked: Receipt number "${cleanReceiptNo}" already exists`);
      }

      if (cleanBankRef) {
        const dupRef = db
          .prepare(
            `SELECT id, receipt_number FROM customer_receipts
             WHERE is_deleted = 0 AND contract_id = ? AND receipt_date = ? AND ABS(amount - ?) < 0.01
               AND LOWER(TRIM(bank_reference)) = LOWER(?)
             LIMIT 1`
          )
          .get(Number(contract_id), String(receipt_date), numAmt, cleanBankRef) as
          | { id: number; receipt_number: string }
          | undefined;
        if (dupRef) {
          throw new Error(
            `Duplicate transaction blocked: Same amount and bank reference already recorded under ${dupRef.receipt_number}`
          );
        }
      }

      if (bank_tx_id) {
        const btx = db
          .prepare(`SELECT id, tx_type, receipt_id FROM bank_transactions WHERE id = ? AND is_deleted = 0`)
          .get(Number(bank_tx_id)) as { id: number; tx_type: string; receipt_id: number | null } | undefined;
        if (!btx || btx.tx_type !== 'Credit') {
          throw new Error('Only Credit bank transactions can be linked to customer receipts');
        }
        if (btx.receipt_id) {
          throw new Error('This bank credit transaction is already linked to a customer receipt');
        }
      }
      const info = db
        .prepare(
          `INSERT INTO customer_receipts
           (receipt_number, receipt_date, location_id, contract_id, ra_bill_id, bank_tx_id, amount, payment_mode, bank_reference, remarks, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          String(receipt_number).trim(),
          String(receipt_date),
          Number(location_id),
          Number(contract_id),
          ra_bill_id ? Number(ra_bill_id) : null,
          bank_tx_id ? Number(bank_tx_id) : null,
          numAmt,
          String(payment_mode).trim() || 'Bank Transfer',
          String(bank_reference).trim(),
          String(remarks).trim(),
          req.user!.id
        );

      const receiptId = Number(info.lastInsertRowid);

      if (bank_tx_id) {
        db.prepare(
          `UPDATE bank_transactions
           SET status = 'Linked Receipt', location_id = ?, contract_id = ?, receipt_id = ?, reviewed_by = ?, reviewed_at = datetime('now')
           WHERE id = ?`
        ).run(Number(location_id), Number(contract_id), receiptId, req.user!.id, Number(bank_tx_id));
      }

      // Sync linked RA Bill received_amount without double counting
      if (ra_bill_id) {
        const bill = db
          .prepare(`SELECT bill_amount, approved_amount, received_amount FROM ra_bills WHERE id = ?`)
          .get(Number(ra_bill_id)) as
          | { bill_amount: number; approved_amount: number; received_amount: number }
          | undefined;
        if (bill) {
          const newRec = Math.round((bill.received_amount + numAmt) * 100) / 100;
          const target = bill.approved_amount > 0 ? bill.approved_amount : bill.bill_amount;
          const newStatus = newRec >= target ? 'Received' : 'Partially Received';
          db.prepare(`UPDATE ra_bills SET received_amount = ?, status = ? WHERE id = ?`).run(
            newRec,
            newStatus,
            Number(ra_bill_id)
          );
        }
      }

      return receiptId;
    })();

    logActivity(
      req.user,
      'CUSTOMER_RECEIPT_RECORDED',
      'Receipts',
      createdId,
      `Receipt ${receipt_number} — INR ${amount}${ra_bill_id ? ` (RA Bill #${ra_bill_id})` : ''}`
    );
    res.status(201).json({ id: createdId });
  } catch (err: unknown) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record customer receipt' });
  }
});

// ================= SECTION 19: ADMIN DASHBOARD — EACH SITE SEPARATELY & COMPANY-WIDE =================

siteFinancialsRouter.get('/site-financials', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  const isAdmin = user.role === 'admin';
  const mode = req.query.mode === 'company' && isAdmin ? 'company' : 'site';
  const siteId = req.query.location_id ? Number(req.query.location_id) : null;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  const fromDate = typeof req.query.from_date === 'string' ? req.query.from_date : '';
  const toDate = typeof req.query.to_date === 'string' ? req.query.to_date : '';
  const category = typeof req.query.category === 'string' ? req.query.category : '';
  const bankAccount = typeof req.query.bank_account === 'string' ? req.query.bank_account : '';
  const approvalStatus = typeof req.query.status === 'string' ? req.query.status : '';

  if (!isAdmin && contractId && !canAccessContract(user, contractId)) {
    res.status(403).json({ error: 'You do not have access to this work order' });
    return;
  }

  const woClause = (contractCol: string, locCol: string) => {
    const p: unknown[] = [];
    if (isAdmin) {
      if (mode === 'site' && siteId) return { clause: `${locCol} = ?`, params: [siteId] as unknown[] };
      return { clause: '1=1', params: [] as unknown[] };
    }
    const woSql = buildWorkOrderScopeSql(user, contractCol, p);
    if (mode === 'site' && siteId) {
      p.push(siteId);
      return { clause: `(${woSql}) AND ${locCol} = ?`, params: p };
    }
    return { clause: woSql, params: p };
  };

  const dateFilter = (col: string, params: unknown[]) => {
    let sql = '';
    if (fromDate) {
      sql += ` AND ${col} >= ?`;
      params.push(fromDate);
    }
    if (toDate) {
      sql += ` AND ${col} <= ?`;
      params.push(toDate);
    }
    return sql;
  };

  // A. Expenses
  const expScope = woClause('e.contract_id', 'e.location_id');
  const expParams = [...expScope.params];
  let expExtra = dateFilter('e.expense_date', expParams);
  if (contractId) {
    expExtra += ' AND e.contract_id = ?';
    expParams.push(contractId);
  }
  if (category) {
    expExtra += ' AND e.category = ?';
    expParams.push(category);
  }
  if (approvalStatus) {
    expExtra += ' AND e.status = ?';
    expParams.push(approvalStatus);
  }
  const expenses = db
    .prepare(
      `SELECT e.*, l.name as location_name, c.work_order_number
       FROM expenses e
       LEFT JOIN locations l ON l.id = e.location_id
       LEFT JOIN contracts c ON c.id = e.contract_id
       WHERE e.is_deleted = 0 AND ${expScope.clause}${expExtra}
       ORDER BY e.expense_date DESC, e.id DESC`
    )
    .all(...expParams) as Array<{ amount: number; status: string; category: string }>;

  // B. Materials (Purchase cost vs Available Stock Value distinctly calculated)
  const matScope = woClause('m.contract_id', 'm.location_id');
  const matParams = [...matScope.params];
  let matExtra = dateFilter('m.entry_date', matParams);
  if (contractId) {
    matExtra += ' AND m.contract_id = ?';
    matParams.push(contractId);
  }
  const materials = db
    .prepare(
      `SELECT m.*, l.name as location_name, c.work_order_number, cl.name as counterpart_location_name
       FROM materials m
       JOIN locations l ON l.id = m.location_id
       LEFT JOIN contracts c ON c.id = m.contract_id
       LEFT JOIN locations cl ON cl.id = m.counterpart_location_id
       WHERE m.is_deleted = 0 AND ${matScope.clause}${matExtra}
       ORDER BY m.entry_date DESC, m.id DESC`
    )
    .all(...matParams) as Array<{
    entry_type: string;
    quantity: number;
    unit_rate: number;
    amount: number;
    payment_status: string;
    description: string;
    unit: string;
    location_id: number;
  }>;

  const materialPurchaseCost = materials
    .filter((m) => m.entry_type === 'Inward')
    .reduce((s, m) => s + (m.amount || m.quantity * m.unit_rate), 0);

  const pendingSupplierPayments = materials
    .filter((m) => m.entry_type === 'Inward' && m.payment_status === 'Pending')
    .reduce((s, m) => s + (m.amount || m.quantity * m.unit_rate), 0);

  // Stock value calculated from net available quantity × weighted average inward rate per item (distinct from purchase cost!)
  const stockAgg = new Map<string, { qty: number; rateSum: number; rateQty: number }>();
  for (const m of materials) {
    const key = `${m.location_id}|${m.description.toLowerCase()}|${m.unit}`;
    const cur = stockAgg.get(key) || { qty: 0, rateSum: 0, rateQty: 0 };
    if (m.entry_type === 'Inward' || m.entry_type === 'Transfer In' || m.entry_type === 'Return') {
      cur.qty += m.quantity;
      const effRate = m.unit_rate > 0 ? m.unit_rate : m.quantity > 0 ? m.amount / m.quantity : 0;
      if (effRate > 0) {
        cur.rateSum += effRate * m.quantity;
        cur.rateQty += m.quantity;
      }
    } else {
      cur.qty -= m.quantity;
    }
    stockAgg.set(key, cur);
  }
  let availableStockValue = 0;
  for (const st of stockAgg.values()) {
    if (st.qty > 0 && st.rateQty > 0) {
      availableStockValue += st.qty * (st.rateSum / st.rateQty);
    }
  }

  // C. Bank Transactions
  const bankScope = woClause('bt.contract_id', 'bt.location_id');
  const bankParams = [...bankScope.params];
  let bankExtra = dateFilter('bt.tx_date', bankParams);
  if (contractId) {
    bankExtra += ' AND bt.contract_id = ?';
    bankParams.push(contractId);
  }
  if (bankAccount) {
    bankExtra += ' AND bt.bank_account = ?';
    bankParams.push(bankAccount);
  }
  if (approvalStatus) {
    bankExtra += ' AND bt.status = ?';
    bankParams.push(approvalStatus);
  }
  const bankTransactions = db
    .prepare(
      `SELECT bt.*, l.name as location_name, c.work_order_number, bu.original_filename
       FROM bank_transactions bt
       JOIN bank_uploads bu ON bu.id = bt.upload_id
       LEFT JOIN locations l ON l.id = bt.location_id
       LEFT JOIN contracts c ON c.id = bt.contract_id
       WHERE bu.is_deleted = 0 AND bt.is_deleted = 0 AND ${bankScope.clause}${bankExtra}
       ORDER BY bt.tx_date DESC, bt.id DESC`
    )
    .all(...bankParams);

  const unallocatedBankCount = isAdmin
    ? (
        db
          .prepare(
            `SELECT COUNT(*) as c FROM bank_transactions bt
             JOIN bank_uploads bu ON bu.id = bt.upload_id
             WHERE bu.is_deleted = 0 AND bt.is_deleted = 0 AND bt.location_id IS NULL AND bt.status NOT IN ('Rejected')`
          )
          .get() as { c: number }
      ).c
    : 0;

  // D. Customer Receipts & RA Bills (preventing duplicate income counting)
  const recScope = woClause('cr.contract_id', 'cr.location_id');
  const recParams = [...recScope.params];
  let recExtra = dateFilter('cr.receipt_date', recParams);
  if (contractId) {
    recExtra += ' AND cr.contract_id = ?';
    recParams.push(contractId);
  }
  const receipts = db
    .prepare(
      `SELECT cr.*, l.name as location_name, c.work_order_number, c.client_name, rb.bill_number as ra_bill_number
       FROM customer_receipts cr
       JOIN locations l ON l.id = cr.location_id
       JOIN contracts c ON c.id = cr.contract_id
       LEFT JOIN ra_bills rb ON rb.id = cr.ra_bill_id
       WHERE cr.is_deleted = 0 AND ${recScope.clause}${recExtra}
       ORDER BY cr.receipt_date DESC, cr.id DESC`
    )
    .all(...recParams) as Array<{
      id: number;
      receipt_date: string;
      contract_id: number;
      location_id: number;
      amount: number;
      ra_bill_id: number | null;
    }>;

  const raScope = woClause('rb.contract_id', 'rb.location_id');
  const raParams = [...raScope.params];
  let raExtra = dateFilter('rb.submission_date', raParams);
  if (contractId) {
    raExtra += ' AND rb.contract_id = ?';
    raParams.push(contractId);
  }
  const raAgg = db
    .prepare(
      `SELECT COALESCE(SUM(rb.bill_amount), 0) as submitted,
              COALESCE(SUM(rb.approved_amount), 0) as approved,
              COALESCE(SUM(rb.received_amount), 0) as ra_received,
              COALESCE(SUM(CASE WHEN (CASE WHEN rb.approved_amount > 0 THEN rb.approved_amount ELSE rb.bill_amount END) - rb.received_amount > 0
                                THEN (CASE WHEN rb.approved_amount > 0 THEN rb.approved_amount ELSE rb.bill_amount END) - rb.received_amount ELSE 0 END), 0) as pending_customer
       FROM ra_bills rb
       WHERE rb.is_deleted = 0 AND rb.status != 'Reversed' AND ${raScope.clause}${raExtra}`
    )
    .get(...raParams) as {
    submitted: number;
    approved: number;
    ra_received: number;
    pending_customer: number;
  };

  // Direct receipts NOT already linked to an RA Bill + RA Bill received = deduplicated Total Money Received!
  const unlinkedDirectReceipts = receipts
    .filter((r) => !r.ra_bill_id)
    .reduce((s, r) => s + r.amount, 0);
  const totalMoneyReceived = Math.round((raAgg.ra_received + unlinkedDirectReceipts) * 100) / 100;

  // Contract Value (distinct from Income Received!)
  const conScope = woClause('c.id', 'c.location_id');
  const conParams = [...conScope.params];
  let conExtra = '';
  if (contractId) {
    conExtra += ' AND c.id = ?';
    conParams.push(contractId);
  }
  const contractValue = isAdmin
    ? (
        db
          .prepare(`SELECT COALESCE(SUM(c.contract_value), 0) as v FROM contracts c WHERE c.is_deleted = 0 AND ${conScope.clause}${conExtra}`)
          .get(...conParams) as { v: number }
      ).v
    : 0;

  // Labour Payments & Pending Labour Wages
  const lpScope = woClause('COALESCE(lp.contract_id, w.contract_id)', 'lp.location_id');
  const lpParams = [...lpScope.params];
  let lpExtra = dateFilter('lp.payment_date', lpParams);
  if (contractId) {
    lpExtra += ' AND COALESCE(lp.contract_id, w.contract_id) = ?';
    lpParams.push(contractId);
  }
  const labourPaid = (
    db
      .prepare(
        `SELECT COALESCE(SUM(lp.amount), 0) as s FROM labour_payments lp
         JOIN workers w ON w.id = lp.worker_id
         WHERE lp.is_deleted = 0 AND ${lpScope.clause}${lpExtra} AND lp.payment_type IN ('Wage', 'Advance')`
      )
      .get(...lpParams) as { s: number }
  ).s;

  const advanceSummary = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN lp.payment_type = 'Advance' THEN lp.amount ELSE 0 END), 0) as given_amt,
              COALESCE(SUM(CASE WHEN lp.payment_type = 'Recovery' THEN lp.amount ELSE 0 END), 0) as recovered_amt
       FROM labour_payments lp
       JOIN workers w ON w.id = lp.worker_id
       WHERE lp.is_deleted = 0 AND ${lpScope.clause}${lpExtra}`
    )
    .get(...lpParams) as { given_amt: number; recovered_amt: number };
  const advancesOutstanding = Math.max(0, Math.round((advanceSummary.given_amt - advanceSummary.recovered_amt) * 100) / 100);

  // Approved/Paid Payroll Runs (tracked separately to prevent double counting with direct labour wages)
  const prScope = woClause('pr.contract_id', 'pr.location_id');
  const prParams = [...prScope.params];
  let prExtra = '';
  if (fromDate) {
    prExtra += ` AND pr.payroll_month >= ?`;
    prParams.push(fromDate.slice(0, 7));
  }
  if (toDate) {
    prExtra += ` AND pr.payroll_month <= ?`;
    prParams.push(toDate.slice(0, 7));
  }
  if (contractId) {
    prExtra += ' AND pr.contract_id = ?';
    prParams.push(contractId);
  }
  const payrollDisbursed = (
    db
      .prepare(
        `SELECT COALESCE(SUM(pr.total_net_payable), 0) as s
         FROM payroll_runs pr
         WHERE pr.is_deleted = 0 AND pr.status IN ('Approved', 'Paid') AND ${prScope.clause}${prExtra}`
      )
      .get(...prParams) as { s: number }
  ).s;

  const wScope = woClause('w.contract_id', 'w.location_id');
  const wParams = [...wScope.params];
  let wExtra = '';
  if (contractId) {
    wExtra += ' AND w.contract_id = ?';
    wParams.push(contractId);
  }
  const pendingLabourRows = db
    .prepare(
      `SELECT COALESCE((SELECT SUM(CASE WHEN a.status='Present' THEN a.wage_snapshot WHEN a.status='Half-Day' THEN a.wage_snapshot*0.5 ELSE 0 END) FROM attendance a WHERE a.worker_id = w.id AND a.is_approved = 1), 0) -
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.is_deleted = 0 AND lp.payment_type IN ('Wage', 'Recovery')), 0) as pending
       FROM workers w WHERE w.is_deleted = 0 AND ${wScope.clause}${wExtra}`
    )
    .all(...wParams) as Array<{ pending: number }>;
  const pendingLabourPayments = pendingLabourRows.reduce((s, r) => s + Math.max(0, r.pending), 0);

  const totalApprovedExpenses = expenses
    .filter((e) => e.status === 'Approved')
    .reduce((s, e) => s + e.amount, 0);

  const netCashMovement = Math.round((totalMoneyReceived - totalApprovedExpenses - labourPaid - payrollDisbursed) * 100) / 100;

  // E. Monthly Profit & Loss Breakdown (deduplicated: RA received + unlinked receipts vs Approved Expenses + Labour Paid + Approved/Paid Payroll)
  const monthBuckets = new Map<
    string,
    {
      month: string;
      ra_received: number;
      direct_receipts: number;
      total_income: number;
      approved_expenses: number;
      labour_paid: number;
      payroll_paid: number;
      material_cost: number;
      total_outflow: number;
      net_profit_loss: number;
      margin_pct: number;
    }
  >();

  const ensureMonthBucket = (m: string) => {
    const key = /^\d{4}-\d{2}$/.test(m) ? m : '';
    if (!key) return null;
    let b = monthBuckets.get(key);
    if (!b) {
      b = {
        month: key,
        ra_received: 0,
        direct_receipts: 0,
        total_income: 0,
        approved_expenses: 0,
        labour_paid: 0,
        payroll_paid: 0,
        material_cost: 0,
        total_outflow: 0,
        net_profit_loss: 0,
        margin_pct: 0,
      };
      monthBuckets.set(key, b);
    }
    return b;
  };

  // RA received by month (actual_payment_date or submission_date)
  const raMonthlyRows = db
    .prepare(
      `SELECT substr(COALESCE(NULLIF(rb.actual_payment_date, ''), rb.submission_date), 1, 7) as m,
              COALESCE(SUM(rb.received_amount), 0) as amt
       FROM ra_bills rb
       WHERE rb.is_deleted = 0 AND rb.status != 'Reversed' AND rb.received_amount > 0 AND ${raScope.clause}${raExtra}
       GROUP BY m`
    )
    .all(...raParams) as Array<{ m: string; amt: number }>;
  for (const r of raMonthlyRows) {
    const b = ensureMonthBucket(r.m);
    if (b) b.ra_received += r.amt;
  }

  for (const rec of receipts) {
    if (rec.ra_bill_id) continue; // avoid double counting with RA bills
    const b = ensureMonthBucket(String(rec.receipt_date || '').slice(0, 7));
    if (b) b.direct_receipts += rec.amount;
  }

  const expMonthlyRows = db
    .prepare(
      `SELECT substr(e.expense_date, 1, 7) as m, COALESCE(SUM(e.amount), 0) as amt
       FROM expenses e
       WHERE e.is_deleted = 0 AND e.status = 'Approved' AND ${expScope.clause}${expExtra}
       GROUP BY m`
    )
    .all(...expParams) as Array<{ m: string; amt: number }>;
  for (const r of expMonthlyRows) {
    const b = ensureMonthBucket(r.m);
    if (b) b.approved_expenses += r.amt;
  }

  const lpMonthlyRows = db
    .prepare(
      `SELECT substr(lp.payment_date, 1, 7) as m, COALESCE(SUM(lp.amount), 0) as amt
       FROM labour_payments lp
       JOIN workers w ON w.id = lp.worker_id
       WHERE lp.is_deleted = 0 AND lp.payment_type IN ('Wage', 'Advance') AND ${lpScope.clause}${lpExtra}
       GROUP BY m`
    )
    .all(...lpParams) as Array<{ m: string; amt: number }>;
  for (const r of lpMonthlyRows) {
    const b = ensureMonthBucket(r.m);
    if (b) b.labour_paid += r.amt;
  }

  const prMonthlyRows = db
    .prepare(
      `SELECT pr.payroll_month as m, COALESCE(SUM(pr.total_net_payable), 0) as amt
       FROM payroll_runs pr
       WHERE pr.is_deleted = 0 AND pr.status IN ('Approved', 'Paid') AND ${prScope.clause}${prExtra}
       GROUP BY m`
    )
    .all(...prParams) as Array<{ m: string; amt: number }>;
  for (const r of prMonthlyRows) {
    const b = ensureMonthBucket(r.m);
    if (b) b.payroll_paid += r.amt;
  }

  const matMonthlyRows = db
    .prepare(
      `SELECT substr(m.entry_date, 1, 7) as m,
              COALESCE(SUM(CASE WHEN m.amount > 0 THEN m.amount ELSE m.quantity * m.unit_rate END), 0) as amt
       FROM materials m
       WHERE m.is_deleted = 0 AND m.entry_type = 'Inward' AND ${matScope.clause}${matExtra}
       GROUP BY m`
    )
    .all(...matParams) as Array<{ m: string; amt: number }>;
  for (const r of matMonthlyRows) {
    const b = ensureMonthBucket(r.m);
    if (b) b.material_cost += r.amt;
  }

  const monthlyPnL = Array.from(monthBuckets.values())
    .map((b) => {
      const totalIncome = Math.round((b.ra_received + b.direct_receipts) * 100) / 100;
      const totalOutflow = Math.round((b.approved_expenses + b.labour_paid + b.payroll_paid) * 100) / 100;
      const net = Math.round((totalIncome - totalOutflow) * 100) / 100;
      const marginPct = totalIncome > 0 ? Math.round((net / totalIncome) * 1000) / 10 : 0;
      return {
        month: b.month,
        ra_received: Math.round(b.ra_received * 100) / 100,
        direct_receipts: Math.round(b.direct_receipts * 100) / 100,
        total_income: totalIncome,
        approved_expenses: Math.round(b.approved_expenses * 100) / 100,
        labour_paid: Math.round(b.labour_paid * 100) / 100,
        payroll_paid: Math.round(b.payroll_paid * 100) / 100,
        material_cost: Math.round(b.material_cost * 100) / 100,
        total_outflow: totalOutflow,
        net_profit_loss: net,
        margin_pct: marginPct,
      };
    })
    .sort((a, b) => b.month.localeCompare(a.month));

  // F. Project / Work-Order-Wise Profit & Loss Summary (strictly scoped)
  const projScope = woClause('c.id', 'c.location_id');
  const projParams = [...projScope.params];
  let projExtra = '';
  if (contractId) {
    projExtra += ' AND c.id = ?';
    projParams.push(contractId);
  }
  const projectRowsRaw = db
    .prepare(
      `SELECT c.id, c.work_order_number, c.client_name, c.status, c.contract_value,
              l.id as location_id, l.name as location_name, l.work_type,
              COALESCE((SELECT SUM(rb.bill_amount) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) as ra_billed,
              COALESCE((SELECT SUM(rb.approved_amount) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) as ra_approved,
              COALESCE((SELECT SUM(rb.received_amount) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) as ra_received,
              COALESCE((SELECT SUM(cr.amount) FROM customer_receipts cr WHERE cr.contract_id = c.id AND cr.is_deleted = 0 AND cr.ra_bill_id IS NULL), 0) as direct_receipts,
              COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.contract_id = c.id AND e.is_deleted = 0 AND e.status = 'Approved'), 0) as approved_expenses,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp JOIN workers w ON w.id = lp.worker_id WHERE COALESCE(lp.contract_id, w.contract_id) = c.id AND lp.is_deleted = 0 AND lp.payment_type IN ('Wage', 'Advance')), 0) as labour_paid,
              COALESCE((SELECT SUM(pr.total_net_payable) FROM payroll_runs pr WHERE pr.contract_id = c.id AND pr.is_deleted = 0 AND pr.status IN ('Approved', 'Paid')), 0) as payroll_paid,
              COALESCE((SELECT SUM(CASE WHEN m.amount > 0 THEN m.amount ELSE m.quantity * m.unit_rate END) FROM materials m WHERE m.contract_id = c.id AND m.is_deleted = 0 AND m.entry_type = 'Inward'), 0) as material_cost
       FROM contracts c
       JOIN locations l ON l.id = c.location_id
       WHERE c.is_deleted = 0 AND l.is_deleted = 0 AND ${projScope.clause}${projExtra}
       ORDER BY l.name ASC, c.work_order_number ASC`
    )
    .all(...projParams) as Array<{
      id: number;
      work_order_number: string;
      client_name: string;
      status: string;
      contract_value: number;
      location_id: number;
      location_name: string;
      work_type: string;
      ra_billed: number;
      ra_approved: number;
      ra_received: number;
      direct_receipts: number;
      approved_expenses: number;
      labour_paid: number;
      payroll_paid: number;
      material_cost: number;
    }>;

  const projectPnL = projectRowsRaw.map((p) => {
    const totalIncome = Math.round((p.ra_received + p.direct_receipts) * 100) / 100;
    const totalOutflow = Math.round((p.approved_expenses + p.labour_paid + p.payroll_paid) * 100) / 100;
    const pendingReceivables = Math.max(0, Math.round(((p.ra_approved > 0 ? p.ra_approved : p.ra_billed) - p.ra_received) * 100) / 100);
    const net = Math.round((totalIncome - totalOutflow) * 100) / 100;
    const marginPct = totalIncome > 0 ? Math.round((net / totalIncome) * 1000) / 10 : 0;
    return {
      contract_id: p.id,
      work_order_number: p.work_order_number,
      client_name: p.client_name,
      status: p.status,
      location_id: p.location_id,
      location_name: p.location_name,
      work_type: p.work_type,
      contract_value: isAdmin ? Math.round(p.contract_value * 100) / 100 : 0,
      ra_billed: Math.round(p.ra_billed * 100) / 100,
      ra_received: Math.round(p.ra_received * 100) / 100,
      direct_receipts: Math.round(p.direct_receipts * 100) / 100,
      total_income: totalIncome,
      approved_expenses: Math.round(p.approved_expenses * 100) / 100,
      labour_paid: Math.round(p.labour_paid * 100) / 100,
      payroll_paid: Math.round(p.payroll_paid * 100) / 100,
      material_cost: Math.round(p.material_cost * 100) / 100,
      total_outflow: totalOutflow,
      pending_receivables: pendingReceivables,
      net_profit_loss: net,
      margin_pct: marginPct,
    };
  });

  // Company-Wide Site Comparison Matrix (Mode B)
  const siteComparison =
    mode === 'company' && isAdmin
      ? db
          .prepare(
            `SELECT l.id, l.name, l.work_type,
                    COALESCE((SELECT SUM(c.contract_value) FROM contracts c WHERE c.location_id = l.id AND c.is_deleted = 0), 0) as contract_value,
                    COALESCE((SELECT SUM(rb.bill_amount) FROM ra_bills rb WHERE rb.location_id = l.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) as ra_submitted,
                    COALESCE((SELECT SUM(rb.approved_amount) FROM ra_bills rb WHERE rb.location_id = l.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) as ra_approved,
                    COALESCE((SELECT SUM(rb.received_amount) FROM ra_bills rb WHERE rb.location_id = l.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) +
                    COALESCE((SELECT SUM(cr.amount) FROM customer_receipts cr WHERE cr.location_id = l.id AND cr.is_deleted = 0 AND cr.ra_bill_id IS NULL), 0) as money_received,
                    COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.location_id = l.id AND e.is_deleted = 0 AND e.status = 'Approved'), 0) as approved_expenses,
                    COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.location_id = l.id AND lp.is_deleted = 0 AND lp.payment_type IN ('Wage', 'Advance')), 0) as labour_paid,
                    COALESCE((SELECT SUM(pr.total_net_payable) FROM payroll_runs pr WHERE pr.location_id = l.id AND pr.is_deleted = 0 AND pr.status IN ('Approved', 'Paid')), 0) as payroll_paid,
                    COALESCE((SELECT SUM(m.amount) FROM materials m WHERE m.location_id = l.id AND m.is_deleted = 0 AND m.entry_type = 'Inward'), 0) as material_cost
             FROM locations l
             WHERE l.is_deleted = 0
             ORDER BY l.name ASC`
          )
          .all()
      : [];

  const bankAcctParams: unknown[] = [];
  const bankAcctWoSql = isAdmin ? '1=1' : buildWorkOrderScopeSql(user, 'contract_id', bankAcctParams);
  const bankAccounts = (
    db
      .prepare(`SELECT DISTINCT bank_account FROM bank_transactions WHERE is_deleted = 0 AND bank_account != '' AND ${bankAcctWoSql} ORDER BY bank_account ASC`)
      .all(...bankAcctParams) as Array<{ bank_account: string }>
  ).map((b) => b.bank_account);

  res.json({
    mode,
    summary: {
      contract_value: Math.round(contractValue * 100) / 100,
      ra_bills_submitted: Math.round(raAgg.submitted * 100) / 100,
      ra_amount_approved: Math.round(raAgg.approved * 100) / 100,
      total_money_received: totalMoneyReceived,
      total_expenses: Math.round(totalApprovedExpenses * 100) / 100,
      material_purchase_cost: Math.round(materialPurchaseCost * 100) / 100,
      available_stock_value: Math.round(availableStockValue * 100) / 100,
      labour_payments: Math.round(labourPaid * 100) / 100,
      payroll_disbursed: Math.round(payrollDisbursed * 100) / 100,
      advances_outstanding: advancesOutstanding,
      pending_customer_payments: Math.round(raAgg.pending_customer * 100) / 100,
      pending_supplier_payments: Math.round(pendingSupplierPayments * 100) / 100,
      pending_labour_payments: Math.round(pendingLabourPayments * 100) / 100,
      unallocated_bank_transactions: unallocatedBankCount,
      net_cash_movement: netCashMovement,
    },
    expenses,
    materials,
    bankTransactions,
    receipts,
    siteComparison,
    monthlyPnL,
    projectPnL,
    bankAccounts,
  });
});

// ================= DATABASE BACKUP RESTORE VERIFICATION (ADMIN) =================

siteFinancialsRouter.post('/admin/restore-verify', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const snapshot = req.body;
  if (!snapshot || typeof snapshot !== 'object' || !snapshot.exported_at || !Array.isArray(snapshot.locations)) {
    res.status(400).json({ error: 'Invalid Contractor Management System backup JSON file format' });
    return;
  }

  const counts = {
    locations: Array.isArray(snapshot.locations) ? snapshot.locations.length : 0,
    contracts: Array.isArray(snapshot.contracts) ? snapshot.contracts.length : 0,
    workers: Array.isArray(snapshot.workers) ? snapshot.workers.length : 0,
    attendance: Array.isArray(snapshot.attendance) ? snapshot.attendance.length : 0,
    expenses: Array.isArray(snapshot.expenses) ? snapshot.expenses.length : 0,
    ra_bills: Array.isArray(snapshot.ra_bills) ? snapshot.ra_bills.length : 0,
    materials: Array.isArray(snapshot.materials) ? snapshot.materials.length : 0,
  };

  logActivity(
    req.user,
    'BACKUP_VERIFIED',
    'Backup',
    '',
    `Verified backup snapshot from ${snapshot.exported_at} (${counts.locations} locations, ${counts.contracts} contracts)`
  );

  res.json({
    ok: true,
    exported_at: snapshot.exported_at,
    exported_by: snapshot.exported_by || 'Unknown',
    counts,
  });
});

// ================= ADMIN SOFT-DELETED BUSINESS RECORDS RECOVERY =================

const RESTORABLE_ENTITIES: Record<
  string,
  { table: string; label: string; reactivateOnRestore?: boolean }
> = {
  locations: { table: 'locations', label: 'Location', reactivateOnRestore: true },
  contracts: { table: 'contracts', label: 'Contract / Work Order' },
  workers: { table: 'workers', label: 'Worker', reactivateOnRestore: true },
  painting_works: { table: 'painting_works', label: 'Painting Work' },
  scaffolding_records: { table: 'scaffolding_records', label: 'Scaffolding Entry' },
  materials: { table: 'materials', label: 'Material Entry' },
  expenses: { table: 'expenses', label: 'Site Expense' },
  ra_bills: { table: 'ra_bills', label: 'RA Bill' },
  labour_payments: { table: 'labour_payments', label: 'Labour Payment' },
  customer_receipts: { table: 'customer_receipts', label: 'Customer Receipt' },
  bank_transactions: { table: 'bank_transactions', label: 'Bank Transaction' },
  worker_deductions: { table: 'worker_deductions', label: 'Worker Deduction' },
  payroll_runs: { table: 'payroll_runs', label: 'Payroll Run' },
  iocl_form_submissions: { table: 'iocl_form_submissions', label: 'IOCL Form Submission' },
  email_logs: { table: 'email_logs', label: 'Email Record' },
  staff_registrations: { table: 'staff_registrations', label: 'Worker Registration' },
};

siteFinancialsRouter.get('/admin/deleted-records', requireAuth, requireRole('admin'), (_req: AuthedRequest, res) => {
  type DeletedItem = {
    entity: string;
    entity_label: string;
    id: number;
    title: string;
    subtitle: string;
    location_name: string | null;
    deleted_by_name: string | null;
    deleted_by_role: string | null;
    deleted_at: string | null;
    delete_reason: string;
  };

  const results: DeletedItem[] = [];

  const queries: Array<{ entity: string; label: string; sql: string }> = [
    {
      entity: 'locations',
      label: 'Location',
      sql: `SELECT l.id, l.name as title, l.work_type || ' · ' || l.address as subtitle, l.name as location_name,
                   u.full_name as deleted_by_name, u.role as deleted_by_role, l.deleted_at, COALESCE(l.delete_reason, '') as delete_reason
            FROM locations l LEFT JOIN users u ON u.id = l.deleted_by WHERE l.is_deleted = 1`,
    },
    {
      entity: 'contracts',
      label: 'Contract / Work Order',
      sql: `SELECT c.id, c.work_order_number || ' — ' || c.client_name as title, c.status || ' · ₹' || CAST(c.contract_value AS TEXT) as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, c.deleted_at, COALESCE(c.delete_reason, '') as delete_reason
            FROM contracts c LEFT JOIN locations l ON l.id = c.location_id LEFT JOIN users u ON u.id = c.deleted_by WHERE c.is_deleted = 1`,
    },
    {
      entity: 'workers',
      label: 'Worker',
      sql: `SELECT w.id, w.name || CASE WHEN w.staff_code != '' THEN ' (' || w.staff_code || ')' ELSE '' END as title,
                   w.mobile || ' · ' || w.work_type as subtitle, l.name as location_name,
                   u.full_name as deleted_by_name, u.role as deleted_by_role, w.deleted_at, COALESCE(w.delete_reason, '') as delete_reason
            FROM workers w LEFT JOIN locations l ON l.id = w.location_id LEFT JOIN users u ON u.id = w.deleted_by WHERE w.is_deleted = 1`,
    },
    {
      entity: 'painting_works',
      label: 'Painting Work',
      sql: `SELECT p.id, p.work_description as title, p.work_date || ' · ₹' || CAST(p.amount AS TEXT) as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, p.deleted_at, COALESCE(p.delete_reason, '') as delete_reason
            FROM painting_works p LEFT JOIN locations l ON l.id = p.location_id LEFT JOIN users u ON u.id = p.deleted_by WHERE p.is_deleted = 1`,
    },
    {
      entity: 'scaffolding_records',
      label: 'Scaffolding Entry',
      sql: `SELECT s.id, s.record_type || ': ' || s.material_name as title, s.record_date || ' · ' || CAST(s.quantity AS TEXT) || ' ' || s.unit as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, s.deleted_at, COALESCE(s.delete_reason, '') as delete_reason
            FROM scaffolding_records s LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN users u ON u.id = s.deleted_by WHERE s.is_deleted = 1`,
    },
    {
      entity: 'materials',
      label: 'Material Entry',
      sql: `SELECT m.id, m.entry_type || ': ' || m.description as title, m.entry_date || ' · ' || CAST(m.quantity AS TEXT) || ' ' || m.unit as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, m.deleted_at, COALESCE(m.delete_reason, '') as delete_reason
            FROM materials m LEFT JOIN locations l ON l.id = m.location_id LEFT JOIN users u ON u.id = m.deleted_by WHERE m.is_deleted = 1`,
    },
    {
      entity: 'expenses',
      label: 'Site Expense',
      sql: `SELECT e.id, COALESCE(NULLIF(e.voucher_number, ''), 'Expense #' || CAST(e.id AS TEXT)) || ' — ' || e.description as title,
                   e.expense_date || ' · ' || e.category || ' · ₹' || CAST(e.amount AS TEXT) as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, e.deleted_at, COALESCE(e.delete_reason, '') as delete_reason
            FROM expenses e LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN users u ON u.id = e.deleted_by WHERE e.is_deleted = 1`,
    },
    {
      entity: 'ra_bills',
      label: 'RA Bill',
      sql: `SELECT rb.id, rb.bill_number as title, rb.submission_date || ' · ' || rb.status || ' · ₹' || CAST(rb.bill_amount AS TEXT) as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, rb.deleted_at, COALESCE(rb.delete_reason, '') as delete_reason
            FROM ra_bills rb LEFT JOIN locations l ON l.id = rb.location_id LEFT JOIN users u ON u.id = rb.deleted_by WHERE rb.is_deleted = 1`,
    },
    {
      entity: 'labour_payments',
      label: 'Labour Payment',
      sql: `SELECT lp.id, lp.payment_type || ' — ' || COALESCE(w.name, 'Worker #' || CAST(lp.worker_id AS TEXT)) as title,
                   lp.payment_date || ' · ₹' || CAST(lp.amount AS TEXT) as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, lp.deleted_at, COALESCE(lp.delete_reason, '') as delete_reason
            FROM labour_payments lp LEFT JOIN workers w ON w.id = lp.worker_id LEFT JOIN locations l ON l.id = lp.location_id LEFT JOIN users u ON u.id = lp.deleted_by WHERE lp.is_deleted = 1`,
    },
    {
      entity: 'customer_receipts',
      label: 'Customer Receipt',
      sql: `SELECT cr.id, cr.receipt_number as title, cr.receipt_date || ' · ₹' || CAST(cr.amount AS TEXT) as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, cr.deleted_at, COALESCE(cr.delete_reason, '') as delete_reason
            FROM customer_receipts cr LEFT JOIN locations l ON l.id = cr.location_id LEFT JOIN users u ON u.id = cr.deleted_by WHERE cr.is_deleted = 1`,
    },
    {
      entity: 'bank_transactions',
      label: 'Bank Transaction',
      sql: `SELECT bt.id, bt.description as title, bt.tx_date || ' · ₹' || CAST(bt.amount AS TEXT) as subtitle,
                   NULL as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, bt.deleted_at, COALESCE(bt.delete_reason, '') as delete_reason
            FROM bank_transactions bt LEFT JOIN users u ON u.id = bt.deleted_by WHERE bt.is_deleted = 1`,
    },
    {
      entity: 'worker_deductions',
      label: 'Worker Deduction',
      sql: `SELECT wd.id, wd.deduction_type || ' (' || wd.deduction_month || ')' as title, '₹' || CAST(wd.amount AS TEXT) || ' · ' || wd.status as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, wd.deleted_at, COALESCE(wd.delete_reason, '') as delete_reason
            FROM worker_deductions wd LEFT JOIN locations l ON l.id = wd.location_id LEFT JOIN users u ON u.id = wd.deleted_by WHERE wd.is_deleted = 1`,
    },
    {
      entity: 'payroll_runs',
      label: 'Payroll Run',
      sql: `SELECT pr.id, 'Payroll ' || pr.payroll_month as title, pr.status || ' · ' || CAST(pr.total_workers AS TEXT) || ' workers' as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, pr.deleted_at, COALESCE(pr.delete_reason, '') as delete_reason
            FROM payroll_runs pr LEFT JOIN locations l ON l.id = pr.location_id LEFT JOIN users u ON u.id = pr.deleted_by WHERE pr.is_deleted = 1`,
    },
    {
      entity: 'iocl_form_submissions',
      label: 'IOCL Form Submission',
      sql: `SELECT i.id, i.form_type || ' (' || i.period_month || ')' as title, i.status as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, i.deleted_at, COALESCE(i.delete_reason, '') as delete_reason
            FROM iocl_form_submissions i LEFT JOIN locations l ON l.id = i.location_id LEFT JOIN users u ON u.id = i.deleted_by WHERE i.is_deleted = 1`,
    },
    {
      entity: 'email_logs',
      label: 'Email Record',
      sql: `SELECT el.id, el.subject as title, el.recipient_emails as subtitle,
                   el.location_name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, el.deleted_at, COALESCE(el.delete_reason, '') as delete_reason
            FROM email_logs el LEFT JOIN users u ON u.id = el.deleted_by WHERE el.is_deleted = 1`,
    },
    {
      entity: 'staff_registrations',
      label: 'Worker Registration',
      sql: `SELECT sr.id, sr.full_name as title, sr.mobile || ' · ' || sr.work_type as subtitle,
                   l.name as location_name, u.full_name as deleted_by_name, u.role as deleted_by_role, sr.deleted_at, COALESCE(sr.delete_reason, '') as delete_reason
            FROM staff_registrations sr LEFT JOIN locations l ON l.id = sr.requested_location_id LEFT JOIN users u ON u.id = sr.deleted_by WHERE sr.is_deleted = 1`,
    },
  ];

  for (const q of queries) {
    const rows = db.prepare(q.sql).all() as Array<Omit<DeletedItem, 'entity' | 'entity_label'>>;
    for (const r of rows) {
      results.push({ ...r, entity: q.entity, entity_label: q.label });
    }
  }

  results.sort((a, b) => String(b.deleted_at || '').localeCompare(String(a.deleted_at || '')));
  res.json({ deletedRecords: results });
});

siteFinancialsRouter.post(
  '/admin/deleted-records/:entity/:id/restore',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const entityKey = String(req.params.entity || '');
    const spec = RESTORABLE_ENTITIES[entityKey];
    if (!spec) {
      res.status(400).json({ error: 'Unsupported record category for restore' });
      return;
    }
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid record ID' });
      return;
    }

    const existing = db.prepare(`SELECT id FROM ${spec.table} WHERE id = ? AND is_deleted = 1`).get(id) as
      | { id: number }
      | undefined;
    if (!existing) {
      res.status(404).json({ error: `${spec.label} #${id} is not in archived/deleted records` });
      return;
    }

    db.transaction(() => {
      if (spec.table === 'materials') {
        const mat = db.prepare(`SELECT transfer_group_id FROM materials WHERE id = ?`).get(id) as
          | { transfer_group_id?: string }
          | undefined;
        if (mat?.transfer_group_id) {
          db.prepare(
            `UPDATE materials
             SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, delete_reason = '',
                 updated_by = ?, updated_at = datetime('now')
             WHERE transfer_group_id = ?`
          ).run(req.user!.id, mat.transfer_group_id);
          return;
        }
      }
      if (spec.reactivateOnRestore) {
        db.prepare(
          `UPDATE ${spec.table}
           SET is_deleted = 0, is_active = 1, deleted_by = NULL, deleted_at = NULL, delete_reason = '',
               updated_by = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(req.user!.id, id);
      } else {
        db.prepare(
          `UPDATE ${spec.table}
           SET is_deleted = 0, deleted_by = NULL, deleted_at = NULL, delete_reason = '',
               updated_by = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(req.user!.id, id);
      }
    })();

    logActivity(req.user, 'RECORD_RESTORED', spec.label, id, `Admin restored soft-deleted ${spec.label} #${id}`);
    res.json({ ok: true, entity: entityKey, id });
  }
);
