import crypto from 'crypto';
import { Router } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessContract,
  canAccessWorkerRow,
  canViewFullBankDetails,
  logActivity,
  requireAuth,
  requireRole,
  resolveContractLocationId,
  type AuthedRequest,
} from '../auth.ts';
import { decryptBankSecret, maskAccountNumber } from '../bankCrypto.ts';
import { memoryUpload, savePrivateFile } from '../fileStorage.ts';
import { mergeBoolInt, mergeNumber, mergeText, parseClearFields } from '../safeUpdate.ts';

export const payrollIoclRouter = Router();

interface StatutoryConfigRow {
  id: number;
  location_id: number | null;
  pf_enabled: number;
  pf_employee_rate: number;
  pf_employer_rate: number;
  pf_wage_ceiling: number;
  esi_enabled: number;
  esi_employee_rate: number;
  esi_employer_rate: number;
  esi_wage_ceiling: number;
  overtime_multiplier: number;
  company_name: string;
  company_address: string;
  contractor_pf_code: string;
  contractor_esic_code: string;
  labour_license_no: string;
  iocl_vendor_code: string;
  updated_at: string;
}

function workOrderScopeSql(req: AuthedRequest, contractCol: string): { clause: string; params: unknown[] } {
  const params: unknown[] = [];
  const clause = buildWorkOrderScopeSql(req.user!, contractCol, params);
  return { clause, params };
}

function getEffectiveStatutoryConfig(locationId: number | null): StatutoryConfigRow {
  if (locationId) {
    const siteCfg = db
      .prepare(`SELECT * FROM statutory_configs WHERE location_id = ?`)
      .get(locationId) as StatutoryConfigRow | undefined;
    if (siteCfg) {
      return {
        ...siteCfg,
        company_name: (siteCfg.company_name || '').trim() || 'M/s Gulshan Kumar',
        overtime_multiplier: Number(siteCfg.overtime_multiplier) || 2.0,
      };
    }
  }
  const globalCfg = db
    .prepare(`SELECT * FROM statutory_configs WHERE location_id IS NULL LIMIT 1`)
    .get() as StatutoryConfigRow | undefined;
  return (
    (globalCfg
      ? {
          ...globalCfg,
          company_name: (globalCfg.company_name || '').trim() || 'M/s Gulshan Kumar',
          overtime_multiplier: Number(globalCfg.overtime_multiplier) || 2.0,
        }
      : null) || {
      id: 0,
      location_id: null,
      pf_enabled: 1,
      pf_employee_rate: 12.0,
      pf_employer_rate: 12.0,
      pf_wage_ceiling: 15000,
      esi_enabled: 1,
      esi_employee_rate: 0.75,
      esi_employer_rate: 3.25,
      esi_wage_ceiling: 21000,
      overtime_multiplier: 2.0,
      company_name: 'M/s Gulshan Kumar',
      company_address: '',
      contractor_pf_code: '',
      contractor_esic_code: '',
      labour_license_no: '',
      iocl_vendor_code: '',
      updated_at: new Date().toISOString(),
    }
  );
}

// ================= STATUTORY & IOCL CONFIGURATION =================

payrollIoclRouter.get('/statutory-config', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  if (req.user!.role !== 'admin' && contractId && !canAccessContract(req.user!, contractId)) {
    res.status(403).json({ error: 'Access denied for this work order' });
    return;
  }
  const locationId = (contractId ? resolveContractLocationId(contractId) : null) ?? (req.query.location_id ? Number(req.query.location_id) : null);

  const effective = getEffectiveStatutoryConfig(locationId);
  const configs =
    req.user!.role === 'admin'
      ? db
          .prepare(
            `SELECT sc.*, l.name as location_name
             FROM statutory_configs sc
             LEFT JOIN locations l ON l.id = sc.location_id
             ORDER BY sc.location_id IS NOT NULL, l.name ASC`
          )
          .all()
      : [effective];

  res.json({ effective, configs });
});

payrollIoclRouter.put('/statutory-config', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const locId = body.location_id ? Number(body.location_id) : null;

  const existing = (
    locId
      ? db.prepare(`SELECT * FROM statutory_configs WHERE location_id = ?`).get(locId)
      : db.prepare(`SELECT * FROM statutory_configs WHERE location_id IS NULL`).get()
  ) as
    | {
        id: number;
        pf_enabled: number;
        pf_employee_rate: number;
        pf_employer_rate: number;
        pf_wage_ceiling: number;
        esi_enabled: number;
        esi_employee_rate: number;
        esi_employer_rate: number;
        esi_wage_ceiling: number;
        overtime_multiplier: number;
        company_name: string;
        company_address: string;
        contractor_pf_code: string;
        contractor_esic_code: string;
        labour_license_no: string;
        iocl_vendor_code: string;
      }
    | undefined;

  const pfEnabled = mergeBoolInt(body.pf_enabled, existing ? existing.pf_enabled : 1);
  const pfEmp = mergeNumber(body.pf_employee_rate, existing ? existing.pf_employee_rate : 12, 'pf_employee_rate', clearFields, { min: 0, max: 25 });
  const pfEmpr = mergeNumber(body.pf_employer_rate, existing ? existing.pf_employer_rate : 12, 'pf_employer_rate', clearFields, { min: 0, max: 25 });
  const pfCap = mergeNumber(body.pf_wage_ceiling, existing ? existing.pf_wage_ceiling : 15000, 'pf_wage_ceiling', clearFields, { min: 0 });
  const esiEnabled = mergeBoolInt(body.esi_enabled, existing ? existing.esi_enabled : 1);
  const esiEmp = mergeNumber(body.esi_employee_rate, existing ? existing.esi_employee_rate : 0.75, 'esi_employee_rate', clearFields, { min: 0, max: 15 });
  const esiEmpr = mergeNumber(body.esi_employer_rate, existing ? existing.esi_employer_rate : 3.25, 'esi_employer_rate', clearFields, { min: 0, max: 15 });
  const esiCap = mergeNumber(body.esi_wage_ceiling, existing ? existing.esi_wage_ceiling : 21000, 'esi_wage_ceiling', clearFields, { min: 0 });
  const otMult = mergeNumber(body.overtime_multiplier, existing ? existing.overtime_multiplier : 2.0, 'overtime_multiplier', clearFields, { min: 1, max: 4 });
  const companyName = mergeText(body.company_name, existing?.company_name, 'company_name', clearFields);
  const companyAddress = mergeText(body.company_address, existing?.company_address, 'company_address', clearFields);
  const pfCode = mergeText(body.contractor_pf_code, existing?.contractor_pf_code, 'contractor_pf_code', clearFields);
  const esicCode = mergeText(body.contractor_esic_code, existing?.contractor_esic_code, 'contractor_esic_code', clearFields);
  const licenseNo = mergeText(body.labour_license_no, existing?.labour_license_no, 'labour_license_no', clearFields);
  const vendorCode = mergeText(body.iocl_vendor_code, existing?.iocl_vendor_code, 'iocl_vendor_code', clearFields);

  if (existing) {
    db.transaction(() => {
      db.prepare(
        `UPDATE statutory_configs
         SET pf_enabled = ?, pf_employee_rate = ?, pf_employer_rate = ?, pf_wage_ceiling = ?,
             esi_enabled = ?, esi_employee_rate = ?, esi_employer_rate = ?, esi_wage_ceiling = ?,
             overtime_multiplier = ?, company_name = ?, company_address = ?, contractor_pf_code = ?, contractor_esic_code = ?,
             labour_license_no = ?, iocl_vendor_code = ?, updated_by = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        pfEnabled,
        pfEmp,
        pfEmpr,
        pfCap,
        esiEnabled,
        esiEmp,
        esiEmpr,
        esiCap,
        otMult,
        companyName,
        companyAddress,
        pfCode,
        esicCode,
        licenseNo,
        vendorCode,
        req.user!.id,
        existing.id
      );
    })();
  } else {
    db.prepare(
      `INSERT INTO statutory_configs (
        location_id, pf_enabled, pf_employee_rate, pf_employer_rate, pf_wage_ceiling,
        esi_enabled, esi_employee_rate, esi_employer_rate, esi_wage_ceiling, overtime_multiplier,
        company_name, company_address, contractor_pf_code, contractor_esic_code,
        labour_license_no, iocl_vendor_code, updated_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      locId,
      pfEnabled,
      pfEmp,
      pfEmpr,
      pfCap,
      esiEnabled,
      esiEmp,
      esiEmpr,
      esiCap,
      otMult,
      companyName,
      companyAddress,
      pfCode,
      esicCode,
      licenseNo,
      vendorCode,
      req.user!.id
    );
  }

  logActivity(
    req.user,
    'STATUTORY_CONFIG_UPDATED',
    'Payroll & Statutory',
    locId || 'company-default',
    `Updated PF (${pfEmp}%/${pfEmpr}% cap INR ${pfCap}), ESI (${esiEmp}%/${esiEmpr}% cap INR ${esiCap}), OT ${otMult}x`
  );
  res.json({ ok: true, effective: getEffectiveStatutoryConfig(locId) });
});

// ================= MONTHLY RATION DEDUCTIONS & ADVANCE RECOVERY =================

payrollIoclRouter.get('/deductions', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = workOrderScopeSql(req, 'COALESCE(wd.contract_id, w.contract_id)');
  const params: unknown[] = [...scope.params];
  let where = scope.clause;

  if (req.query.location_id) {
    where += ' AND wd.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    where += ' AND COALESCE(wd.contract_id, w.contract_id) = ?';
    params.push(Number(req.query.contract_id));
  }
  if (req.query.month) {
    where += ' AND wd.deduction_month = ?';
    params.push(String(req.query.month));
  }
  if (req.query.worker_id) {
    where += ' AND wd.worker_id = ?';
    params.push(Number(req.query.worker_id));
  }

  const deductions = db
    .prepare(
      `SELECT wd.*, w.name as worker_name, w.staff_code, w.mobile, l.name as location_name,
              c.work_order_number, cu.full_name as created_by_name, au.full_name as approved_by_name,
              ru.full_name as reversed_by_name
       FROM worker_deductions wd
       JOIN workers w ON w.id = wd.worker_id
       JOIN locations l ON l.id = wd.location_id
       LEFT JOIN contracts c ON c.id = wd.contract_id
       LEFT JOIN users cu ON cu.id = wd.created_by
       LEFT JOIN users au ON au.id = wd.approved_by
       LEFT JOIN users ru ON ru.id = wd.reversed_by
       WHERE ${where}
       ORDER BY wd.deduction_month DESC, wd.id DESC`
    )
    .all(...params);

  // Worker advance & deduction outstanding summary
  const wScope = workOrderScopeSql(req, 'w.contract_id');
  const wParams: unknown[] = [...wScope.params];
  let wExtra = '';
  if (req.query.location_id) {
    wExtra = ' AND w.location_id = ?';
    wParams.push(Number(req.query.location_id));
  }

  const balances = db
    .prepare(
      `SELECT w.id as worker_id, w.staff_code, w.name as worker_name, l.name as location_name,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Advance'), 0) as total_advance_given,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Recovery'), 0) as manual_recovery,
              COALESCE((SELECT SUM(d.amount) FROM worker_deductions d WHERE d.worker_id = w.id AND d.deduction_type = 'Advance Recovery' AND d.status = 'Approved'), 0) as payroll_advance_recovered,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Loan'), 0) as total_loan_given,
              COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp WHERE lp.worker_id = w.id AND lp.payment_type = 'Loan Recovery'), 0) as manual_loan_recovery,
              COALESCE((SELECT SUM(d.amount) FROM worker_deductions d WHERE d.worker_id = w.id AND d.deduction_type = 'Loan Recovery' AND d.status = 'Approved'), 0) as payroll_loan_recovered,
              COALESCE((SELECT SUM(d.amount) FROM worker_deductions d WHERE d.worker_id = w.id AND d.deduction_type = 'Ration' AND d.status = 'Approved'), 0) as total_ration_deducted
       FROM workers w
       JOIN locations l ON l.id = w.location_id
       WHERE ${wScope.clause}${wExtra} AND w.is_active = 1
       ORDER BY w.name ASC`
    )
    .all(...wParams) as Array<{
    worker_id: number;
    staff_code: string;
    worker_name: string;
    location_name: string;
    total_advance_given: number;
    manual_recovery: number;
    payroll_advance_recovered: number;
    total_loan_given: number;
    manual_loan_recovery: number;
    payroll_loan_recovered: number;
    total_ration_deducted: number;
  }>;

  const advanceBalances = balances.map((b) => ({
    ...b,
    outstanding_advance: Math.max(
      0,
      Math.round((b.total_advance_given - b.manual_recovery - b.payroll_advance_recovered) * 100) / 100
    ),
    outstanding_loan: Math.max(
      0,
      Math.round((b.total_loan_given - b.manual_loan_recovery - b.payroll_loan_recovered) * 100) / 100
    ),
  }));

  res.json({ deductions, advanceBalances });
});

payrollIoclRouter.post('/deductions', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const {
    worker_id,
    deduction_month,
    deduction_type,
    amount,
    source_reference = '',
    remarks = '',
  } = req.body ?? {};

  if (
    !worker_id ||
    !deduction_month ||
    !/^\d{4}-\d{2}$/.test(String(deduction_month)) ||
    !['Ration', 'Advance Recovery', 'Loan Recovery', 'Other'].includes(String(deduction_type)) ||
    !amount ||
    Number(amount) <= 0
  ) {
    res.status(400).json({ error: 'Worker, valid YYYY-MM month, deduction type (Ration, Advance Recovery, Loan Recovery, Other), and positive INR amount are required' });
    return;
  }

  const worker = db
    .prepare(`SELECT id, name, location_id, contract_id FROM workers WHERE id = ?`)
    .get(Number(worker_id)) as
    | { id: number; name: string; location_id: number; contract_id: number | null }
    | undefined;

  if (!worker) {
    res.status(404).json({ error: 'Worker not found' });
    return;
  }
  if (!canAccessWorkerRow(req.user!, worker)) {
    res.status(403).json({ error: 'Not authorized: worker is outside your assigned work orders' });
    return;
  }

  const numAmount = Math.round(Number(amount) * 100) / 100;

  // For Advance Recovery, verify worker has sufficient outstanding advance balance
  if (deduction_type === 'Advance Recovery') {
    const adv = db
      .prepare(
        `SELECT
          COALESCE((SELECT SUM(amount) FROM labour_payments WHERE worker_id = ? AND payment_type = 'Advance'), 0) as given,
          COALESCE((SELECT SUM(amount) FROM labour_payments WHERE worker_id = ? AND payment_type = 'Recovery'), 0) as manual_rec,
          COALESCE((SELECT SUM(amount) FROM worker_deductions WHERE worker_id = ? AND deduction_type = 'Advance Recovery' AND status IN ('Pending', 'Approved')), 0) as ded_rec`
      )
      .get(worker.id, worker.id, worker.id) as { given: number; manual_rec: number; ded_rec: number };
    const outstanding = Math.max(0, Math.round((adv.given - adv.manual_rec - adv.ded_rec) * 100) / 100);
    if (numAmount > outstanding + 0.01) {
      res.status(400).json({
        error: `Recovery amount (INR ${numAmount}) exceeds ${worker.name}'s outstanding advance balance (INR ${outstanding}).`,
      });
      return;
    }
  }

  // For Loan Recovery, verify worker has sufficient outstanding loan balance
  if (deduction_type === 'Loan Recovery') {
    const ln = db
      .prepare(
        `SELECT
          COALESCE((SELECT SUM(amount) FROM labour_payments WHERE worker_id = ? AND payment_type = 'Loan'), 0) as given,
          COALESCE((SELECT SUM(amount) FROM labour_payments WHERE worker_id = ? AND payment_type = 'Loan Recovery'), 0) as manual_rec,
          COALESCE((SELECT SUM(amount) FROM worker_deductions WHERE worker_id = ? AND deduction_type = 'Loan Recovery' AND status IN ('Pending', 'Approved')), 0) as ded_rec`
      )
      .get(worker.id, worker.id, worker.id) as { given: number; manual_rec: number; ded_rec: number };
    const outstanding = Math.max(0, Math.round((ln.given - ln.manual_rec - ln.ded_rec) * 100) / 100);
    if (numAmount > outstanding + 0.01) {
      res.status(400).json({
        error: `Loan recovery (INR ${numAmount}) exceeds ${worker.name}'s outstanding loan balance (INR ${outstanding}).`,
      });
      return;
    }
  }

  const cleanRef = String(source_reference).trim();
  const fingerprint = crypto
    .createHash('sha256')
    .update(`${worker.id}|${deduction_month}|${deduction_type}|${numAmount.toFixed(2)}|${cleanRef.toLowerCase()}`)
    .digest('hex');

  const dup = db
    .prepare(`SELECT id, status FROM worker_deductions WHERE fingerprint = ? AND status != 'Reversed'`)
    .get(fingerprint) as { id: number; status: string } | undefined;
  if (dup) {
    res.status(409).json({
      error: `Duplicate deduction prevented: matching ${deduction_type} record #${dup.id} (${dup.status}) already exists for ${worker.name} in ${deduction_month}.`,
    });
    return;
  }

  // If a previously reversed record had the same fingerprint, suffix with timestamp so a valid re-entry is allowed
  const anyPrev = db.prepare(`SELECT id FROM worker_deductions WHERE fingerprint = ?`).get(fingerprint);
  const finalFingerprint = anyPrev ? `${fingerprint}:re:${Date.now()}` : fingerprint;

  const initialStatus = req.user!.role === 'admin' ? 'Approved' : 'Pending';

  const info = db
    .prepare(
      `INSERT INTO worker_deductions (
        worker_id, location_id, contract_id, deduction_month, deduction_type, amount, status,
        source_reference, remarks, fingerprint, approved_by, approved_at, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      worker.id,
      worker.location_id,
      worker.contract_id,
      String(deduction_month),
      String(deduction_type),
      numAmount,
      initialStatus,
      cleanRef,
      String(remarks).trim(),
      finalFingerprint,
      initialStatus === 'Approved' ? req.user!.id : null,
      initialStatus === 'Approved' ? new Date().toISOString() : null,
      req.user!.id
    );

  logActivity(
    req.user,
    'DEDUCTION_RECORDED',
    'Deductions',
    info.lastInsertRowid,
    `${deduction_type} INR ${numAmount} for ${worker.name} (${deduction_month}) — ${initialStatus}`
  );
  res.status(201).json({ id: info.lastInsertRowid, status: initialStatus });
});

payrollIoclRouter.patch('/deductions/:id/approve', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT * FROM worker_deductions WHERE id = ?`).get(id) as
    | { id: number; status: string; amount: number; deduction_type: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Deduction record not found' });
    return;
  }
  if (row.status !== 'Pending') {
    res.status(409).json({ error: `Only Pending deductions can be approved (current: ${row.status})` });
    return;
  }

  db.prepare(
    `UPDATE worker_deductions SET status = 'Approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?`
  ).run(req.user!.id, id);

  logActivity(req.user, 'DEDUCTION_APPROVED', 'Deductions', id, `Approved ${row.deduction_type} deduction #${id} (INR ${row.amount})`);
  res.json({ ok: true });
});

