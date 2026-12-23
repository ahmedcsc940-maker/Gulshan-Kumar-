import crypto from 'crypto';
import { Router } from 'express';
import { db } from '../db.ts';
import {
  buildScopeFilterSql,
  canAccessContract,
  hasGranularPermission,
  logActivity,
  requireAuth,
  requirePermission,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { memoryUpload, savePrivateFile } from '../fileStorage.ts';
import { rememberExpenseOption } from './financeDocs.ts';
import { enforceNoDuplicateEntity } from '../duplicateGuard.ts';

export const dailyFinanceRouter = Router();

function generateNextCreditReceiptNumber(): string {
  const year = new Date().getFullYear();
  const prefix = `CR-${year}-`;
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM daily_credits WHERE receipt_number LIKE ?`)
    .get(`${prefix}%`) as { c: number };
  let seq = Number(row?.c || 0) + 1;
  while (true) {
    const candidate = `${prefix}${String(seq).padStart(4, '0')}`;
    const exists = db.prepare(`SELECT 1 FROM daily_credits WHERE receipt_number = ?`).get(candidate);
    if (!exists) return candidate;
    seq += 1;
  }
}

function buildCreditFingerprint(
  creditDate: string,
  amount: number,
  locId: number | null,
  receivedFrom: string,
  category: string,
  referenceNumber: string
): string {
  const raw = `${creditDate}|${amount.toFixed(2)}|${locId || 0}|${receivedFrom.trim().toLowerCase()}|${category.trim().toLowerCase()}|${referenceNumber.trim().toLowerCase()}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

// ================= DAILY CREDITS (MONEY RECEIVED) =================

dailyFinanceRouter.get(
  '/daily-credits',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('credits_view', 'credits_add', 'credits_edit', 'credits_approve', 'reports_view'),
  (req: AuthedRequest, res) => {
    const params: unknown[] = [];
    let where = buildScopeFilterSql(req.user!, 'dc.location_id', 'dc.contract_id', params);

    if (req.query.location_id) {
      where += ' AND dc.location_id = ?';
      params.push(Number(req.query.location_id));
    }
    if (req.query.contract_id) {
      where += ' AND dc.contract_id = ?';
      params.push(Number(req.query.contract_id));
    }
    if (req.query.month && /^\d{4}-\d{2}$/.test(String(req.query.month))) {
      where += ' AND substr(dc.credit_date, 1, 7) = ?';
      params.push(String(req.query.month));
    }
    if (req.query.from_date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from_date))) {
      where += ' AND dc.credit_date >= ?';
      params.push(String(req.query.from_date));
    }
    if (req.query.to_date && /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to_date))) {
      where += ' AND dc.credit_date <= ?';
      params.push(String(req.query.to_date));
    }
    if (req.query.category && String(req.query.category).trim()) {
      where += ' AND LOWER(TRIM(dc.category)) = LOWER(?)';
      params.push(String(req.query.category).trim());
    }
    if (req.query.payment_mode && String(req.query.payment_mode).trim()) {
      where += ' AND LOWER(TRIM(dc.payment_mode)) = LOWER(?)';
      params.push(String(req.query.payment_mode).trim());
    }
    if (req.query.status && String(req.query.status).trim()) {
      where += ' AND dc.status = ?';
      params.push(String(req.query.status).trim());
    }
    if (req.query.received_from && String(req.query.received_from).trim()) {
      where += ' AND LOWER(TRIM(dc.received_from)) LIKE ?';
      params.push(`%${String(req.query.received_from).trim().toLowerCase()}%`);
    }

    const credits = db
      .prepare(
        `SELECT dc.*,
                CASE WHEN f.is_deleted = 1 THEN NULL ELSE dc.receipt_file_id END as receipt_file_id,
                CASE WHEN f.is_deleted = 1 THEN NULL ELSE f.original_name END as receipt_filename,
                l.name as location_name,
                c.work_order_number,
                u.full_name as entered_by_name,
                vu.full_name as verified_by_name
         FROM daily_credits dc
         LEFT JOIN locations l ON l.id = dc.location_id
         LEFT JOIN contracts c ON c.id = dc.contract_id
         LEFT JOIN files f ON f.id = dc.receipt_file_id
         LEFT JOIN users u ON u.id = dc.entered_by
         LEFT JOIN users vu ON vu.id = dc.verified_by
         WHERE dc.is_deleted = 0 AND ${where}
         ORDER BY dc.credit_date DESC, dc.id DESC`
      )
      .all(...params);

    res.json({ credits });
  }
);