payrollIoclRouter.post('/deductions/:id/reverse', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    res.status(400).json({ error: 'A reversal reason (minimum 5 characters) is mandatory for audit compliance' });
    return;
  }
  const row = db.prepare(`SELECT * FROM worker_deductions WHERE id = ?`).get(id) as
    | { id: number; status: string; payroll_item_id: number | null; amount: number; deduction_type: string }
    | undefined;
  if (!row) {
    res.status(404).json({ error: 'Deduction record not found' });
    return;
  }
  if (row.status === 'Reversed') {
    res.status(409).json({ error: 'Deduction is already reversed' });
    return;
  }
  if (row.payroll_item_id) {
    const item = db
      .prepare(`SELECT status FROM payroll_items WHERE id = ?`)
      .get(row.payroll_item_id) as { status: string } | undefined;
    if (item && item.status !== 'Reversed' && item.status !== 'Draft') {
      res.status(409).json({ error: 'This deduction is locked inside an Approved/Paid payroll run. Reverse the payroll run first.' });
      return;
    }
  }

  db.prepare(
    `UPDATE worker_deductions
     SET status = 'Reversed', reversed_by = ?, reversed_at = datetime('now'), reversal_reason = ?
     WHERE id = ?`
  ).run(req.user!.id, reason, id);

  logActivity(req.user, 'DEDUCTION_REVERSED', 'Deductions', id, `Reversed ${row.deduction_type} INR ${row.amount}: ${reason}`);
  res.json({ ok: true });
});

// ================= AUTOMATIC MONTHLY PAYROLL & WAGE REGISTER =================

payrollIoclRouter.get('/payroll', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = workOrderScopeSql(req, 'pr.contract_id');
  const params: unknown[] = [...scope.params];
  let where = scope.clause;

  if (req.query.location_id) {
    where += ' AND pr.location_id = ?';
    params.push(Number(req.query.location_id));
  }
  if (req.query.contract_id) {
    where += ' AND pr.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }
  if (req.query.month) {
    where += ' AND pr.payroll_month = ?';
    params.push(String(req.query.month));
  }

  const runs = db
    .prepare(
      `SELECT pr.*, l.name as location_name, c.work_order_number,
              cu.full_name as created_by_name, au.full_name as approved_by_name, ru.full_name as reversed_by_name
       FROM payroll_runs pr
       JOIN locations l ON l.id = pr.location_id
       LEFT JOIN contracts c ON c.id = pr.contract_id
       LEFT JOIN users cu ON cu.id = pr.created_by
       LEFT JOIN users au ON au.id = pr.approved_by
       LEFT JOIN users ru ON ru.id = pr.reversed_by
       WHERE COALESCE(pr.is_deleted, 0) = 0 AND ${where}
       ORDER BY pr.payroll_month DESC, pr.id DESC`
    )
    .all(...params);

  const allowFullBank = canViewFullBankDetails(req.user!);
  let items: unknown[] = [];
  let adjustments: unknown[] = [];
  const runId = req.query.run_id ? Number(req.query.run_id) : null;
  if (runId) {
    const targetRun = db.prepare(`SELECT location_id, contract_id FROM payroll_runs WHERE id = ?`).get(runId) as
      | { location_id: number; contract_id: number | null }
      | undefined;
    if (targetRun && canAccessContract(req.user!, targetRun.contract_id)) {
      const rawItems = db
        .prepare(
          `SELECT pi.*, w.name as worker_name, w.staff_code, w.mobile, w.work_type,
                  w.uan_number, w.esic_ip_number, w.pan_number,
                  COALESCE(pi.bank_account_id, wba.id) as resolved_bank_account_id,
                  wba.account_holder_name as bank_account_holder_name,
                  COALESCE(NULLIF(wba.bank_name, ''), NULLIF(pi.bank_name_snapshot, ''), w.bank_name) as bank_name,
                  wba.branch_name as bank_branch_name,
                  COALESCE(NULLIF(wba.ifsc_code, ''), NULLIF(pi.ifsc_snapshot, ''), w.bank_ifsc) as bank_ifsc,
                  wba.account_number_enc as bank_account_number_enc,
                  COALESCE(NULLIF(wba.account_number_masked, ''), CASE WHEN NULLIF(pi.account_last4_snapshot, '') IS NOT NULL THEN 'XXXX' || pi.account_last4_snapshot ELSE '' END) as account_number_masked,
                  COALESCE(NULLIF(wba.account_last4, ''), NULLIF(pi.account_last4_snapshot, '')) as account_last4,
                  wba.verification_status as bank_verification_status,
                  w.bank_account_number as legacy_bank_account_number,
                  l.name as location_name, c.work_order_number
           FROM payroll_items pi
           JOIN workers w ON w.id = pi.worker_id
           JOIN locations l ON l.id = pi.location_id
           LEFT JOIN contracts c ON c.id = pi.contract_id
           LEFT JOIN worker_bank_accounts wba ON wba.id = COALESCE(
             pi.bank_account_id,
             (SELECT id FROM worker_bank_accounts WHERE worker_id = pi.worker_id AND COALESCE(is_deleted, 0) = 0 LIMIT 1)
           )
           WHERE pi.payroll_run_id = ?
           ORDER BY w.name ASC`
        )
        .all(runId) as Array<Record<string, unknown>>;

      items = rawItems.map((it) => {
        const { bank_account_number_enc, legacy_bank_account_number, ...safe } = it;
        const decryptedFull =
          allowFullBank && typeof bank_account_number_enc === 'string' && bank_account_number_enc.trim()
            ? decryptBankSecret(bank_account_number_enc)
            : allowFullBank && typeof legacy_bank_account_number === 'string' && legacy_bank_account_number.trim() && !legacy_bank_account_number.startsWith('XXXX')
            ? legacy_bank_account_number.trim()
            : '';
        const maskedFallback =
          String(safe.account_number_masked || '').trim() ||
          (typeof legacy_bank_account_number === 'string' && legacy_bank_account_number.trim()
            ? maskAccountNumber(legacy_bank_account_number)
            : '');
        return {
          ...safe,
          account_number_masked: maskedFallback,
          bank_account_number: allowFullBank ? decryptedFull || maskedFallback : maskedFallback,
          ...(allowFullBank && decryptedFull ? { account_number_full: decryptedFull } : {}),
        };
      });

      adjustments = db
        .prepare(
          `SELECT pa.*, u.full_name as created_by_name
           FROM payroll_adjustments pa
           LEFT JOIN users u ON u.id = pa.created_by
           WHERE pa.payroll_run_id = ?
           ORDER BY pa.id DESC`
        )
        .all(runId);
    }
  }

  res.json({
    runs,
    items,
    adjustments,
    permissions: {
      can_view_full_bank_details: allowFullBank,
    },
  });
});