dailyFinanceRouter.post(
  '/daily-credits',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('credits_add'),
  memoryUpload.single('receipt'),
  (req: AuthedRequest, res) => {
    const {
      credit_date,
      location_id = null,
      contract_id = null,
      received_from = '',
      category = 'Client Payment',
      description = '',
      amount,
      payment_mode = 'Bank Transfer',
      account_name = 'Main Bank Account',
      reference_number = '',
      allow_duplicate = '0',
    } = req.body ?? {};

    const cleanDate = String(credit_date || '').trim();
    const cleanFrom = String(received_from || '').trim().slice(0, 160);
    const cleanCat = String(category || '').trim().slice(0, 60);
    const cleanDesc = String(description || '').trim().slice(0, 500);
    const cleanMode = String(payment_mode || 'Bank Transfer').trim().slice(0, 60);
    const cleanAccount = String(account_name || (cleanMode.toLowerCase() === 'cash' ? 'Cash in Hand' : 'Main Bank Account'))
      .trim()
      .slice(0, 120);
    const cleanRef = String(reference_number || '').trim().slice(0, 120);
    const numAmount = Math.round(Number(amount) * 100) / 100;

    if (!cleanDate || !cleanFrom || !cleanCat || !Number.isFinite(numAmount) || numAmount <= 0) {
      res.status(400).json({ error: 'Date, Received From, Category, and a positive Amount Received are required' });
      return;
    }

    let locId = location_id ? Number(location_id) : null;
    const conId = contract_id ? Number(contract_id) : null;
    if (conId) {
      const woRow = db
        .prepare(`SELECT location_id FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(conId) as { location_id: number } | undefined;
      if (!woRow) {
        res.status(404).json({ error: 'Selected work order not found' });
        return;
      }
      locId = woRow.location_id;
    }

    if (req.user!.role !== 'admin') {
      if (!conId || !canAccessContract(req.user!, conId, locId)) {
        res.status(403).json({ error: 'You must select one of your assigned Work Orders for daily credit entries' });
        return;
      }
    }

    const fp = buildCreditFingerprint(cleanDate, numAmount, locId, cleanFrom, cleanCat, cleanRef);
    const dup = db
      .prepare(
        `SELECT id, receipt_number, credit_date, amount, received_from FROM daily_credits
         WHERE is_deleted = 0 AND status != 'Reversed' AND fingerprint = ? AND fingerprint != ''
         LIMIT 1`
      )
      .get(fp) as { id: number; receipt_number: string; credit_date: string; amount: number; received_from: string } | undefined;
    if (dup) {
      if (
        !enforceNoDuplicateEntity(req, res, {
          entityType: 'Daily Credits',
          entityLabel: 'Credit Receipt',
          fieldLabel: 'Credit Entry',
          attemptedValue: `${cleanFrom} — INR ${numAmount} (${cleanDate})`,
          matches: [
            {
              id: dup.id,
              label: dup.receipt_number || `Credit #${dup.id}`,
              details: `${dup.credit_date} · INR ${dup.amount} · ${dup.received_from}`,
            },
          ],
          extraOverrideFlag: allow_duplicate,
          extraResponseFields: { duplicate_receipt: dup.receipt_number },
        })
      ) {
        return;
      }
    }

    try {
      let receiptFileId: string | null = null;
      if (req.file) {
        const saved = savePrivateFile({
          file: req.file,
          module: 'receipt',
          uploadedBy: req.user!.id,
          locationId: locId,
        });
        receiptFileId = saved.id;
      }

      const canAutoVerify =
        req.user!.role === 'admin' ||
        (hasGranularPermission(req.user!, 'credits_approve') && hasGranularPermission(req.user!, 'can_self_approve'));
      const initialStatus = canAutoVerify ? 'Approved' : 'Pending';
      const receiptNumber = generateNextCreditReceiptNumber();

      const info = db
        .prepare(
          `INSERT INTO daily_credits
            (receipt_number, credit_date, location_id, contract_id, received_from, category, description,
             amount, payment_mode, account_name, reference_number, receipt_file_id, status, fingerprint,
             entered_by, verified_by, verified_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          receiptNumber,
          cleanDate,
          locId,
          conId,
          cleanFrom,
          cleanCat,
          cleanDesc,
          numAmount,
          cleanMode,
          cleanAccount,
          cleanRef,
          receiptFileId,
          initialStatus,
          fp,
          req.user!.id,
          canAutoVerify ? req.user!.id : null,
          canAutoVerify ? new Date().toISOString() : null
        );

      rememberExpenseOption('received_from', cleanFrom, req.user!.id);
      rememberExpenseOption('credit_category', cleanCat, req.user!.id);
      rememberExpenseOption('account_name', cleanAccount, req.user!.id);

      logActivity(
        req.user,
        'CREDIT_CREATED',
        'Daily Credits',
        info.lastInsertRowid,
        `${receiptNumber} ${cleanCat}: INR ${numAmount} from ${cleanFrom} (${cleanMode} / ${cleanAccount}) [${initialStatus}]`
      );
      res.status(201).json({ id: info.lastInsertRowid, receipt_number: receiptNumber, status: initialStatus });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save daily credit entry' });
    }
  }
);

dailyFinanceRouter.put(
  '/daily-credits/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('credits_edit'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM daily_credits WHERE id = ? AND is_deleted = 0`).get(id) as
      | {
          id: number;
          receipt_number: string;
          credit_date: string;
          location_id: number | null;
          contract_id: number | null;
          received_from: string;
          category: string;
          description: string;
          amount: number;
          payment_mode: string;
          account_name: string;
          reference_number: string;
          status: string;
          row_version: number;
        }
      | undefined;

    if (!existing) {
      res.status(404).json({ error: 'Credit entry not found' });
      return;
    }
    if (req.user!.role !== 'admin') {
      if (!existing.location_id || !canAccessContract(req.user!, existing.contract_id, existing.location_id)) {
        res.status(403).json({ error: 'Access denied' });
        return;
      }
      if (existing.status !== 'Pending') {
        res.status(403).json({ error: 'Verified or rejected credit entries can only be edited by Admin' });
        return;
      }
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const nextDate = String(body.credit_date || existing.credit_date).trim();
    let nextLocId = body.location_id !== undefined ? (body.location_id ? Number(body.location_id) : null) : existing.location_id;
    const nextConId = body.contract_id !== undefined ? (body.contract_id ? Number(body.contract_id) : null) : existing.contract_id;
    if (nextConId) {
      const woRow = db
        .prepare(`SELECT location_id FROM contracts WHERE id = ? AND is_deleted = 0`)
        .get(nextConId) as { location_id: number } | undefined;
      if (woRow) nextLocId = woRow.location_id;
    }
    const nextFrom = String(body.received_from ?? existing.received_from).trim().slice(0, 160);
    const nextCat = String(body.category ?? existing.category).trim().slice(0, 60);
    const nextDesc = String(body.description ?? existing.description).trim().slice(0, 500);
    const nextAmount = body.amount !== undefined ? Math.round(Number(body.amount) * 100) / 100 : existing.amount;
    const nextMode = String(body.payment_mode ?? existing.payment_mode).trim().slice(0, 60);
    const nextAccount = String(body.account_name ?? existing.account_name).trim().slice(0, 120);
    const nextRef = String(body.reference_number ?? existing.reference_number).trim().slice(0, 120);

    if (!nextDate || !nextFrom || !nextCat || !Number.isFinite(nextAmount) || nextAmount <= 0) {
      res.status(400).json({ error: 'Date, Received From, Category, and positive amount are required' });
      return;
    }
    if (req.user!.role !== 'admin' && (!nextConId || !canAccessContract(req.user!, nextConId, nextLocId))) {
      res.status(403).json({ error: 'Not authorized for target work order' });
      return;
    }

    const nextFp = buildCreditFingerprint(nextDate, nextAmount, nextLocId, nextFrom, nextCat, nextRef);
    db.prepare(
      `UPDATE daily_credits
       SET credit_date = ?, location_id = ?, contract_id = ?, received_from = ?, category = ?,
           description = ?, amount = ?, payment_mode = ?, account_name = ?, reference_number = ?,
           fingerprint = ?, updated_by = ?, updated_at = datetime('now'), row_version = COALESCE(row_version, 1) + 1
       WHERE id = ?`
    ).run(
      nextDate,
      nextLocId,
      nextConId,
      nextFrom,
      nextCat,
      nextDesc,
      nextAmount,
      nextMode,
      nextAccount,
      nextRef,
      nextFp,
      req.user!.id,
      id
    );

    rememberExpenseOption('received_from', nextFrom, req.user!.id);
    rememberExpenseOption('credit_category', nextCat, req.user!.id);
    rememberExpenseOption('account_name', nextAccount, req.user!.id);

    logActivity(
      req.user,
      'CREDIT_UPDATED',
      'Daily Credits',
      id,
      `Updated ${existing.receipt_number} (${nextCat}, INR ${nextAmount} from ${nextFrom})`
    );
    res.json({ ok: true, row_version: Number(existing.row_version || 1) + 1 });
  }
);