payrollIoclRouter.get('/payroll/attendance-readiness', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const conId = req.query.contract_id ? Number(req.query.contract_id) : null;
  let locId = req.query.location_id ? Number(req.query.location_id) : 0;
  const month = typeof req.query.month === 'string' ? req.query.month.trim() : '';

  if (req.user!.role !== 'admin') {
    if (!conId || !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Select one of your assigned Work Orders to check attendance readiness.' });
      return;
    }
    locId = resolveContractLocationId(conId) ?? locId;
  } else if (conId && !locId) {
    locId = resolveContractLocationId(conId) ?? locId;
  }

  if (!locId || !/^\d{4}-\d{2}$/.test(month)) {
    res.status(400).json({ error: 'Valid location/work order and month (YYYY-MM) are required.' });
    return;
  }

  const params: unknown[] = [locId, month];
  let conFilter = '';
  if (conId) {
    conFilter = ' AND COALESCE(a.contract_id, w.contract_id) = ?';
    params.push(conId);
  }

  const agg = db
    .prepare(
      `SELECT COUNT(a.id) as total_entries,
              SUM(CASE WHEN a.approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
              SUM(CASE WHEN a.approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
              SUM(CASE WHEN a.approval_status = 'Approved' AND a.is_approved = 1 THEN 1 ELSE 0 END) as approved_count,
              SUM(CASE WHEN a.approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
              COUNT(DISTINCT CASE WHEN a.approval_status = 'Approved' AND a.is_approved = 1 AND (a.status IN ('Present', 'Half-Day') OR COALESCE(a.overtime_hours, 0) > 0) THEN a.worker_id END) as approved_workers,
              SUM(CASE WHEN a.approval_status = 'Approved' AND a.is_approved = 1 THEN (CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) ELSE 0 END) as approved_worked_days,
              SUM(CASE WHEN a.approval_status = 'Approved' AND a.is_approved = 1 THEN COALESCE(a.overtime_hours, 0) ELSE 0 END) as approved_overtime_hours,
              SUM(CASE WHEN a.approval_status != 'Approved' OR a.is_approved != 1 THEN (CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) ELSE 0 END) as unapproved_worked_days,
              MAX(a.submitted_at) as submitted_at,
              MAX(a.approved_at) as approved_at,
              MAX(CASE WHEN a.rejection_reason != '' THEN a.rejection_reason ELSE '' END) as rejection_reason,
              MAX(us.full_name) as submitted_by_name,
              MAX(ua.full_name) as approved_by_name
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       LEFT JOIN users us ON us.id = a.submitted_by
       LEFT JOIN users ua ON ua.id = a.approved_by
       WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conFilter}`
    )
    .get(...params) as {
    total_entries: number;
    draft_count: number;
    submitted_count: number;
    approved_count: number;
    rejected_count: number;
    approved_workers: number;
    approved_worked_days: number | null;
    approved_overtime_hours: number | null;
    unapproved_worked_days: number | null;
    submitted_at: string | null;
    approved_at: string | null;
    rejection_reason: string | null;
    submitted_by_name: string | null;
    approved_by_name: string | null;
  };

  const existingDraft = db
    .prepare(
      `SELECT id FROM payroll_runs
       WHERE location_id = ? AND payroll_month = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
         AND COALESCE(is_deleted, 0) = 0 AND status = 'Draft'
       LIMIT 1`
    )
    .get(locId, month, conId) as { id: number } | undefined;

  const lockedRun = db
    .prepare(
      `SELECT id, status FROM payroll_runs
       WHERE location_id = ? AND payroll_month = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
         AND COALESCE(is_deleted, 0) = 0 AND status IN ('Approved', 'Paid')
       LIMIT 1`
    )
    .get(locId, month, conId) as { id: number; status: string } | undefined;

  const totalEntries = Number(agg?.total_entries || 0);
  const draftCount = Number(agg?.draft_count || 0);
  const submittedCount = Number(agg?.submitted_count || 0);
  const approvedCount = Number(agg?.approved_count || 0);
  const rejectedCount = Number(agg?.rejected_count || 0);
  const approvedWorkedDays = Math.round(Number(agg?.approved_worked_days || 0) * 100) / 100;
  const approvedOtHours = Math.round(Number(agg?.approved_overtime_hours || 0) * 100) / 100;
  const approvedWorkers = Number(agg?.approved_workers || 0);

  let status: 'missing' | 'draft' | 'awaiting_approval' | 'rejected' | 'approved' | 'partial_approved' | 'no_worked_days' = 'missing';
  if (totalEntries === 0) {
    status = 'missing';
  } else if (approvedWorkers > 0 && (approvedWorkedDays > 0 || approvedOtHours > 0)) {
    status = submittedCount > 0 || draftCount > 0 || rejectedCount > 0 ? 'partial_approved' : 'approved';
  } else if (submittedCount > 0) {
    status = 'awaiting_approval';
  } else if (rejectedCount > 0) {
    status = 'rejected';
  } else if (draftCount > 0) {
    status = 'draft';
  } else {
    status = 'no_worked_days';
  }

  res.json({
    location_id: locId,
    contract_id: conId,
    month,
    status,
    can_generate: (status === 'approved' || status === 'partial_approved') && !lockedRun,
    total_entries: totalEntries,
    draft_count: draftCount,
    submitted_count: submittedCount,
    approved_count: approvedCount,
    rejected_count: rejectedCount,
    approved_workers: approvedWorkers,
    approved_worked_days: approvedWorkedDays,
    approved_overtime_hours: approvedOtHours,
    unapproved_worked_days: Math.round(Number(agg?.unapproved_worked_days || 0) * 100) / 100,
    submitted_by_name: agg?.submitted_by_name || null,
    submitted_at: agg?.submitted_at || null,
    approved_by_name: agg?.approved_by_name || null,
    approved_at: agg?.approved_at || null,
    rejection_reason: agg?.rejection_reason || '',
    existing_draft_run_id: existingDraft?.id || null,
    locked_run_id: lockedRun?.id || null,
    locked_run_status: lockedRun?.status || null,
  });
});

payrollIoclRouter.post('/payroll/generate', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const { location_id, contract_id = null, payroll_month, worker_allowances = {} } = req.body ?? {};
  const conId = contract_id ? Number(contract_id) : null;
  let locId = location_id ? Number(location_id) : 0;

  if (req.user!.role !== 'admin') {
    if (!conId || !canAccessContract(req.user!, conId)) {
      res.status(403).json({ error: 'Not authorized: select one of your assigned Work Orders to generate payroll' });
      return;
    }
    locId = resolveContractLocationId(conId) ?? locId;
  } else if (conId && !locId) {
    locId = resolveContractLocationId(conId) ?? locId;
  }

  if (!locId || !payroll_month || !/^\d{4}-\d{2}$/.test(String(payroll_month))) {
    res.status(400).json({ error: 'Site/Work Order and valid YYYY-MM payroll month are required' });
    return;
  }

  // Prevent duplicate active approved/paid payroll for same site + month + contract
  const lockedRun = db
    .prepare(
      `SELECT id, status FROM payroll_runs
       WHERE location_id = ? AND payroll_month = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
         AND COALESCE(is_deleted, 0) = 0 AND status IN ('Approved', 'Paid')
       LIMIT 1`
    )
    .get(locId, String(payroll_month), conId) as { id: number; status: string } | undefined;

  if (lockedRun) {
    res.status(409).json({
      error: `Payroll run #${lockedRun.id} for ${payroll_month} is already ${lockedRun.status}. Use Controlled Reversal if a correction is needed.`,
    });
    return;
  }

  const cfg = getEffectiveStatutoryConfig(locId);
  const otMultiplier = Number(cfg.overtime_multiplier) || 2.0;

  // Pull strictly Admin-approved attendance grouped by worker for the site/month (including overtime hours)
  const attParams: unknown[] = [locId, String(payroll_month)];
  let conFilter = '';
  if (conId) {
    conFilter = ' AND COALESCE(a.contract_id, w.contract_id) = ?';
    attParams.push(conId);
  }

  const attRows = db
    .prepare(
      `SELECT a.worker_id,
              w.name as worker_name,
              w.staff_code,
              w.daily_wage,
              w.pf_applicable,
              w.esi_applicable,
              COALESCE(a.contract_id, w.contract_id) as eff_contract_id,
              SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
              SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
              SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
              SUM(COALESCE(a.overtime_hours, 0)) as overtime_hours,
              SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as paid_days,
              SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END) as normal_wages
       FROM attendance a
       JOIN workers w ON w.id = a.worker_id
       WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ? AND a.is_approved = 1 AND a.approval_status = 'Approved'${conFilter}
       GROUP BY a.worker_id
       HAVING paid_days > 0 OR overtime_hours > 0
       ORDER BY w.name ASC`
    )
    .all(...attParams) as Array<{
    worker_id: number;
    worker_name: string;
    staff_code: string;
    daily_wage: number;
    pf_applicable: number;
    esi_applicable: number;
    eff_contract_id: number | null;
    present_days: number;
    half_days: number;
    absent_days: number;
    overtime_hours: number;
    paid_days: number;
    normal_wages: number;
  }>;

  if (attRows.length === 0) {
    // Diagnose the exact reason so user gets accurate guidance (Awaiting Approval vs Draft vs Rejected vs Missing)
    const diag = db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN approval_status = 'Submitted' THEN 1 ELSE 0 END) as submitted_count,
                SUM(CASE WHEN approval_status = 'Draft' THEN 1 ELSE 0 END) as draft_count,
                SUM(CASE WHEN approval_status = 'Rejected' THEN 1 ELSE 0 END) as rejected_count,
                MAX(CASE WHEN rejection_reason != '' THEN rejection_reason ELSE '' END) as rejection_reason
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${conFilter}`
      )
      .get(...attParams) as {
      total: number;
      submitted_count: number;
      draft_count: number;
      rejected_count: number;
      rejection_reason: string;
    };

    if ((diag?.submitted_count || 0) > 0) {
      res.status(400).json({
        code: 'AWAITING_APPROVAL',
        error: `Attendance for ${payroll_month} is Awaiting Approval (${diag.submitted_count} submitted record(s)). Admin must approve attendance in Attendance Approval before generating payroll.`,
      });
      return;
    }
    if ((diag?.rejected_count || 0) > 0) {
      res.status(400).json({
        code: 'ATTENDANCE_REJECTED',
        error: `Attendance for ${payroll_month} was Rejected${diag.rejection_reason ? ` ("${diag.rejection_reason}")` : ''}. Correct and resubmit in Attendance Register, then approve before generating payroll.`,
      });
      return;
    }
    if ((diag?.draft_count || 0) > 0) {
      res.status(400).json({
        code: 'ATTENDANCE_DRAFT',
        error: `${diag.draft_count} Draft attendance record(s) found for ${payroll_month}. Submit attendance for approval in Attendance Register and approve it before generating payroll.`,
      });
      return;
    }
    res.status(400).json({
      code: 'NO_ATTENDANCE',
      error: `No approved attendance records with worked days found for ${payroll_month} at this site. Mark and submit attendance in Attendance Register, then approve it in Attendance Approval before generating payroll.`,
    });
    return;
  }

  let wasRefreshed = false;
  let runId: number;
  try {
    runId = db.transaction(() => {
      // Transactional guard against concurrent duplicate Approved/Paid runs
      const lockedInTx = db
        .prepare(
          `SELECT id, status FROM payroll_runs
           WHERE location_id = ? AND payroll_month = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
             AND COALESCE(is_deleted, 0) = 0 AND status IN ('Approved', 'Paid')
           LIMIT 1`
        )
        .get(locId, String(payroll_month), conId) as { id: number; status: string } | undefined;
      if (lockedInTx) {
        throw new Error(`LOCKED_RUN:${lockedInTx.id}:${lockedInTx.status}`);
      }

      // Idempotently replace any existing Draft run for this site/month/contract (zero duplicate runs or items)
      const existingDraft = db
        .prepare(
          `SELECT id FROM payroll_runs
           WHERE location_id = ? AND payroll_month = ? AND COALESCE(contract_id, 0) = COALESCE(?, 0)
             AND COALESCE(is_deleted, 0) = 0 AND status = 'Draft'
           LIMIT 1`
        )
        .get(locId, String(payroll_month), conId) as { id: number } | undefined;

      let activeRunId: number;
      if (existingDraft) {
        wasRefreshed = true;
        activeRunId = existingDraft.id;
        // Detach deductions previously linked to this draft before regenerating
        db.prepare(
          `UPDATE worker_deductions SET payroll_item_id = NULL
           WHERE payroll_item_id IN (SELECT id FROM payroll_items WHERE payroll_run_id = ?)`
        ).run(activeRunId);
        db.prepare(`DELETE FROM payroll_items WHERE payroll_run_id = ?`).run(activeRunId);
      } else {
        const info = db
          .prepare(
            `INSERT INTO payroll_runs (location_id, contract_id, payroll_month, status, created_by)
             VALUES (?, ?, ?, 'Draft', ?)`
          )
          .run(locId, conId, String(payroll_month), req.user!.id);
        activeRunId = Number(info.lastInsertRowid);
      }

    let totalGross = 0;
    let totalOvertimeWages = 0;
    let totalAllowances = 0;
    let totalPfEmp = 0;
    let totalPfEmpr = 0;
    let totalEsiEmp = 0;
    let totalEsiEmpr = 0;
    let totalRation = 0;
    let totalAdvRec = 0;
    let totalLoanRec = 0;
    let totalNet = 0;

    const insertItem = db.prepare(
      `INSERT INTO payroll_items (
        payroll_run_id, worker_id, location_id, contract_id, payroll_month,
        present_days, half_days, absent_days, paid_days, daily_wage,
        overtime_hours, overtime_wages, allowances, gross_wages,
        pf_wages, pf_employee, pf_employer, esi_wages, esi_employee, esi_employer,
        ration_deduction, advance_recovery, loan_recovery, other_deduction, net_payable, payslip_number,
        bank_account_id, bank_name_snapshot, ifsc_snapshot, account_last4_snapshot, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft')`
    );
    const findActiveBank = db.prepare(
      `SELECT id, bank_name, ifsc_code, account_last4
       FROM worker_bank_accounts
       WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0
       ORDER BY id DESC LIMIT 1`
    );

    const monthTag = String(payroll_month).replace('-', '');
    const allowanceMap =
      worker_allowances && typeof worker_allowances === 'object'
        ? (worker_allowances as Record<string, unknown>)
        : {};

    for (const row of attRows) {
      const otHours = Math.round((Number(row.overtime_hours) || 0) * 100) / 100;
      const hourlyRate = row.daily_wage > 0 ? row.daily_wage / 8 : 0;
      const otWages = Math.round(otHours * hourlyRate * otMultiplier * 100) / 100;
      const allowance = Math.max(0, Math.round((Number(allowanceMap[String(row.worker_id)]) || 0) * 100) / 100);
      const gross = Math.round((row.normal_wages + otWages + allowance) * 100) / 100;

      // Configurable PF calculation (Basic/normal earned wages capped at wage ceiling)
      const pfEnabled = cfg.pf_enabled === 1 && row.pf_applicable === 1;
      const pfBase = Math.round(row.normal_wages * 100) / 100;
      const pfWages = pfEnabled
        ? cfg.pf_wage_ceiling > 0
          ? Math.min(pfBase, cfg.pf_wage_ceiling)
          : pfBase
        : 0;
      const pfEmp = pfEnabled ? Math.round(pfWages * (cfg.pf_employee_rate / 100)) : 0;
      const pfEmpr = pfEnabled ? Math.round(pfWages * (cfg.pf_employer_rate / 100)) : 0;

      // Configurable ESI calculation (applies when gross <= ceiling or ceiling == 0; Employer share NEVER deducted from worker pay)
      const esiEnabled =
        cfg.esi_enabled === 1 &&
        row.esi_applicable === 1 &&
        (cfg.esi_wage_ceiling <= 0 || gross <= cfg.esi_wage_ceiling);
      const esiWages = esiEnabled ? gross : 0;
      const esiEmp = esiEnabled ? Math.ceil(esiWages * (cfg.esi_employee_rate / 100)) : 0;
      const esiEmpr = esiEnabled ? Math.ceil(esiWages * (cfg.esi_employer_rate / 100)) : 0;

      // Approved deductions for this worker & month (only Approved, non-deleted, non-reversed, unlinked)
      const dedRows = db
        .prepare(
          `SELECT id, deduction_type, amount FROM worker_deductions
           WHERE worker_id = ? AND deduction_month = ? AND status = 'Approved'
             AND COALESCE(is_deleted, 0) = 0 AND payroll_item_id IS NULL`
        )
        .all(row.worker_id, String(payroll_month)) as Array<{ id: number; deduction_type: string; amount: number }>;

      let rationDed = 0;
      let advRec = 0;
      let loanRec = 0;
      let otherDed = 0;
      for (const d of dedRows) {
        if (d.deduction_type === 'Ration') rationDed += d.amount;
        else if (d.deduction_type === 'Advance Recovery') advRec += d.amount;
        else if (d.deduction_type === 'Loan Recovery') loanRec += d.amount;
        else otherDed += d.amount;
      }

      rationDed = Math.round(rationDed * 100) / 100;
      advRec = Math.round(advRec * 100) / 100;
      loanRec = Math.round(loanRec * 100) / 100;
      otherDed = Math.round(otherDed * 100) / 100;

      // Strict Net Pay formula: Gross - Employee PF - Employee ESI - Ration - Advance Recovery - Loan Recovery - Other
      const totalDeductions = pfEmp + esiEmp + rationDed + advRec + loanRec + otherDed;
      const netPayable = Math.max(0, Math.round((gross - totalDeductions) * 100) / 100);
      const payslipNo = `PS-${monthTag}-R${activeRunId}-W${row.worker_id}`;

      const activeBank = findActiveBank.get(row.worker_id) as
        | { id: number; bank_name: string; ifsc_code: string; account_last4: string }
        | undefined;

      const itemInfo = insertItem.run(
        activeRunId,
        row.worker_id,
        locId,
        conId || row.eff_contract_id,
        String(payroll_month),
        row.present_days,
        row.half_days,
        row.absent_days,
        row.paid_days,
        row.daily_wage,
        otHours,
        otWages,
        allowance,
        gross,
        pfWages,
        pfEmp,
        pfEmpr,
        esiWages,
        esiEmp,
        esiEmpr,
        rationDed,
        advRec,
        loanRec,
        otherDed,
        netPayable,
        payslipNo,
        activeBank?.id ?? null,
        activeBank?.bank_name ?? '',
        activeBank?.ifsc_code ?? '',
        activeBank?.account_last4 ?? ''
      );

      const itemId = Number(itemInfo.lastInsertRowid);
      for (const d of dedRows) {
        db.prepare(`UPDATE worker_deductions SET payroll_item_id = ? WHERE id = ?`).run(itemId, d.id);
      }

      totalGross += gross;
      totalOvertimeWages += otWages;
      totalAllowances += allowance;
      totalPfEmp += pfEmp;
      totalPfEmpr += pfEmpr;
      totalEsiEmp += esiEmp;
      totalEsiEmpr += esiEmpr;
      totalRation += rationDed;
      totalAdvRec += advRec;
      totalLoanRec += loanRec;
      totalNet += netPayable;
    }

    db.prepare(
      `UPDATE payroll_runs
       SET total_workers = ?, total_gross = ?, total_overtime_wages = ?, total_allowances = ?,
           total_pf_employee = ?, total_pf_employer = ?,
           total_esi_employee = ?, total_esi_employer = ?, total_ration_deduction = ?,
           total_advance_recovery = ?, total_loan_recovery = ?, total_net_payable = ?
       WHERE id = ?`
    ).run(
      attRows.length,
      Math.round(totalGross * 100) / 100,
      Math.round(totalOvertimeWages * 100) / 100,
      Math.round(totalAllowances * 100) / 100,
      Math.round(totalPfEmp * 100) / 100,
      Math.round(totalPfEmpr * 100) / 100,
      Math.round(totalEsiEmp * 100) / 100,
      Math.round(totalEsiEmpr * 100) / 100,
      Math.round(totalRation * 100) / 100,
      Math.round(totalAdvRec * 100) / 100,
      Math.round(totalLoanRec * 100) / 100,
      Math.round(totalNet * 100) / 100,
      activeRunId
    );

      return activeRunId;
    })();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to generate monthly payroll draft';
    if (msg.startsWith('LOCKED_RUN:')) {
      const [, lid, lstatus] = msg.split(':');
      res.status(409).json({
        error: `Payroll run #${lid} for ${payroll_month} is already ${lstatus}. Use Controlled Reversal if a correction is needed.`,
      });
      return;
    }
    res.status(500).json({ error: msg });
    return;
  }

  checkpointDatabase();
  logActivity(
    req.user,
    'PAYROLL_GENERATED',
    'Payroll',
    runId,
    `${wasRefreshed ? 'Refreshed' : 'Generated'} monthly payroll draft #${runId} for ${payroll_month} (${attRows.length} workers)`
  );
  res.status(201).json({ id: runId, total_workers: attRows.length, refreshed: wasRefreshed });
});