dailyFinanceRouter.patch(
  '/daily-credits/:id/approval',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('credits_approve'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const { status, remarks = '' } = req.body ?? {};
    if (!['Approved', 'Rejected'].includes(status)) {
      res.status(400).json({ error: 'Status must be Approved or Rejected' });
      return;
    }

    const credit = db
      .prepare(`SELECT id, receipt_number, location_id, contract_id, entered_by, status FROM daily_credits WHERE id = ? AND is_deleted = 0`)
      .get(id) as
      | { id: number; receipt_number: string; location_id: number | null; contract_id: number | null; entered_by: number | null; status: string }
      | undefined;
    if (!credit) {
      res.status(404).json({ error: 'Credit entry not found' });
      return;
    }

    if (req.user!.role !== 'admin') {
      if (!credit.location_id || !canAccessContract(req.user!, credit.contract_id, credit.location_id)) {
        res.status(403).json({ error: 'Not authorized to verify credit entries outside your assigned scope' });
        return;
      }
      if (credit.entered_by === req.user!.id && !hasGranularPermission(req.user!, 'can_self_approve')) {
        res.status(403).json({
          error: 'Self-approval is disabled for your account. Another authorized approver or Admin must verify this credit receipt.',
        });
        return;
      }
    }

    const cleanRemarks = String(remarks || '').trim().slice(0, 300);
    db.prepare(
      `UPDATE daily_credits
       SET status = ?, approval_remarks = ?, verified_by = ?, verified_at = datetime('now'), updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(status, cleanRemarks, req.user!.id, req.user!.id, id);

    logActivity(
      req.user,
      `CREDIT_${status.toUpperCase()}`,
      'Daily Credits',
      id,
      `${req.user!.full_name} marked credit ${credit.receipt_number} as ${status}${cleanRemarks ? ` (${cleanRemarks})` : ''}`
    );
    res.json({ ok: true, status });
  }
);

dailyFinanceRouter.post('/daily-credits/:id/reverse', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    res.status(400).json({ error: 'A reversal reason (at least 5 characters) is mandatory for audit compliance' });
    return;
  }

  const credit = db
    .prepare(`SELECT id, receipt_number, status, amount, category FROM daily_credits WHERE id = ? AND is_deleted = 0`)
    .get(id) as { id: number; receipt_number: string; status: string; amount: number; category: string } | undefined;
  if (!credit) {
    res.status(404).json({ error: 'Credit entry not found' });
    return;
  }
  if (credit.status === 'Reversed') {
    res.status(409).json({ error: 'Credit entry is already reversed' });
    return;
  }

  db.prepare(
    `UPDATE daily_credits
     SET status = 'Reversed', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now'),
         updated_by = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(reason, req.user!.id, req.user!.id, id);

  logActivity(
    req.user,
    'CREDIT_REVERSED',
    'Daily Credits',
    id,
    `Reversed ${credit.receipt_number} (${credit.category}, INR ${credit.amount}). Reason: ${reason}`
  );
  res.json({ ok: true, status: 'Reversed' });
});

dailyFinanceRouter.delete(
  '/daily-credits/:id',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('credits_delete'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const credit = db
      .prepare(`SELECT id, receipt_number, status, received_from, location_id, contract_id FROM daily_credits WHERE id = ? AND is_deleted = 0`)
      .get(id) as
      | { id: number; receipt_number: string; status: string; received_from: string; location_id: number | null; contract_id: number | null }
      | undefined;
    if (!credit) {
      res.status(404).json({ error: 'Credit entry not found' });
      return;
    }

    if (req.user!.role !== 'admin') {
      if (!credit.location_id || !canAccessContract(req.user!, credit.contract_id, credit.location_id)) {
        res.status(403).json({ error: 'Not authorized to delete credit entries outside your assigned scope' });
        return;
      }
      if (credit.status !== 'Pending') {
        res.status(403).json({ error: 'Only Pending credit entries can be deleted by non-admin users' });
        return;
      }
    }
    if (credit.status === 'Approved') {
      res.status(409).json({
        error: 'Verified/Approved credit entries cannot be deleted. Use Controlled Reversal with a mandatory reason.',
      });
      return;
    }

    const reason = String(req.body?.reason || req.query.reason || `Archived by ${req.user!.full_name}`).trim().slice(0, 300);
    db.prepare(
      `UPDATE daily_credits
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?,
           updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(req.user!.id, reason, req.user!.id, id);

    logActivity(
      req.user,
      'CREDIT_SOFT_DELETED',
      'Daily Credits',
      id,
      `Archived credit ${credit.receipt_number} (${credit.received_from}). Reason: ${reason}`
    );
    res.json({ ok: true, soft_deleted: true });
  }
);

// ================= DAILY FINANCE SUMMARY & OPENING BALANCES =================

dailyFinanceRouter.get(
  '/daily-finance/summary',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_view', 'credits_view', 'reports_view', 'dashboard_view'),
  (req: AuthedRequest, res) => {
    const today = new Date().toISOString().slice(0, 10);
    const currentMonth = today.slice(0, 7);

    const period = String(req.query.period || 'monthly');
    let fromDate = typeof req.query.from_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from_date)
      ? req.query.from_date
      : '';
    let toDate = typeof req.query.to_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to_date)
      ? req.query.to_date
      : '';

    if (!fromDate || !toDate) {
      if (period === 'daily') {
        fromDate = today;
        toDate = today;
      } else if (period === 'weekly') {
        const d = new Date();
        d.setDate(d.getDate() - 6);
        fromDate = d.toISOString().slice(0, 10);
        toDate = today;
      } else {
        fromDate = `${currentMonth}-01`;
        toDate = today;
      }
    }

    const locFilter = req.query.location_id ? Number(req.query.location_id) : null;
    const conFilter = req.query.contract_id ? Number(req.query.contract_id) : null;
    const payModeFilter = typeof req.query.payment_mode === 'string' ? req.query.payment_mode.trim() : '';

    const expScopeParams: unknown[] = [];
    const expScope = buildScopeFilterSql(req.user!, 'e.location_id', 'e.contract_id', expScopeParams);
    const credScopeParams: unknown[] = [];
    const credScope = buildScopeFilterSql(req.user!, 'dc.location_id', 'dc.contract_id', credScopeParams);

    const buildExtra = (alias: string, params: unknown[]) => {
      let sql = '';
      if (locFilter) {
        sql += ` AND ${alias}.location_id = ?`;
        params.push(locFilter);
      }
      if (conFilter) {
        sql += ` AND ${alias}.contract_id = ?`;
        params.push(conFilter);
      }
      if (payModeFilter) {
        sql += ` AND LOWER(TRIM(${alias}.payment_mode)) = LOWER(?)`;
        params.push(payModeFilter);
      }
      return sql;
    };

    const round2 = (n: number) => Math.round(Number(n || 0) * 100) / 100;

    // 1. Today's & Monthly Approved Totals
    const eParamsAll = [...expScopeParams];
    const eExtraAll = buildExtra('e', eParamsAll);
    const eTotals = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN e.status = 'Approved' AND e.expense_date = ? THEN e.amount ELSE 0 END), 0) as today_expenses,
           COALESCE(SUM(CASE WHEN e.status = 'Approved' AND substr(e.expense_date, 1, 7) = ? THEN e.amount ELSE 0 END), 0) as monthly_expenses,
           COALESCE(SUM(CASE WHEN e.status = 'Approved' AND e.expense_date >= ? AND e.expense_date <= ? THEN e.amount ELSE 0 END), 0) as period_expenses,
           COALESCE(SUM(CASE WHEN e.status = 'Pending' THEN 1 ELSE 0 END), 0) as pending_expense_count,
           COALESCE(SUM(CASE WHEN e.status = 'Pending' THEN e.amount ELSE 0 END), 0) as pending_expense_amount,
           COALESCE(SUM(CASE WHEN e.status = 'Approved' AND LOWER(TRIM(e.payment_mode)) = 'cash' THEN e.amount ELSE 0 END), 0) as all_cash_out,
           COALESCE(SUM(CASE WHEN e.status = 'Approved' AND LOWER(TRIM(e.payment_mode)) != 'cash' THEN e.amount ELSE 0 END), 0) as all_bank_out
         FROM expenses e
         WHERE e.is_deleted = 0 AND ${expScope}${eExtraAll}`
      )
      .get(today, currentMonth, fromDate, toDate, ...eParamsAll) as Record<string, number>;

    const cParamsAll = [...credScopeParams];
    const cExtraAll = buildExtra('dc', cParamsAll);
    const cTotals = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND dc.credit_date = ? THEN dc.amount ELSE 0 END), 0) as today_credits,
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND substr(dc.credit_date, 1, 7) = ? THEN dc.amount ELSE 0 END), 0) as monthly_credits,
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND dc.credit_date >= ? AND dc.credit_date <= ? THEN dc.amount ELSE 0 END), 0) as period_credits,
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND dc.credit_date >= ? AND dc.credit_date <= ? AND LOWER(TRIM(dc.category)) IN ('client payment', 'ra bill payment', 'advance received') THEN dc.amount ELSE 0 END), 0) as period_client_receipts,
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND dc.credit_date >= ? AND dc.credit_date <= ? AND LOWER(TRIM(dc.category)) IN ('refund', 'transfer') THEN dc.amount ELSE 0 END), 0) as period_refunds_transfers,
           COALESCE(SUM(CASE WHEN dc.status = 'Pending' THEN 1 ELSE 0 END), 0) as pending_credit_count,
           COALESCE(SUM(CASE WHEN dc.status = 'Pending' THEN dc.amount ELSE 0 END), 0) as pending_credit_amount,
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND LOWER(TRIM(dc.payment_mode)) = 'cash' THEN dc.amount ELSE 0 END), 0) as all_cash_in,
           COALESCE(SUM(CASE WHEN dc.status = 'Approved' AND LOWER(TRIM(dc.payment_mode)) != 'cash' THEN dc.amount ELSE 0 END), 0) as all_bank_in
         FROM daily_credits dc
         WHERE dc.is_deleted = 0 AND ${credScope}${cExtraAll}`
      )
      .get(today, currentMonth, fromDate, toDate, fromDate, toDate, fromDate, toDate, ...cParamsAll) as Record<string, number>;

    // Opening balances (Admin editable)
    const openingRows = db
      .prepare(`SELECT account_name, account_type, opening_balance FROM finance_accounts_opening`)
      .all() as Array<{ account_name: string; account_type: 'Cash' | 'Bank'; opening_balance: number }>;

    const cashOpening = openingRows
      .filter((r) => r.account_type === 'Cash')
      .reduce((acc, r) => acc + Number(r.opening_balance || 0), 0);
    const bankOpening = openingRows
      .filter((r) => r.account_type === 'Bank')
      .reduce((acc, r) => acc + Number(r.opening_balance || 0), 0);

    // 2. Location-wise breakdown (period approved)
    const eLocParams = [...expScopeParams];
    const eLocExtra = buildExtra('e', eLocParams);
    const expByLoc = db
      .prepare(
        `SELECT COALESCE(e.location_id, 0) as location_id, COALESCE(l.name, 'Unassigned Site') as location_name,
                COALESCE(SUM(e.amount), 0) as total_expenses, COUNT(*) as expense_count
         FROM expenses e
         LEFT JOIN locations l ON l.id = e.location_id
         WHERE e.is_deleted = 0 AND e.status = 'Approved' AND e.expense_date >= ? AND e.expense_date <= ?
           AND ${expScope}${eLocExtra}
         GROUP BY COALESCE(e.location_id, 0)`
      )
      .all(fromDate, toDate, ...eLocParams) as Array<{
      location_id: number;
      location_name: string;
      total_expenses: number;
      expense_count: number;
    }>;

    const cLocParams = [...credScopeParams];
    const cLocExtra = buildExtra('dc', cLocParams);
    const credByLoc = db
      .prepare(
        `SELECT COALESCE(dc.location_id, 0) as location_id, COALESCE(l.name, 'Unassigned Site') as location_name,
                COALESCE(SUM(dc.amount), 0) as total_credits, COUNT(*) as credit_count
         FROM daily_credits dc
         LEFT JOIN locations l ON l.id = dc.location_id
         WHERE dc.is_deleted = 0 AND dc.status = 'Approved' AND dc.credit_date >= ? AND dc.credit_date <= ?
           AND ${credScope}${cLocExtra}
         GROUP BY COALESCE(dc.location_id, 0)`
      )
      .all(fromDate, toDate, ...cLocParams) as Array<{
      location_id: number;
      location_name: string;
      total_credits: number;
      credit_count: number;
    }>;

    const locMap = new Map<
      number,
      { location_id: number; location_name: string; total_credits: number; total_expenses: number; net_flow: number; credit_count: number; expense_count: number }
    >();
    for (const r of expByLoc) {
      locMap.set(r.location_id, {
        location_id: r.location_id,
        location_name: r.location_name,
        total_credits: 0,
        total_expenses: round2(r.total_expenses),
        net_flow: round2(-r.total_expenses),
        credit_count: 0,
        expense_count: r.expense_count,
      });
    }
    for (const r of credByLoc) {
      const existing = locMap.get(r.location_id);
      if (existing) {
        existing.total_credits = round2(r.total_credits);
        existing.credit_count = r.credit_count;
        existing.net_flow = round2(existing.total_credits - existing.total_expenses);
      } else {
        locMap.set(r.location_id, {
          location_id: r.location_id,
          location_name: r.location_name,
          total_credits: round2(r.total_credits),
          total_expenses: 0,
          net_flow: round2(r.total_credits),
          credit_count: r.credit_count,
          expense_count: 0,
        });
      }
    }

    // 3. Work-order-wise breakdown (period approved)
    const eWoParams = [...expScopeParams];
    const eWoExtra = buildExtra('e', eWoParams);
    const expByWo = db
      .prepare(
        `SELECT COALESCE(e.contract_id, 0) as contract_id,
                COALESCE(c.work_order_number, 'General / No WO') as work_order_number,
                COALESCE(c.client_name, '') as client_name,
                COALESCE(l.name, 'Unassigned') as location_name,
                COALESCE(SUM(e.amount), 0) as total_expenses, COUNT(*) as expense_count
         FROM expenses e
         LEFT JOIN contracts c ON c.id = e.contract_id
         LEFT JOIN locations l ON l.id = e.location_id
         WHERE e.is_deleted = 0 AND e.status = 'Approved' AND e.expense_date >= ? AND e.expense_date <= ?
           AND ${expScope}${eWoExtra}
         GROUP BY COALESCE(e.contract_id, 0)`
      )
      .all(fromDate, toDate, ...eWoParams) as Array<{
      contract_id: number;
      work_order_number: string;
      client_name: string;
      location_name: string;
      total_expenses: number;
      expense_count: number;
    }>;

    const cWoParams = [...credScopeParams];
    const cWoExtra = buildExtra('dc', cWoParams);
    const credByWo = db
      .prepare(
        `SELECT COALESCE(dc.contract_id, 0) as contract_id,
                COALESCE(c.work_order_number, 'General / No WO') as work_order_number,
                COALESCE(c.client_name, '') as client_name,
                COALESCE(l.name, 'Unassigned') as location_name,
                COALESCE(SUM(dc.amount), 0) as total_credits, COUNT(*) as credit_count
         FROM daily_credits dc
         LEFT JOIN contracts c ON c.id = dc.contract_id
         LEFT JOIN locations l ON l.id = dc.location_id
         WHERE dc.is_deleted = 0 AND dc.status = 'Approved' AND dc.credit_date >= ? AND dc.credit_date <= ?
           AND ${credScope}${cWoExtra}
         GROUP BY COALESCE(dc.contract_id, 0)`
      )
      .all(fromDate, toDate, ...cWoParams) as Array<{
      contract_id: number;
      work_order_number: string;
      client_name: string;
      location_name: string;
      total_credits: number;
      credit_count: number;
    }>;

    const woMap = new Map<
      number,
      {
        contract_id: number;
        work_order_number: string;
        client_name: string;
        location_name: string;
        total_credits: number;
        total_expenses: number;
        net_flow: number;
        credit_count: number;
        expense_count: number;
      }
    >();
    for (const r of expByWo) {
      woMap.set(r.contract_id, {
        contract_id: r.contract_id,
        work_order_number: r.work_order_number,
        client_name: r.client_name,
        location_name: r.location_name,
        total_credits: 0,
        total_expenses: round2(r.total_expenses),
        net_flow: round2(-r.total_expenses),
        credit_count: 0,
        expense_count: r.expense_count,
      });
    }
    for (const r of credByWo) {
      const existing = woMap.get(r.contract_id);
      if (existing) {
        existing.total_credits = round2(r.total_credits);
        existing.credit_count = r.credit_count;
        existing.net_flow = round2(existing.total_credits - existing.total_expenses);
      } else {
        woMap.set(r.contract_id, {
          contract_id: r.contract_id,
          work_order_number: r.work_order_number,
          client_name: r.client_name,
          location_name: r.location_name,
          total_credits: round2(r.total_credits),
          total_expenses: 0,
          net_flow: round2(r.total_credits),
          credit_count: r.credit_count,
          expense_count: 0,
        });
      }
    }

    const todayExpenses = round2(eTotals?.today_expenses || 0);
    const todayCredits = round2(cTotals?.today_credits || 0);
    const monthlyExpenses = round2(eTotals?.monthly_expenses || 0);
    const monthlyCredits = round2(cTotals?.monthly_credits || 0);
    const periodExpenses = round2(eTotals?.period_expenses || 0);
    const periodCredits = round2(cTotals?.period_credits || 0);

    res.json({
      period: { from_date: fromDate, to_date: toDate, mode: period },
      kpis: {
        today_expenses: todayExpenses,
        today_credits: todayCredits,
        net_daily_cash_flow: round2(todayCredits - todayExpenses),
        monthly_expenses: monthlyExpenses,
        monthly_credits: monthlyCredits,
        monthly_net_cash_flow: round2(monthlyCredits - monthlyExpenses),
        period_expenses: periodExpenses,
        period_credits: periodCredits,
        period_net_cash_flow: round2(periodCredits - periodExpenses),
        period_client_receipts: round2(cTotals?.period_client_receipts || 0),
        period_refunds_transfers: round2(cTotals?.period_refunds_transfers || 0),
        pending_expense_count: Number(eTotals?.pending_expense_count || 0),
        pending_expense_amount: round2(eTotals?.pending_expense_amount || 0),
        pending_credit_count: Number(cTotals?.pending_credit_count || 0),
        pending_credit_amount: round2(cTotals?.pending_credit_amount || 0),
        pending_total_count: Number(eTotals?.pending_expense_count || 0) + Number(cTotals?.pending_credit_count || 0),
        cash_opening: round2(cashOpening),
        bank_opening: round2(bankOpening),
        cash_balance: round2(cashOpening + Number(cTotals?.all_cash_in || 0) - Number(eTotals?.all_cash_out || 0)),
        bank_balance: round2(bankOpening + Number(cTotals?.all_bank_in || 0) - Number(eTotals?.all_bank_out || 0)),
      },
      location_totals: Array.from(locMap.values()).sort((a, b) => a.location_name.localeCompare(b.location_name)),
      work_order_totals: Array.from(woMap.values()).sort((a, b) => a.work_order_number.localeCompare(b.work_order_number)),
      accounting_note:
        'Summary includes Approved entries only to prevent double-counting. Money Received (Client/RA Payments, Advances) is tracked separately from Refunds/Transfers and Expenses, and does not represent net profit until payroll, statutory dues, and payables are settled.',
    });
  }
);

dailyFinanceRouter.put('/daily-finance/opening-balances', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const cashOpening = Math.round(Number(req.body?.cash_opening ?? 0) * 100) / 100;
  const bankOpening = Math.round(Number(req.body?.bank_opening ?? 0) * 100) / 100;
  if (!Number.isFinite(cashOpening) || !Number.isFinite(bankOpening)) {
    res.status(400).json({ error: 'Valid numeric opening balances are required' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `INSERT INTO finance_accounts_opening (account_name, account_type, opening_balance, updated_by, updated_at)
       VALUES ('Cash in Hand', 'Cash', ?, ?, datetime('now'))
       ON CONFLICT(account_name) DO UPDATE SET
         opening_balance = excluded.opening_balance,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(cashOpening, req.user!.id);

    db.prepare(
      `INSERT INTO finance_accounts_opening (account_name, account_type, opening_balance, updated_by, updated_at)
       VALUES ('Main Bank Account', 'Bank', ?, ?, datetime('now'))
       ON CONFLICT(account_name) DO UPDATE SET
         opening_balance = excluded.opening_balance,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(bankOpening, req.user!.id);
  })();

  logActivity(
    req.user,
    'OPENING_BALANCES_UPDATED',
    'Daily Finance',
    'opening',
    `Updated opening balances: Cash = INR ${cashOpening}, Bank = INR ${bankOpening}`
  );
  res.json({ ok: true, cash_opening: cashOpening, bank_opening: bankOpening });
});