payrollIoclRouter.patch('/payroll/:id/approve', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const run = db.prepare(`SELECT * FROM payroll_runs WHERE id = ?`).get(id) as
    | { id: number; status: string; total_workers: number; payroll_month: string; total_net_payable: number }
    | undefined;
  if (!run) {
    res.status(404).json({ error: 'Payroll run not found' });
    return;
  }
  if (run.status !== 'Draft') {
    res.status(409).json({ error: `Only Draft payroll runs can be approved (current: ${run.status})` });
    return;
  }
  if (run.total_workers <= 0) {
    res.status(400).json({ error: 'Cannot approve an empty payroll run without validated attendance records' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE payroll_runs SET status = 'Approved', approved_by = ?, approved_at = datetime('now') WHERE id = ?`
    ).run(req.user!.id, id);
    db.prepare(`UPDATE payroll_items SET status = 'Approved' WHERE payroll_run_id = ?`).run(id);
  })();

  logActivity(
    req.user,
    'PAYROLL_APPROVED',
    'Payroll',
    id,
    `Admin approved payroll #${id} (${run.payroll_month}, ${run.total_workers} workers, Net INR ${run.total_net_payable})`
  );
  res.json({ ok: true });
});

payrollIoclRouter.patch('/payroll/:id/mark-paid', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const { payment_date, payment_reference } = req.body ?? {};
  if (!payment_date || !String(payment_reference || '').trim()) {
    res.status(400).json({ error: 'Payment date and bank UTR / disbursement reference are required to confirm payroll payment' });
    return;
  }

  const run = db.prepare(`SELECT * FROM payroll_runs WHERE id = ?`).get(id) as
    | { id: number; status: string; payroll_month: string; total_net_payable: number }
    | undefined;
  if (!run) {
    res.status(404).json({ error: 'Payroll run not found' });
    return;
  }
  if (run.status !== 'Approved') {
    res.status(409).json({ error: 'Payroll must be Approved before it can be marked Paid' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE payroll_runs SET status = 'Paid', payment_date = ?, payment_reference = ? WHERE id = ?`
    ).run(String(payment_date), String(payment_reference).trim(), id);
    db.prepare(`UPDATE payroll_items SET status = 'Paid' WHERE payroll_run_id = ?`).run(id);
  })();

  logActivity(
    req.user,
    'PAYROLL_PAID',
    'Payroll',
    id,
    `Marked payroll #${id} (${run.payroll_month}) Paid on ${payment_date} (Ref: ${payment_reference})`
  );
  res.json({ ok: true });
});

payrollIoclRouter.post('/payroll/:id/reverse', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const id = Number(req.params.id);
  const reason = String(req.body?.reason || '').trim();
  if (reason.length < 5) {
    res.status(400).json({ error: 'A detailed reversal reason (at least 5 characters) is mandatory for audit compliance' });
    return;
  }

  const run = db.prepare(`SELECT * FROM payroll_runs WHERE id = ?`).get(id) as
    | { id: number; status: string; payroll_month: string; total_net_payable: number }
    | undefined;
  if (!run) {
    res.status(404).json({ error: 'Payroll run not found' });
    return;
  }
  if (run.status === 'Reversed') {
    res.status(409).json({ error: 'Payroll run is already reversed' });
    return;
  }

  db.transaction(() => {
    db.prepare(
      `UPDATE payroll_runs
       SET status = 'Reversed', reversed_by = ?, reversed_at = datetime('now'), reversal_reason = ?
       WHERE id = ?`
    ).run(req.user!.id, reason, id);
    db.prepare(`UPDATE payroll_items SET status = 'Reversed' WHERE payroll_run_id = ?`).run(id);
    // Unlink deductions so they can be re-evaluated in a replacement payroll run
    db.prepare(
      `UPDATE worker_deductions SET payroll_item_id = NULL
       WHERE payroll_item_id IN (SELECT id FROM payroll_items WHERE payroll_run_id = ?)`
    ).run(id);
    db.prepare(
      `INSERT INTO payroll_adjustments (payroll_run_id, adjustment_type, amount_delta, reason, created_by)
       VALUES (?, 'Reversal', ?, ?, ?)`
    ).run(id, -Math.abs(run.total_net_payable), reason, req.user!.id);
  })();

  logActivity(
    req.user,
    'PAYROLL_REVERSED',
    'Payroll',
    id,
    `Reversed payroll run #${id} (${run.payroll_month}, Net INR ${run.total_net_payable}). Reason: ${reason}`
  );
  res.json({ ok: true });
});

// Strict RBAC individual payslip lookup: Admin, assigned site Staff, or ONLY the matching Worker (Approved/Paid only)
payrollIoclRouter.get('/payroll/items/:itemId/payslip', requireAuth, (req: AuthedRequest, res) => {
  const itemId = Number(req.params.itemId);
  const rawItem = db
    .prepare(
      `SELECT pi.*, pr.payment_date, pr.payment_reference, pr.status as run_status,
              w.name as worker_name, w.father_name, w.designation, w.skill_category,
              w.staff_code, w.mobile, w.date_of_birth, w.work_type, w.joining_date,
              w.pan_number, w.aadhaar_masked, w.bank_account_number as legacy_bank_account_number,
              COALESCE(NULLIF(wba.bank_name, ''), NULLIF(pi.bank_name_snapshot, ''), w.bank_name) as bank_name,
              COALESCE(NULLIF(wba.ifsc_code, ''), NULLIF(pi.ifsc_snapshot, ''), w.bank_ifsc) as bank_ifsc,
              wba.branch_name as bank_branch_name,
              wba.account_holder_name as bank_account_holder_name,
              wba.account_number_enc as bank_account_number_enc,
              COALESCE(NULLIF(wba.account_number_masked, ''), CASE WHEN NULLIF(pi.account_last4_snapshot, '') IS NOT NULL THEN 'XXXX' || pi.account_last4_snapshot ELSE '' END) as account_number_masked,
              w.uan_number, w.esic_ip_number, w.contract_id as worker_contract_id,
              l.name as location_name, l.address as location_address,
              c.work_order_number, c.client_name
       FROM payroll_items pi
       JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
       JOIN workers w ON w.id = pi.worker_id
       JOIN locations l ON l.id = pi.location_id
       LEFT JOIN contracts c ON c.id = pi.contract_id
       LEFT JOIN worker_bank_accounts wba ON wba.id = COALESCE(
         pi.bank_account_id,
         (SELECT id FROM worker_bank_accounts WHERE worker_id = pi.worker_id AND COALESCE(is_deleted, 0) = 0 LIMIT 1)
       )
       WHERE pi.id = ?`
    )
    .get(itemId) as
    | {
        id: number;
        worker_id: number;
        location_id: number;
        contract_id: number | null;
        worker_contract_id: number | null;
        status: string;
        bank_account_number_enc?: string | null;
        legacy_bank_account_number?: string | null;
        account_number_masked?: string | null;
        [k: string]: unknown;
      }
    | undefined;

  if (!rawItem) {
    res.status(404).json({ error: 'Payslip not found' });
    return;
  }

  const user = req.user!;
  if (user.role === 'staff') {
    if (!user.worker_id || rawItem.worker_id !== user.worker_id) {
      res.status(403).json({ error: 'Access denied: you may only view your own payslips' });
      return;
    }
    if (!['Approved', 'Paid'].includes(rawItem.status)) {
      res.status(403).json({ error: 'Payslip is not finalized/approved yet' });
      return;
    }
  } else if (user.role === 'manager') {
    if (!canAccessContract(user, rawItem.contract_id ?? rawItem.worker_contract_id)) {
      res.status(403).json({ error: 'Access denied: payslip belongs to an unassigned work order' });
      return;
    }
  }

  // Worker viewing their OWN payslip OR authorized Admin/payment staff gets full account number; unauthorized users only get masked
  const canSeeFull =
    (user.role === 'staff' && user.worker_id === rawItem.worker_id) || canViewFullBankDetails(user);
  const { bank_account_number_enc, legacy_bank_account_number, ...safeItem } = rawItem;
  const decryptedFull =
    canSeeFull && typeof bank_account_number_enc === 'string' && bank_account_number_enc.trim()
      ? decryptBankSecret(bank_account_number_enc)
      : canSeeFull && typeof legacy_bank_account_number === 'string' && legacy_bank_account_number.trim() && !legacy_bank_account_number.startsWith('XXXX')
      ? legacy_bank_account_number.trim()
      : '';
  const maskedVal =
    String(safeItem.account_number_masked || '').trim() ||
    (typeof legacy_bank_account_number === 'string' && legacy_bank_account_number.trim()
      ? maskAccountNumber(legacy_bank_account_number)
      : '');

  const item = {
    ...safeItem,
    account_number_masked: maskedVal,
    bank_account_number: canSeeFull ? decryptedFull || maskedVal : maskedVal,
    ...(canSeeFull && decryptedFull ? { account_number_full: decryptedFull } : {}),
  };

  const companyConfig = getEffectiveStatutoryConfig(rawItem.location_id);
  res.json({ payslip: item, companyConfig });
});

// Worker Self-Service Payslips & Deduction History (strictly scoped to req.user.worker_id)
payrollIoclRouter.get('/staff/my-payslips', requireAuth, requireRole('staff'), (req: AuthedRequest, res) => {
  const workerId = req.user!.worker_id;
  if (!workerId) {
    res.json({ payslips: [], deductions: [], outstanding_advance: 0 });
    return;
  }

  const payslips = db
    .prepare(
      `SELECT pi.*, pr.payment_date, pr.payment_reference, l.name as location_name, c.work_order_number
       FROM payroll_items pi
       JOIN payroll_runs pr ON pr.id = pi.payroll_run_id
       JOIN locations l ON l.id = pi.location_id
       LEFT JOIN contracts c ON c.id = pi.contract_id
       WHERE pi.worker_id = ? AND pi.status IN ('Approved', 'Paid')
       ORDER BY pi.payroll_month DESC, pi.id DESC`
    )
    .all(workerId);

  const deductions = db
    .prepare(
      `SELECT wd.id, wd.deduction_month, wd.deduction_type, wd.amount, wd.status,
              wd.source_reference, wd.remarks, wd.reversal_reason, wd.created_at
       FROM worker_deductions wd
       WHERE wd.worker_id = ?
       ORDER BY wd.deduction_month DESC, wd.id DESC`
    )
    .all(workerId);

  const adv = db
    .prepare(
      `SELECT
        COALESCE((SELECT SUM(amount) FROM labour_payments WHERE worker_id = ? AND payment_type = 'Advance'), 0) as given,
        COALESCE((SELECT SUM(amount) FROM labour_payments WHERE worker_id = ? AND payment_type = 'Recovery'), 0) as manual_rec,
        COALESCE((SELECT SUM(amount) FROM worker_deductions WHERE worker_id = ? AND deduction_type = 'Advance Recovery' AND status = 'Approved'), 0) as payroll_rec`
    )
    .get(workerId, workerId, workerId) as { given: number; manual_rec: number; payroll_rec: number };

  const outstanding_advance = Math.max(
    0,
    Math.round((adv.given - adv.manual_rec - adv.payroll_rec) * 100) / 100
  );

  res.json({ payslips, deductions, outstanding_advance });
});

// ================= IOCL FORMS, ANNEXURE IV, FORM A, FORM C & FORM D =================

const VALID_IOCL_FORMS = [
  'Annexure IV',
  'Form A',
  'Form C',
  'Form D',
  'Form XIII',
  'Form XVI-XVII',
  'PF-ESIC Certificate',
] as const;
type IoclFormType = (typeof VALID_IOCL_FORMS)[number];

function formatSkillBadge(skillCategory: unknown, designation: unknown, workType: unknown): string {
  const rawSkill = String(skillCategory || '').trim().toLowerCase();
  if (rawSkill === 'highly skilled' || rawSkill === 'hsk') return 'HSK';
  if (rawSkill === 'skilled' || rawSkill === 'sk') return 'SK';
  if (rawSkill === 'semi-skilled' || rawSkill === 'semi skilled' || rawSkill === 'smsk') return 'SMSK';
  if (rawSkill === 'unskilled' || rawSkill === 'usk') return 'USK';
  const des = String(designation || workType || '').trim();
  if (/semi/i.test(des)) return 'SMSK';
  if (/highly/i.test(des)) return 'HSK';
  if (/unskill/i.test(des)) return 'USK';
  if (/skill/i.test(des)) return 'SK';
  return des || '—';
}

function formatWagePeriodHeader(periodMonth: string): { wagePeriodText: string; forMonthText: string } {
  const m = /^(\d{4})-(\d{2})$/.exec(String(periodMonth || '').trim());
  if (!m) {
    return { wagePeriodText: `Monthly ${periodMonth}`, forMonthText: periodMonth };
  }
  const year = Number(m[1]);
  const monthIdx = Number(m[2]); // 1..12
  const lastDay = new Date(year, monthIdx, 0).getDate();
  const yy = String(year).slice(-2);
  const mm = String(monthIdx).padStart(2, '0');
  const monthAbbr = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][monthIdx - 1] || mm;
  return {
    wagePeriodText: `Monthly 01.${mm}.${yy} to ${String(lastDay).padStart(2, '0')}.${mm}.${year}`,
    forMonthText: `${monthAbbr}-${year}`,
  };
}

function formatDotDate(raw: unknown): string {
  const s = String(raw || '').trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return `${iso[3]}.${iso[2]}.${iso[1]}`;
  return s;
}

function buildIoclFormData(params: {
  formType: IoclFormType;
  locationId: number;
  contractId: number | null;
  periodMonth: string;
  workerId?: number | null;
  statutoryAllowancePct?: number;
  nonStatutoryAllowancePct?: number;
  pfAdminPct?: number;
  natureOfJob?: string;
  capPfWages?: boolean;
}) {
  const { formType, locationId, contractId, periodMonth, workerId = null } = params;
  const statutoryAllowancePct = Number.isFinite(params.statutoryAllowancePct) ? Math.max(0, Number(params.statutoryAllowancePct)) : 13.13;
  const nonStatutoryAllowancePct = Number.isFinite(params.nonStatutoryAllowancePct) ? Math.max(0, Number(params.nonStatutoryAllowancePct)) : 24;
  const pfAdminPct = Number.isFinite(params.pfAdminPct) ? Math.max(0, Number(params.pfAdminPct)) : 13.61;
  const natureOfJobOverride = String(params.natureOfJob || '').trim();
  const capPfWages = Boolean(params.capPfWages);

  const loc = db.prepare(`SELECT id, name, address FROM locations WHERE id = ?`).get(locationId) as
    | { id: number; name: string; address: string }
    | undefined;
  const contract = contractId
    ? (db
        .prepare(`SELECT id, work_order_number, client_name, start_date, end_date, description FROM contracts WHERE id = ?`)
        .get(contractId) as
        | { id: number; work_order_number: string; client_name: string; start_date: string; end_date: string; description?: string }
        | undefined)
    : undefined;
  const cfg = getEffectiveStatutoryConfig(locationId);

  type PayrollRunSummary = {
    id: number;
    status: string;
    total_workers: number;
    total_gross: number;
    total_pf_employee: number;
    total_pf_employer: number;
    total_esi_employee: number;
    total_esi_employer: number;
    total_net_payable: number;
    payment_date: string;
    payment_reference: string;
  };

  // Check active approved/paid payroll run for the month
  const payrollRun = db
    .prepare(
      `SELECT * FROM payroll_runs
       WHERE location_id = ? AND payroll_month = ?
         AND COALESCE(is_deleted, 0) = 0
         AND (? IS NULL OR contract_id IS NULL OR contract_id = ?)
         AND status IN ('Approved', 'Paid')
       ORDER BY id DESC LIMIT 1`
    )
    .get(locationId, periodMonth, contractId, contractId) as PayrollRunSummary | undefined;

  // Fallback Draft payroll run for Annexure IV preview/export before final approval
  const fallbackDraftRun: PayrollRunSummary | undefined =
    !payrollRun && formType === 'Annexure IV'
      ? (db
          .prepare(
            `SELECT * FROM payroll_runs
             WHERE location_id = ? AND payroll_month = ?
               AND COALESCE(is_deleted, 0) = 0
               AND (? IS NULL OR contract_id IS NULL OR contract_id = ?)
               AND status = 'Draft'
             ORDER BY id DESC LIMIT 1`
          )
          .get(locationId, periodMonth, contractId, contractId) as PayrollRunSummary | undefined)
      : undefined;

  const activeRunForRows = payrollRun || fallbackDraftRun;

  const payrollItemsRaw = activeRunForRows
    ? (db
        .prepare(
          `SELECT pi.*, w.name as worker_name, w.father_name, w.designation, w.skill_category,
                  w.staff_code, w.mobile, w.date_of_birth, w.address as worker_address,
                  w.work_type, w.joining_date, w.uan_number, w.esic_ip_number, w.pan_number,
                  w.bank_account_number, w.bank_ifsc, w.bank_name, w.gate_pass_number,
                  w.pmjjby_enrolled, w.pmsby_enrolled, w.pf_applicable, w.esi_applicable
           FROM payroll_items pi
           JOIN workers w ON w.id = pi.worker_id
           WHERE pi.payroll_run_id = ?
           ORDER BY w.name ASC`
        )
        .all(activeRunForRows.id) as Array<Record<string, unknown>>)
    : [];

  const payrollItems = workerId
    ? payrollItemsRaw.filter((i) => Number(i.worker_id) === workerId)
    : payrollItemsRaw;

  const siteWorkersRaw = db
    .prepare(
      `SELECT w.*, c.work_order_number
       FROM workers w
       LEFT JOIN contracts c ON c.id = w.contract_id
       WHERE w.location_id = ? AND w.is_active = 1 AND COALESCE(w.is_deleted, 0) = 0 AND (? IS NULL OR w.contract_id = ?)
       ORDER BY w.name ASC`
    )
    .all(locationId, contractId, contractId) as Array<Record<string, unknown>>;

  const siteWorkers = workerId
    ? siteWorkersRaw.filter((w) => Number(w.id) === workerId)
    : siteWorkersRaw;

  const unapprovedAttendanceCount = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM attendance
         WHERE location_id = ? AND substr(attendance_date, 1, 7) = ? AND is_approved = 0`
      )
      .get(locationId, periodMonth) as { c: number }
  ).c;

  // Build strict readiness checklist so no statutory form is falsely marked confirmed without verified source records
  const checks: Array<{ code: string; label: string; passed: boolean; detail: string; blocking: boolean }> = [];

  if (formType === 'Form XIII' || formType === 'Form A' || formType === 'Form C') {
    checks.push({
      code: 'WORKERS_PRESENT',
      label: 'Active Site Workers Registered',
      passed: siteWorkers.length > 0,
      detail: `${siteWorkers.length} active worker(s) assigned to this site/work order`,
      blocking: true,
    });
    const missingKyc = siteWorkers.filter((w) => !w.aadhaar_masked || !w.gate_pass_number).length;
    checks.push({
      code: 'KYC_COMPLETENESS',
      label: 'Worker Aadhaar & Gate Pass Recorded',
      passed: missingKyc === 0 && siteWorkers.length > 0,
      detail: missingKyc === 0 ? 'All listed workers have Aadhaar (masked) and Gate Pass recorded' : `${missingKyc} worker(s) missing Aadhaar or Gate Pass details`,
      blocking: false,
    });
  } else if (formType === 'Form D') {
    const attCount = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM attendance
           WHERE location_id = ? AND substr(attendance_date, 1, 7) = ? AND (? IS NULL OR contract_id = ?)`
        )
        .get(locationId, periodMonth, contractId, contractId) as { c: number }
    ).c;
    checks.push({
      code: 'ATTENDANCE_PRESENT',
      label: 'Monthly Attendance Entries Recorded',
      passed: attCount > 0,
      detail: `${attCount} daily attendance record(s) found for ${periodMonth}`,
      blocking: true,
    });
    checks.push({
      code: 'ATTENDANCE_VERIFIED',
      label: 'All Site Attendance Approved',
      passed: unapprovedAttendanceCount === 0,
      detail:
        unapprovedAttendanceCount === 0
          ? 'No unapproved attendance entries for this month'
          : `${unapprovedAttendanceCount} unapproved attendance entry(s) pending`,
      blocking: true,
    });
  } else {
    checks.push({
      code: 'APPROVED_PAYROLL',
      label: 'Approved Monthly Payroll & Wage Register',
      passed: Boolean(payrollRun && payrollItems.length > 0),
      detail: payrollRun
        ? `Payroll Run #${payrollRun.id} (${payrollRun.status}) with ${payrollItems.length} worker(s)`
        : fallbackDraftRun
        ? `Draft Payroll Run #${fallbackDraftRun.id} found (${payrollItems.length} worker(s)) — Approve payroll to confirm`
        : `No Approved/Paid payroll run exists for ${periodMonth} at this site`,
      blocking: true,
    });
    checks.push({
      code: 'ATTENDANCE_VERIFIED',
      label: 'All Site Attendance Approved',
      passed: unapprovedAttendanceCount === 0,
      detail:
        unapprovedAttendanceCount === 0
          ? 'No unapproved attendance entries for this month'
          : `${unapprovedAttendanceCount} unapproved attendance entry(s) pending`,
      blocking: true,
    });

    if (formType === 'Annexure IV' || formType === 'PF-ESIC Certificate') {
      const missingUan = payrollItems.filter((i) => Number(i.pf_employee) > 0 && !String(i.uan_number || '').trim()).length;
      const missingEsic = payrollItems.filter((i) => Number(i.esi_employee) > 0 && !String(i.esic_ip_number || '').trim()).length;
      checks.push({
        code: 'STATUTORY_CODES',
        label: 'Contractor PF / ESIC / IOCL Vendor Codes Configured',
        passed: Boolean(cfg.contractor_pf_code || cfg.iocl_vendor_code),
        detail:
          cfg.contractor_pf_code || cfg.iocl_vendor_code
            ? `PF Code: ${cfg.contractor_pf_code || '—'}, ESIC: ${cfg.contractor_esic_code || '—'}, IOCL Vendor: ${cfg.iocl_vendor_code || '—'}`
            : 'Configure Contractor PF/ESIC & IOCL Vendor codes in Payroll → Statutory Config',
        blocking: true,
      });
      checks.push({
        code: 'WORKER_UAN_ESIC',
        label: 'Worker UAN & ESIC IP Numbers Present',
        passed: missingUan === 0 && missingEsic === 0 && payrollItems.length > 0,
        detail:
          missingUan === 0 && missingEsic === 0
            ? 'All PF/ESI covered workers have UAN and ESIC IP numbers recorded'
            : `${missingUan} missing UAN, ${missingEsic} missing ESIC IP number`,
        blocking: formType === 'PF-ESIC Certificate',
      });
    }
  }

  const validationPassed = checks.filter((c) => c.blocking).every((c) => c.passed);

  let columns: string[] = [];
  let rows: Array<Array<string | number>> = [];
  let annexure4Meta: Record<string, unknown> | undefined;

  if (formType === 'Annexure IV') {
    const otMult = Number(cfg.overtime_multiplier) || 2.0;
    const pfEmpRate = Number(cfg.pf_employee_rate) || 12.0;
    const esiEmpRate = Number(cfg.esi_employee_rate) || 0.75;
    const esiEmprRate = Number(cfg.esi_employer_rate) || 3.25;
    const pfWageCeiling = Number(cfg.pf_wage_ceiling) || 15000;
    const esiWageCeiling = Number(cfg.esi_wage_ceiling) || 21000;

    // If neither Approved nor Draft payroll exists yet, derive draft rows from Attendance for this site/month
    let sourceRows: Array<Record<string, unknown>> = payrollItems;
    let dataSourceMode: 'approved_payroll' | 'draft_payroll' | 'attendance_draft' = payrollRun
      ? 'approved_payroll'
      : fallbackDraftRun
      ? 'draft_payroll'
      : 'attendance_draft';

    if (sourceRows.length === 0) {
      const attParams: unknown[] = [locationId, periodMonth];
      let conFilter = '';
      if (contractId) {
        conFilter = ' AND COALESCE(a.contract_id, w.contract_id) = ?';
        attParams.push(contractId);
      }
      if (workerId) {
        conFilter += ' AND a.worker_id = ?';
        attParams.push(workerId);
      }
      sourceRows = db
        .prepare(
          `SELECT a.worker_id,
                  w.name as worker_name,
                  w.designation,
                  w.skill_category,
                  w.work_type,
                  w.daily_wage,
                  w.uan_number,
                  w.esic_ip_number,
                  w.pf_applicable,
                  w.esi_applicable,
                  SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as paid_days,
                  SUM(COALESCE(a.overtime_hours, 0)) as overtime_hours,
                  0 as allowances,
                  0 as advance_recovery,
                  0 as loan_recovery,
                  0 as ration_deduction,
                  0 as other_deduction,
                  '' as remarks
           FROM attendance a
           JOIN workers w ON w.id = a.worker_id
           WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?
             AND COALESCE(w.is_deleted, 0) = 0${conFilter}
           GROUP BY a.worker_id
           HAVING paid_days > 0 OR overtime_hours > 0
           ORDER BY w.name ASC`
        )
        .all(...attParams) as Array<Record<string, unknown>>;
    }

    columns = [
      'SL NO',
      'Name',
      'Designation skill/unskill',
      'No of Days Payable',
      'Rate Of Basic Wages',
      'Basic Wages (Col 4XCol 5)',
      'Total Overtime Hrs',
      'Overtime rate of wages',
      'Total Overtime Wages (Col7 x Col 8)',
      `Statutory Allowance @${statutoryAllowancePct} % of Col 6`,
      `Non Statutory Allowance ( ${nonStatutoryAllowancePct} % of wages in col 6)`,
      'Shift Allowance',
      'Gross Wages (Col 6+Col 9+Col 10+Col 11+Col 12)',
      'Wages for PF',
      `PF Deduction @ ${pfEmpRate} % of wages ;${pfEmpRate} % of Col 14`,
      `ESIC Deduction @.${String(esiEmpRate).replace(/^0\./, '')} % of wages ; 1.75% of Col 14`,
      'Final Deduction /Advances if any',
      'Total Deductions (Col 15+Col 16+Col17)',
      'Net Wages Payable to Worker(Col13-Col18)',
      'Signature /Thumb Impression of Worker',
      `PF/EDLI& other admn charge@${pfAdminPct}% wages in col 14`,
      `ESIC Contribution @ ${esiEmprRate} % of wages in col 15`,
      'Remarks',
      'UAN NO',
    ];

    let sumBasic = 0;
    let sumOtHrs = 0;
    let sumOtWages = 0;
    let sumStatAllow = 0;
    let sumNonStatAllow = 0;
    let sumShiftAllow = 0;
    let sumGross = 0;
    let sumPfWages = 0;
    let sumPfDed = 0;
    let sumEsicDed = 0;
    let sumFinalDed = 0;
    let sumTotalDed = 0;
    let sumNetPay = 0;
    let sumPfAdmin = 0;
    let sumEsicEmpr = 0;

    rows = sourceRows.map((it, idx) => {
      const paidDays = Math.round(Number(it.paid_days || 0) * 100) / 100;
      const basicRate = Math.round(Number(it.daily_wage || 0) * 100) / 100;
      const basicWages = Math.round(paidDays * basicRate * 100) / 100;
      const otHrs = Math.round(Number(it.overtime_hours || 0) * 100) / 100;
      const otRate = basicRate > 0 ? Math.round(((basicRate / 8) * otMult) * 100) / 100 : 0;
      const otWages = Math.round(otHrs * otRate * 100) / 100;
      const statAllow = Math.round(basicWages * (statutoryAllowancePct / 100) * 100) / 100;
      const nonStatAllow = Math.round(basicWages * (nonStatutoryAllowancePct / 100) * 100) / 100;
      const shiftAllow = Math.round(Number(it.allowances || 0) * 100) / 100;
      const grossWages = Math.round((basicWages + otWages + statAllow + nonStatAllow + shiftAllow) * 100) / 100;

      const pfApplicable = Number(it.pf_applicable ?? 1) === 1 && cfg.pf_enabled === 1;
      const pfWages = pfApplicable
        ? capPfWages && pfWageCeiling > 0
          ? Math.min(basicWages, pfWageCeiling)
          : basicWages
        : 0;
      const pfDed = pfApplicable ? Math.round(pfWages * (pfEmpRate / 100) * 100) / 100 : 0;

      const esiApplicable =
        cfg.esi_enabled === 1 &&
        Number(it.esi_applicable ?? 0) === 1 &&
        (esiWageCeiling <= 0 || grossWages <= esiWageCeiling);
      const esicDed = esiApplicable ? Math.round(grossWages * (esiEmpRate / 100) * 100) / 100 : 0;
      const esicEmpr = esiApplicable ? Math.round(grossWages * (esiEmprRate / 100) * 100) / 100 : 0;

      const finalDed =
        Math.round(
          (Number(it.advance_recovery || 0) +
            Number(it.loan_recovery || 0) +
            Number(it.ration_deduction || 0) +
            Number(it.other_deduction || 0)) *
            100
        ) / 100;
      const totalDed = Math.round((pfDed + esicDed + finalDed) * 100) / 100;
      const netPayable = Math.max(0, Math.round(grossWages - totalDed));
      const pfAdmin = pfApplicable ? Math.round(pfWages * (pfAdminPct / 100) * 100) / 100 : 0;

      sumBasic += basicWages;
      sumOtHrs += otHrs;
      sumOtWages += otWages;
      sumStatAllow += statAllow;
      sumNonStatAllow += nonStatAllow;
      sumShiftAllow += shiftAllow;
      sumGross += grossWages;
      sumPfWages += pfWages;
      sumPfDed += pfDed;
      sumEsicDed += esicDed;
      sumFinalDed += finalDed;
      sumTotalDed += totalDed;
      sumNetPay += netPayable;
      sumPfAdmin += pfAdmin;
      sumEsicEmpr += esicEmpr;

      return [
        idx + 1,
        String(it.worker_name || '').toUpperCase(),
        formatSkillBadge(it.skill_category, it.designation, it.work_type),
        paidDays,
        basicRate,
        basicWages,
        otHrs,
        otRate,
        otWages,
        statAllow,
        nonStatAllow,
        shiftAllow > 0 ? shiftAllow : '',
        grossWages,
        pfWages > 0 ? pfWages : '',
        pfDed > 0 ? pfDed : '',
        esicDed > 0 ? esicDed : '',
        finalDed > 0 ? finalDed : '',
        totalDed > 0 ? totalDed : '',
        netPayable,
        '', // Col 20: Signature / Thumb Impression of Worker
        pfAdmin > 0 ? pfAdmin : '',
        esicEmpr > 0 ? esicEmpr : '',
        String(it.remarks || ''),
        String(it.uan_number || ''),
      ];
    });

    const periodFmt = formatWagePeriodHeader(periodMonth);
    annexure4Meta = {
      contractorName: cfg.company_name || 'M/s Gulshan Kumar',
      principalEmployer: contract?.client_name
        ? `${contract.client_name}${loc?.name ? ` ,${loc.name}` : ''}`
        : 'IOCL ,Guwahati Refinery',
      workOrderNo: contract?.work_order_number || '',
      workOrderDate: formatDotDate(contract?.start_date || ''),
      natureAndLocationOfWork: String(contract?.description || '').trim() || (loc?.name ? `${loc.name}${loc.address ? ` (${loc.address})` : ''}` : ''),
      natureOfJob: natureOfJobOverride || 'Civil job',
      wagePeriodText: periodFmt.wagePeriodText,
      forMonthText: periodFmt.forMonthText,
      statutoryAllowancePct,
      nonStatutoryAllowancePct,
      pfEmployeePct: pfEmpRate,
      pfAdminPct,
      esicEmployeePct: esiEmpRate,
      esicEmployerPct: esiEmprRate,
      dataSourceMode,
      totals: {
        basicWages: Math.round(sumBasic * 100) / 100,
        overtimeHours: Math.round(sumOtHrs * 100) / 100,
        overtimeWages: Math.round(sumOtWages * 100) / 100,
        statutoryAllowance: Math.round(sumStatAllow * 100) / 100,
        nonStatutoryAllowance: Math.round(sumNonStatAllow * 100) / 100,
        shiftAllowance: Math.round(sumShiftAllow * 100) / 100,
        grossWages: Math.round(sumGross * 100) / 100,
        wagesForPf: Math.round(sumPfWages * 100) / 100,
        pfDeduction: Math.round(sumPfDed * 100) / 100,
        esicDeduction: Math.round(sumEsicDed * 100) / 100,
        finalDeduction: Math.round(sumFinalDed * 100) / 100,
        totalDeductions: Math.round(sumTotalDed * 100) / 100,
        netWagesPayable: Math.round(sumNetPay),
        pfAdminCharge: Math.round(sumPfAdmin * 100) / 100,
        esicContribution: Math.round(sumEsicEmpr * 100) / 100,
      },
    };
  } else if (formType === 'Form A') {
    // Form A: Employee Master Register (CLRA / Ease of Compliance)
    columns = [
      'Sl',
      'Worker ID',
      'Employee Name',
      "Father's Name",
      'DOB',
      'Designation',
      'Skill Category',
      'Date of Joining',
      'Work Order',
      'Mobile',
      'Aadhaar (Masked)',
      'PAN',
      'UAN',
      'ESIC IP',
      'Bank A/C & IFSC',
      'Gate Pass #',
    ];
    rows = siteWorkers.map((w, idx) => [
      idx + 1,
      String(w.staff_code || `W-${w.id}`),
      String(w.name || ''),
      String(w.father_name || '—'),
      String(w.date_of_birth || '—'),
      String(w.designation || w.work_type || '—'),
      String(w.skill_category || 'Unskilled'),
      String(w.joining_date || '—'),
      String(w.work_order_number || contract?.work_order_number || 'General'),
      String(w.mobile || ''),
      String(w.aadhaar_masked || '—'),
      String(w.pan_number || '—'),
      String(w.uan_number || '—'),
      String(w.esic_ip_number || '—'),
      w.bank_account_number ? `${w.bank_account_number} / ${w.bank_ifsc || ''}` : '—',
      String(w.gate_pass_number || '—'),
    ]);
  } else if (formType === 'Form C') {
    // Form C: Register of Loan / Advance / Recoveries
    columns = [
      'Sl',
      'Worker ID',
      'Worker Name',
      'Designation',
      'Advance Given (INR)',
      'Advance Recovered (INR)',
      'Closing Advance (INR)',
      'Loan Given (INR)',
      'Loan Recovered (INR)',
      'Closing Loan (INR)',
      'Month Ration Ded. (INR)',
      'Month Adv/Loan Rec. (INR)',
    ];
    rows = siteWorkers.map((w, idx) => {
      const wid = Number(w.id);
      const lp = db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN payment_type = 'Advance' THEN amount ELSE 0 END), 0) as adv_given,
            COALESCE(SUM(CASE WHEN payment_type = 'Recovery' THEN amount ELSE 0 END), 0) as adv_manual,
            COALESCE(SUM(CASE WHEN payment_type = 'Loan' THEN amount ELSE 0 END), 0) as loan_given,
            COALESCE(SUM(CASE WHEN payment_type = 'Loan Recovery' THEN amount ELSE 0 END), 0) as loan_manual
           FROM labour_payments WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
        )
        .get(wid) as { adv_given: number; adv_manual: number; loan_given: number; loan_manual: number };

      const ded = db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN deduction_type = 'Advance Recovery' AND status = 'Approved' THEN amount ELSE 0 END), 0) as adv_pay,
            COALESCE(SUM(CASE WHEN deduction_type = 'Loan Recovery' AND status = 'Approved' THEN amount ELSE 0 END), 0) as loan_pay,
            COALESCE(SUM(CASE WHEN deduction_type = 'Ration' AND status = 'Approved' AND deduction_month = ? THEN amount ELSE 0 END), 0) as month_ration,
            COALESCE(SUM(CASE WHEN deduction_type IN ('Advance Recovery', 'Loan Recovery') AND status = 'Approved' AND deduction_month = ? THEN amount ELSE 0 END), 0) as month_rec
           FROM worker_deductions WHERE worker_id = ? AND COALESCE(is_deleted, 0) = 0`
        )
        .get(periodMonth, periodMonth, wid) as {
        adv_pay: number;
        loan_pay: number;
        month_ration: number;
        month_rec: number;
      };

      const advRec = Math.round((lp.adv_manual + ded.adv_pay) * 100) / 100;
      const loanRec = Math.round((lp.loan_manual + ded.loan_pay) * 100) / 100;
      return [
        idx + 1,
        String(w.staff_code || `W-${wid}`),
        String(w.name || ''),
        String(w.designation || w.work_type || '—'),
        Math.round(lp.adv_given * 100) / 100,
        advRec,
        Math.max(0, Math.round((lp.adv_given - advRec) * 100) / 100),
        Math.round(lp.loan_given * 100) / 100,
        loanRec,
        Math.max(0, Math.round((lp.loan_given - loanRec) * 100) / 100),
        Math.round(ded.month_ration * 100) / 100,
        Math.round(ded.month_rec * 100) / 100,
      ];
    });
  } else if (formType === 'Form D') {
    // Form D: Monthly Attendance & Overtime Register
    const attParams: unknown[] = [locationId, periodMonth];
    let extra = '';
    if (contractId) {
      extra += ' AND a.contract_id = ?';
      attParams.push(contractId);
    }
    if (workerId) {
      extra += ' AND a.worker_id = ?';
      attParams.push(workerId);
    }
    const musterRows = db
      .prepare(
        `SELECT a.worker_id, w.staff_code, w.name as worker_name, w.designation, w.skill_category, w.work_type, w.daily_wage,
                COALESCE(c.work_order_number, a.work_order_number, 'General') as work_order_number,
                SUM(CASE WHEN a.status = 'Present' THEN 1 ELSE 0 END) as present_days,
                SUM(CASE WHEN a.status = 'Half-Day' THEN 1 ELSE 0 END) as half_days,
                SUM(CASE WHEN a.status = 'Absent' THEN 1 ELSE 0 END) as absent_days,
                SUM(CASE WHEN a.status = 'Leave' THEN 1 ELSE 0 END) as leave_days,
                SUM(CASE WHEN a.status IN ('Weekly Off', 'Holiday') THEN 1 ELSE 0 END) as off_holiday_days,
                SUM(CASE WHEN a.status = 'Present' THEN 1 WHEN a.status = 'Half-Day' THEN 0.5 ELSE 0 END) as paid_days,
                SUM(COALESCE(a.working_hours, 0)) as working_hours,
                SUM(COALESCE(a.overtime_hours, 0)) as overtime_hours,
                SUM(CASE WHEN a.status = 'Present' THEN a.wage_snapshot WHEN a.status = 'Half-Day' THEN a.wage_snapshot * 0.5 ELSE 0 END) as normal_wages
         FROM attendance a
         JOIN workers w ON w.id = a.worker_id
         LEFT JOIN contracts c ON c.id = a.contract_id
         WHERE a.location_id = ? AND substr(a.attendance_date, 1, 7) = ?${extra}
         GROUP BY a.worker_id
         ORDER BY w.name ASC`
      )
      .all(...attParams) as Array<Record<string, unknown>>;

    const otMult = Number(cfg.overtime_multiplier) || 2.0;
    columns = [
      'Sl',
      'Worker ID',
      'Worker Name',
      'Designation / Skill',
      'Work Order',
      'Present',
      'Half-Day',
      'Absent',
      'Leave',
      'W/Off & Hol.',
      'Paid Days',
      'Work Hrs',
      'OT Hrs',
      'Daily Rate (INR)',
      'Total Earned + OT (INR)',
    ];
    rows = musterRows.map((m, idx) => {
      const rate = Number(m.daily_wage || 0);
      const otHrs = Number(m.overtime_hours || 0);
      const otPay = Math.round(otHrs * (rate / 8) * otMult * 100) / 100;
      const totalEarned = Math.round((Number(m.normal_wages || 0) + otPay) * 100) / 100;
      return [
        idx + 1,
        String(m.staff_code || `W-${m.worker_id}`),
        String(m.worker_name || ''),
        `${String(m.designation || m.work_type || '')}${m.skill_category ? ` (${m.skill_category})` : ''}`,
        String(m.work_order_number || 'General'),
        Number(m.present_days || 0),
        Number(m.half_days || 0),
        Number(m.absent_days || 0),
        Number(m.leave_days || 0),
        Number(m.off_holiday_days || 0),
        Number(m.paid_days || 0),
        Math.round(Number(m.working_hours || 0) * 10) / 10,
        Math.round(otHrs * 10) / 10,
        rate,
        totalEarned,
      ];
    });
  } else if (formType === 'Form XIII') {
    columns = [
      'Sl',
      'Worker ID',
      'Full Name',
      "Father's Name",
      'DOB',
      'Trade / Designation',
      'Mobile',
      'Address',
      'Joining Date',
      'Gate Pass #',
      'Aadhaar (Masked)',
      'UAN',
      'ESIC IP',
      'PMJJBY / PMSBY',
    ];
    rows = siteWorkers.map((w, idx) => [
      idx + 1,
      String(w.staff_code || `W-${w.id}`),
      String(w.name || ''),
      String(w.father_name || '—'),
      String(w.date_of_birth || '—'),
      String(w.designation || w.work_type || ''),
      String(w.mobile || ''),
      String(w.address || '—'),
      String(w.joining_date || '—'),
      String(w.gate_pass_number || '—'),
      String(w.aadhaar_masked || '—'),
      String(w.uan_number || '—'),
      String(w.esic_ip_number || '—'),
      `${w.pmjjby_enrolled ? 'PMJJBY' : '—'} / ${w.pmsby_enrolled ? 'PMSBY' : '—'}`,
    ]);
  } else if (formType === 'Form XVI-XVII') {
    columns = [
      'Sl',
      'Worker ID',
      'Worker Name',
      'Daily Rate (INR)',
      'Present',
      'Half-Day',
      'Absent',
      'Paid Days',
      'OT Wages (INR)',
      'Gross Wages (INR)',
      'PF Emp (INR)',
      'ESI Emp (INR)',
      'Ration (INR)',
      'Adv./Loan Rec. (INR)',
      'Net Payable (INR)',
      'Payslip #',
    ];
    rows = payrollItems.map((it, idx) => [
      idx + 1,
      String(it.staff_code || `W-${it.worker_id}`),
      String(it.worker_name || ''),
      Number(it.daily_wage || 0),
      Number(it.present_days || 0),
      Number(it.half_days || 0),
      Number(it.absent_days || 0),
      Number(it.paid_days || 0),
      Number(it.overtime_wages || 0),
      Number(it.gross_wages || 0),
      Number(it.pf_employee || 0),
      Number(it.esi_employee || 0),
      Number(it.ration_deduction || 0),
      Math.round((Number(it.advance_recovery || 0) + Number(it.loan_recovery || 0)) * 100) / 100,
      Number(it.net_payable || 0),
      String(it.payslip_number || ''),
    ]);
  } else {
    // PF-ESIC Certificate
    columns = [
      'Sl',
      'Worker ID',
      'Worker Name',
      'UAN',
      'ESIC IP',
      'PF Wages (INR)',
      'PF Emp (INR)',
      'PF Empr (INR)',
      'Total PF (INR)',
      'ESI Wages (INR)',
      'ESI Emp (INR)',
      'ESI Empr (INR)',
      'Total ESI (INR)',
    ];
    rows = payrollItems.map((it, idx) => [
      idx + 1,
      String(it.staff_code || `W-${it.worker_id}`),
      String(it.worker_name || ''),
      String(it.uan_number || '—'),
      String(it.esic_ip_number || '—'),
      Number(it.pf_wages || 0),
      Number(it.pf_employee || 0),
      Number(it.pf_employer || 0),
      Number(it.pf_employee || 0) + Number(it.pf_employer || 0),
      Number(it.esi_wages || 0),
      Number(it.esi_employee || 0),
      Number(it.esi_employer || 0),
      Number(it.esi_employee || 0) + Number(it.esi_employer || 0),
    ]);
  }

  return {
    formType,
    periodMonth,
    location: loc || null,
    contract: contract || null,
    companyConfig: cfg,
    payrollRun: payrollRun || null,
    checks,
    validationPassed,
    columns,
    rows,
    ...(annexure4Meta ? { annexure4Meta } : {}),
  };
}

payrollIoclRouter.get('/iocl-forms/preview', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const formType = String(req.query.form_type || 'Annexure IV') as IoclFormType;
  const contractId = req.query.contract_id ? Number(req.query.contract_id) : null;
  let locationId = req.query.location_id ? Number(req.query.location_id) : 0;
  const workerId = req.query.worker_id ? Number(req.query.worker_id) : null;
  const periodMonth = String(req.query.month || new Date().toISOString().slice(0, 7));

  if (req.user!.role !== 'admin') {
    if (!contractId || !canAccessContract(req.user!, contractId)) {
      res.status(403).json({ error: 'Access denied: select one of your assigned Work Orders for IOCL forms' });
      return;
    }
    locationId = resolveContractLocationId(contractId) ?? locationId;
  } else if (contractId && !locationId) {
    locationId = resolveContractLocationId(contractId) ?? locationId;
  }

  if (!VALID_IOCL_FORMS.includes(formType) || !locationId || !/^\d{4}-\d{2}$/.test(periodMonth)) {
    res.status(400).json({ error: 'Valid form_type, location/work order, and YYYY-MM month are required' });
    return;
  }

  const statutoryAllowancePct =
    req.query.statutory_pct !== undefined && req.query.statutory_pct !== ''
      ? Number(req.query.statutory_pct)
      : undefined;
  const nonStatutoryAllowancePct =
    req.query.non_statutory_pct !== undefined && req.query.non_statutory_pct !== ''
      ? Number(req.query.non_statutory_pct)
      : undefined;
  const pfAdminPct =
    req.query.pf_admin_pct !== undefined && req.query.pf_admin_pct !== ''
      ? Number(req.query.pf_admin_pct)
      : undefined;
  const natureOfJob = req.query.nature_of_job ? String(req.query.nature_of_job) : undefined;
  const capPfWages = String(req.query.cap_pf_wages || '') === '1' || String(req.query.cap_pf_wages || '') === 'true';

  const data = buildIoclFormData({
    formType,
    locationId,
    contractId,
    periodMonth,
    workerId,
    statutoryAllowancePct,
    nonStatutoryAllowancePct,
    pfAdminPct,
    natureOfJob,
    capPfWages,
  });
  res.json(data);
});

payrollIoclRouter.get('/iocl-forms/history', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const scope = workOrderScopeSql(req, 's.contract_id');
  const params: unknown[] = [...scope.params];
  let extra = '';
  if (req.query.contract_id && Number(req.query.contract_id) > 0) {
    extra += ' AND s.contract_id = ?';
    params.push(Number(req.query.contract_id));
  }
  const submissions = db
    .prepare(
      `SELECT s.*, l.name as location_name, c.work_order_number,
              cu.full_name as created_by_name, fu.full_name as confirmed_by_name,
              f.original_name as template_filename
       FROM iocl_form_submissions s
       JOIN locations l ON l.id = s.location_id
       LEFT JOIN contracts c ON c.id = s.contract_id
       LEFT JOIN users cu ON cu.id = s.created_by
       LEFT JOIN users fu ON fu.id = s.confirmed_by
       LEFT JOIN files f ON f.id = s.template_file_id AND f.is_deleted = 0
       WHERE COALESCE(s.is_deleted, 0) = 0 AND ${scope.clause}${extra}
       ORDER BY s.created_at DESC LIMIT 80`
    )
    .all(...params);

  const templates = db
    .prepare(
      `SELECT f.id, f.original_name, f.size_bytes, f.uploaded_at, f.location_id,
              l.name as location_name, u.full_name as uploaded_by_name
       FROM files f
       LEFT JOIN locations l ON l.id = f.location_id
       LEFT JOIN users u ON u.id = f.uploaded_by
       WHERE f.module = 'iocl_template' AND f.is_deleted = 0
       ORDER BY f.uploaded_at DESC`
    )
    .all();

  res.json({ submissions, templates });
});

payrollIoclRouter.post(
  '/iocl-forms/templates',
  requireAuth,
  requireRole('admin'),
  memoryUpload.single('file'),
  (req: AuthedRequest, res) => {
    if (!req.file) {
      res.status(400).json({ error: 'Please upload an approved IOCL template file (PDF, Excel, Word, or CSV)' });
      return;
    }
    const locationId = req.body?.location_id ? Number(req.body.location_id) : null;
    try {
      const saved = savePrivateFile({
        file: req.file,
        module: 'iocl_template',
        uploadedBy: req.user!.id,
        locationId,
      });
      logActivity(
        req.user,
        'IOCL_TEMPLATE_UPLOADED',
        'IOCL Forms',
        saved.id,
        `Uploaded approved IOCL template: ${saved.original_name}`
      );
      res.status(201).json({ file: saved });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to upload template' });
    }
  }
);

payrollIoclRouter.post('/iocl-forms/confirm', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const { form_type, location_id, contract_id = null, period_month, template_file_id = null, remarks = '' } = req.body ?? {};
  const formType = String(form_type || '') as IoclFormType;

  if (!VALID_IOCL_FORMS.includes(formType) || !location_id || !/^\d{4}-\d{2}$/.test(String(period_month || ''))) {
    res.status(400).json({ error: 'Valid form_type, location_id, and YYYY-MM period_month are required' });
    return;
  }

  const preview = buildIoclFormData({
    formType,
    locationId: Number(location_id),
    contractId: contract_id ? Number(contract_id) : null,
    periodMonth: String(period_month),
  });

  // Strict governance rule: no statutory form may be marked Confirmed without validated supporting records
  if (!preview.validationPassed) {
    const failedLabels = preview.checks
      .filter((c) => c.blocking && !c.passed)
      .map((c) => c.label)
      .join('; ');
    res.status(400).json({
      error: `Cannot confirm ${formType}: required supporting records are incomplete (${failedLabels}).`,
    });
    return;
  }

  const summaryText = preview.checks.map((c) => `${c.label}: ${c.passed ? 'OK' : 'WARN'}`).join(' | ');
  const workerCount = preview.rows.length;
  const totalWages = Number(preview.payrollRun?.total_gross || 0);
  const info = db
    .prepare(
      `INSERT INTO iocl_form_submissions (
        form_type, location_id, contract_id, period_month, status, validation_passed,
        validation_summary, template_file_id, worker_count, total_wages, confirmed_by, confirmed_at, remarks, created_by
      ) VALUES (?, ?, ?, ?, 'Confirmed', 1, ?, ?, ?, ?, ?, datetime('now'), ?, ?)`
    )
    .run(
      formType,
      Number(location_id),
      contract_id ? Number(contract_id) : null,
      String(period_month),
      summaryText,
      template_file_id ? String(template_file_id) : null,
      workerCount,
      totalWages,
      req.user!.id,
      String(remarks).trim(),
      req.user!.id
    );

  checkpointDatabase();

  logActivity(
    req.user,
    'IOCL_FORM_CONFIRMED',
    'IOCL Forms',
    info.lastInsertRowid,
    `Admin confirmed ${formType} for ${preview.location?.name || location_id} (${period_month}) with ${preview.rows.length} validated rows`
  );
  res.status(201).json({ id: info.lastInsertRowid, status: 'Confirmed' });
});
