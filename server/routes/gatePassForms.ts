import fs from 'fs';
import { Router } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  canAccessWorkerRow,
  isSupervisorUser,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
  type AuthUser,
} from '../auth.ts';
import { decryptBankSecret, encryptBankSecret } from '../bankCrypto.ts';
import {
  memoryUpload,
  resolveAuthorizedFile,
  savePrivateFile,
  softDeletePrivateFile,
} from '../fileStorage.ts';
import {
  calculateAgeFromDob,
  computeMissingRequiredFields,
  createEmptyGatePassData,
  generateIoclGatePassPdfBuffer,
  type GatePassFormData,
  type GatePassFullPayload,
  type GatePassSensitivePii,
  type ReferencePerson,
  type ResidenceHistoryEntry,
} from '../gatePassPdfGenerator.ts';

export const gatePassFormsRouter = Router();

const ALLOWED_STATUSES = ['Draft', 'Ready for Review', 'Submitted', 'Approved', 'Rejected'] as const;
type GatePassStatus = (typeof ALLOWED_STATUSES)[number];

const ALLOWED_CATEGORIES = ['General', 'TT Crew', 'Security Guard'] as const;
type GatePassCategory = (typeof ALLOWED_CATEGORIES)[number];

interface WorkerDbRow {
  id: number;
  staff_code: string;
  name: string;
  father_name: string;
  date_of_birth: string;
  mobile: string;
  address: string;
  location_id: number | null;
  contract_id: number | null;
  work_type: string;
  designation: string;
  aadhaar_masked: string;
  pan_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  bank_name: string;
  uan_number: string;
  esic_ip_number: string;
  gate_pass_number: string;
  gate_pass_expiry: string;
  photo_file_id: string | null;
  is_deleted: number;
}

interface GatePassFormDbRow {
  id: number;
  worker_id: number;
  application_code: string;
  version_number: number;
  parent_form_id: number | null;
  location_id: number | null;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  refinery_unit: string;
  category_type: GatePassCategory;
  status: GatePassStatus;
  status_remarks: string;
  form_data_json: string;
  sensitive_pii_enc: string;
  photo_file_id: string | null;
  pdf_file_id: string | null;
  worker_document_id: number | null;
  pdf_generated_at: string | null;
  missing_fields_json: string;
  created_by: number | null;
  created_by_name: string;
  created_at: string;
  updated_by: number | null;
  updated_by_name: string;
  updated_at: string;
  reviewed_by: number | null;
  reviewed_by_name: string;
  reviewed_at: string | null;
  approved_by: number | null;
  approved_by_name: string;
  approved_at: string | null;
  is_deleted: number;
}

function cleanStr(val: unknown, maxLen = 300): string {
  return String(val ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function canUseGatePassModule(user: AuthUser): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'manager' && !isSupervisorUser(user)) return true;
  return false;
}

function loadAuthorizedWorker(
  workerId: number,
  user: AuthUser
): { worker: WorkerDbRow } | { error: string; status: number } {
  if (!canUseGatePassModule(user)) {
    return {
      error: 'Access denied: Gate Pass / Character Verification forms containing Aadhaar, PAN, and bank details are restricted to Admin and authorized HR/Managers.',
      status: 403,
    };
  }
  if (!Number.isInteger(workerId) || workerId <= 0) {
    return { error: 'Invalid worker ID', status: 400 };
  }
  const worker = db
    .prepare(
      `SELECT id, staff_code, name, father_name, date_of_birth, mobile, address,
              location_id, contract_id, work_type, designation,
              aadhaar_masked, pan_number, bank_account_number, bank_ifsc, bank_name,
              uan_number, esic_ip_number, gate_pass_number, gate_pass_expiry,
              photo_file_id, is_deleted
       FROM workers WHERE id = ? AND is_deleted = 0`
    )
    .get(workerId) as WorkerDbRow | undefined;

  if (!worker) {
    return { error: 'Worker record not found', status: 404 };
  }

  if (user.role !== 'admin' && !canAccessWorkerRow(user, worker)) {
    return {
      error: 'Access denied: You can only manage Gate Pass forms for workers in your assigned Work Orders.',
      status: 403,
    };
  }

  return { worker };
}

function sanitizePayload(raw: Record<string, unknown>): {
  formData: GatePassFormData;
  pii: GatePassSensitivePii;
  full: GatePassFullPayload;
  category: GatePassCategory;
} {
  const base = createEmptyGatePassData();
  const catRaw = cleanStr(raw.category_type, 30);
  const category: GatePassCategory =
    catRaw === 'TT Crew' || catRaw === 'Security Guard' ? catRaw : 'General';

  const rawRes = Array.isArray(raw.residence_history) ? raw.residence_history : [];
  const residence_history: ResidenceHistoryEntry[] = [0, 1, 2].map((i) => {
    const item = (rawRes[i] && typeof rawRes[i] === 'object' ? rawRes[i] : {}) as Record<string, unknown>;
    return {
      from_date: cleanStr(item.from_date, 20),
      to_date: cleanStr(item.to_date, 20),
      address: cleanStr(item.address, 240),
      police_station_district: cleanStr(item.police_station_district, 140),
    };
  });

  const rawRefs = Array.isArray(raw.references) ? raw.references : [];
  const parseRef = (idx: number): ReferencePerson => {
    const item = (rawRefs[idx] && typeof rawRefs[idx] === 'object' ? rawRefs[idx] : {}) as Record<string, unknown>;
    return {
      name: cleanStr(item.name, 120),
      address: cleanStr(item.address, 240),
      mobile: cleanStr(item.mobile, 30),
    };
  };

  const arrestRaw = cleanStr(raw.arrest_prosecution_flag, 10);
  const arrest_prosecution_flag: 'No' | 'Yes' | '' =
    arrestRaw === 'Yes' ? 'Yes' : arrestRaw === 'No' ? 'No' : '';

  const esmRaw = cleanStr(raw.sg_esm_status, 20);
  const sg_esm_status: '' | 'ESM' | 'Non-ESM' =
    esmRaw === 'ESM' ? 'ESM' : esmRaw === 'Non-ESM' ? 'Non-ESM' : '';

  const dob = cleanStr(raw.date_of_birth, 20);
  const ageVal = cleanStr(raw.age, 10) || calculateAgeFromDob(dob);

  const formData: GatePassFormData = {
    refinery_unit: cleanStr(raw.refinery_unit, 120) || base.refinery_unit,
    category_type: category,
    application_date: cleanStr(raw.application_date, 20) || base.application_date,
    location_name: cleanStr(raw.location_name, 140),
    work_order_number: cleanStr(raw.work_order_number, 120),

    full_name: cleanStr(raw.full_name, 140),
    father_name: cleanStr(raw.father_name, 140),
    date_of_birth: dob,
    age: ageVal,
    blood_group: cleanStr(raw.blood_group, 20),
    identification_mark: cleanStr(raw.identification_mark, 160),

    present_address: cleanStr(raw.present_address, 320),
    present_period_of_stay: cleanStr(raw.present_period_of_stay, 80),
    village_town: cleanStr(raw.village_town, 100),
    post_office: cleanStr(raw.post_office, 100),
    police_station: cleanStr(raw.police_station, 100),
    district: cleanStr(raw.district, 100),
    pin_code: cleanStr(raw.pin_code, 12),
    state: cleanStr(raw.state, 80),
    mobile_number: cleanStr(raw.mobile_number, 30),

    past_address: cleanStr(raw.past_address, 320),
    past_period_of_stay: cleanStr(raw.past_period_of_stay, 80),
    past_village_town: cleanStr(raw.past_village_town, 100),
    past_post_office: cleanStr(raw.past_post_office, 100),
    past_police_station: cleanStr(raw.past_police_station, 100),
    past_district: cleanStr(raw.past_district, 100),
    past_pin_code: cleanStr(raw.past_pin_code, 12),
    past_state: cleanStr(raw.past_state, 80),
    past_mobile_number: cleanStr(raw.past_mobile_number, 30),

    permanent_address: cleanStr(raw.permanent_address, 320),
    perm_village_town: cleanStr(raw.perm_village_town, 100),
    perm_post_office: cleanStr(raw.perm_post_office, 100),
    perm_police_station: cleanStr(raw.perm_police_station, 100),
    perm_district_pin: cleanStr(raw.perm_district_pin, 120),
    perm_state: cleanStr(raw.perm_state, 80),

    id_proof_type: cleanStr(raw.id_proof_type, 60) || 'Aadhaar Card',
    other_govt_id_number: cleanStr(raw.other_govt_id_number, 80),
    place_of_birth: cleanStr(raw.place_of_birth, 140),
    previous_contract_employment: cleanStr(raw.previous_contract_employment, 320),

    residence_history,
    arrest_prosecution_flag,
    arrest_prosecution_details: cleanStr(raw.arrest_prosecution_details, 320),
    references: [parseRef(0), parseRef(1)],

    uan_number: cleanStr(raw.uan_number, 40),
    previous_pf_number: cleanStr(raw.previous_pf_number, 60),
    bank_name: cleanStr(raw.bank_name, 120),
    bank_branch: cleanStr(raw.bank_branch, 120),
    previous_pass_reference: cleanStr(raw.previous_pass_reference, 140),

    tt_driving_licence_no: cleanStr(raw.tt_driving_licence_no, 60),
    tt_dl_validity: cleanStr(raw.tt_dl_validity, 20),
    tt_issuing_authority: cleanStr(raw.tt_issuing_authority, 120),
    tt_vehicle_reg_no: cleanStr(raw.tt_vehicle_reg_no, 40).toUpperCase(),

    sg_esm_status,
    sg_service_book_ref: cleanStr(raw.sg_service_book_ref, 100),
    sg_rank_unit: cleanStr(raw.sg_rank_unit, 120),

    declaration_place: cleanStr(raw.declaration_place, 80),
    declaration_date: cleanStr(raw.declaration_date, 20),

    contractor_name: cleanStr(raw.contractor_name, 160),
    contractor_father_name: cleanStr(raw.contractor_father_name, 140),
    contractor_mobile: cleanStr(raw.contractor_mobile, 30),
    contractor_address: cleanStr(raw.contractor_address, 320),
    work_order_date: cleanStr(raw.work_order_date, 20),
    name_of_work: cleanStr(raw.name_of_work, 260),
    work_order_completion_date: cleanStr(raw.work_order_completion_date, 20),
    contractor_pf_code: cleanStr(raw.contractor_pf_code, 80),
    contractor_esi_code: cleanStr(raw.contractor_esi_code, 80),
  };

  const pii: GatePassSensitivePii = {
    aadhaar_number: cleanStr(raw.aadhaar_number, 32),
    pan_number: cleanStr(raw.pan_number, 20).toUpperCase(),
    bank_account_number: cleanStr(raw.bank_account_number, 32),
    bank_ifsc: cleanStr(raw.bank_ifsc, 20).toUpperCase(),
    contractor_pan: cleanStr(raw.contractor_pan, 20).toUpperCase(),
    contractor_aadhaar: cleanStr(raw.contractor_aadhaar, 32),
  };

  return {
    formData,
    pii,
    full: { ...formData, ...pii },
    category,
  };
}

function hydrateFormRow(row: GatePassFormDbRow) {
  let formData = createEmptyGatePassData();
  try {
    const parsed = JSON.parse(row.form_data_json || '{}') as Partial<GatePassFormData>;
    formData = { ...formData, ...parsed };
  } catch {
    // keep defaults
  }

  if (row.sensitive_pii_enc) {
    try {
      const dec = decryptBankSecret(row.sensitive_pii_enc);
      if (dec) {
        const pii = JSON.parse(dec) as Partial<GatePassSensitivePii>;
        formData = { ...formData, ...pii };
      }
    } catch {
      // leave blank if unreadable
    }
  }

  let missingFields = [];
  try {
    missingFields = JSON.parse(row.missing_fields_json || '[]');
  } catch {
    missingFields = computeMissingRequiredFields(formData, Boolean(row.photo_file_id));
  }

  return {
    id: row.id,
    worker_id: row.worker_id,
    application_code: row.application_code,
    version_number: row.version_number,
    parent_form_id: row.parent_form_id,
    location_id: row.location_id,
    location_name: row.location_name,
    contract_id: row.contract_id,
    work_order_number: row.work_order_number,
    refinery_unit: row.refinery_unit,
    category_type: row.category_type,
    status: row.status,
    status_remarks: row.status_remarks,
    photo_file_id: row.photo_file_id,
    pdf_file_id: row.pdf_file_id,
    worker_document_id: row.worker_document_id,
    pdf_generated_at: row.pdf_generated_at,
    missing_fields: missingFields,
    form_data: formData,
    created_by: row.created_by,
    created_by_name: row.created_by_name,
    created_at: row.created_at,
    updated_by: row.updated_by,
    updated_by_name: row.updated_by_name,
    updated_at: row.updated_at,
    reviewed_by: row.reviewed_by,
    reviewed_by_name: row.reviewed_by_name,
    reviewed_at: row.reviewed_at,
    approved_by: row.approved_by,
    approved_by_name: row.approved_by_name,
    approved_at: row.approved_at,
  };
}

function writeGatePassAudit(params: {
  formId: number;
  workerId: number;
  versionNumber: number;
  action:
    | 'CREATED'
    | 'UPDATED'
    | 'PHOTO_UPLOADED'
    | 'PDF_GENERATED'
    | 'STATUS_CHANGED'
    | 'NEW_VERSION'
    | 'REMOVED'
    | 'CONTRACTOR_DEFAULTS_UPDATED';
  oldStatus?: string;
  newStatus?: string;
  details: string;
  user: AuthUser;
}) {
  db.prepare(
    `INSERT INTO gate_pass_form_audit
      (form_id, worker_id, version_number, action, old_status, new_status, details, changed_by, changed_by_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    params.formId,
    params.workerId,
    params.versionNumber,
    params.action,
    params.oldStatus || '',
    params.newStatus || '',
    params.details.slice(0, 400),
    params.user.id,
    params.user.full_name || params.user.email
  );
}

function readContractorDefaults() {
  const row = db
    .prepare(`SELECT * FROM contractor_gate_pass_defaults WHERE id = 1`)
    .get() as
    | {
        contractor_name: string;
        contractor_father_name: string;
        contractor_mobile: string;
        contractor_address: string;
        contractor_pf_code: string;
        contractor_esi_code: string;
        contractor_sensitive_enc: string;
        updated_at: string;
      }
    | undefined;

  const statutory = db
    .prepare(
      `SELECT company_name, company_address, contractor_pf_code, contractor_esic_code
       FROM statutory_configs
       ORDER BY CASE WHEN location_id IS NULL THEN 0 ELSE 1 END, id ASC
       LIMIT 1`
    )
    .get() as
    | {
        company_name: string;
        company_address: string;
        contractor_pf_code: string;
        contractor_esic_code: string;
      }
    | undefined;

  let contractor_pan = '';
  let contractor_aadhaar = '';
  if (row?.contractor_sensitive_enc) {
    try {
      const dec = decryptBankSecret(row.contractor_sensitive_enc);
      if (dec) {
        const parsed = JSON.parse(dec) as { contractor_pan?: string; contractor_aadhaar?: string };
        contractor_pan = String(parsed.contractor_pan || '');
        contractor_aadhaar = String(parsed.contractor_aadhaar || '');
      }
    } catch {
      // ignore
    }
  }

  return {
    contractor_name:
      (row?.contractor_name || '').trim() ||
      (statutory?.company_name || '').trim() ||
      'M/s Gulshan Kumar',
    contractor_father_name: (row?.contractor_father_name || '').trim(),
    contractor_mobile: (row?.contractor_mobile || '').trim(),
    contractor_address:
      (row?.contractor_address || '').trim() || (statutory?.company_address || '').trim(),
    contractor_pf_code:
      (row?.contractor_pf_code || '').trim() || (statutory?.contractor_pf_code || '').trim(),
    contractor_esi_code:
      (row?.contractor_esi_code || '').trim() || (statutory?.contractor_esic_code || '').trim(),
    contractor_pan,
    contractor_aadhaar,
    updated_at: row?.updated_at || '',
  };
}

// =========================================================================
// 1. CONTRACTOR DEFAULTS (GET for authorized users, PUT Admin-only)
// =========================================================================
gatePassFormsRouter.get('/gate-pass-forms/contractor-defaults', requireAuth, (req: AuthedRequest, res) => {
  if (!canUseGatePassModule(req.user!)) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  res.json({ defaults: readContractorDefaults() });
});

gatePassFormsRouter.put(
  '/gate-pass-forms/contractor-defaults',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const contractor_name = cleanStr(body.contractor_name, 160) || 'M/s Gulshan Kumar';
    const contractor_father_name = cleanStr(body.contractor_father_name, 140);
    const contractor_mobile = cleanStr(body.contractor_mobile, 30);
    const contractor_address = cleanStr(body.contractor_address, 320);
    const contractor_pf_code = cleanStr(body.contractor_pf_code, 80);
    const contractor_esi_code = cleanStr(body.contractor_esi_code, 80);
    const contractor_pan = cleanStr(body.contractor_pan, 20).toUpperCase();
    const contractor_aadhaar = cleanStr(body.contractor_aadhaar, 32);

    const enc = encryptBankSecret(JSON.stringify({ contractor_pan, contractor_aadhaar }));

    db.prepare(
      `INSERT INTO contractor_gate_pass_defaults
        (id, contractor_name, contractor_father_name, contractor_mobile, contractor_address, contractor_pf_code, contractor_esi_code, contractor_sensitive_enc, updated_by, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         contractor_name = excluded.contractor_name,
         contractor_father_name = excluded.contractor_father_name,
         contractor_mobile = excluded.contractor_mobile,
         contractor_address = excluded.contractor_address,
         contractor_pf_code = excluded.contractor_pf_code,
         contractor_esi_code = excluded.contractor_esi_code,
         contractor_sensitive_enc = excluded.contractor_sensitive_enc,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    ).run(
      contractor_name,
      contractor_father_name,
      contractor_mobile,
      contractor_address,
      contractor_pf_code,
      contractor_esi_code,
      enc,
      req.user!.id
    );

    writeGatePassAudit({
      formId: 0,
      workerId: 0,
      versionNumber: 0,
      action: 'CONTRACTOR_DEFAULTS_UPDATED',
      details: `Updated contractor Gate Pass default profile (${contractor_name})`,
      user: req.user!,
    });
    logActivity(
      req.user!,
      'GATE_PASS_CONTRACTOR_DEFAULTS',
      'Gate Pass',
      '1',
      `Updated contractor default details for IOCL Gate Pass forms (${contractor_name})`
    );
    checkpointDatabase();
    res.json({ ok: true, defaults: readContractorDefaults() });
  }
);

// =========================================================================
// 2. WORKER PREFILL + LIST FORMS + AUDIT TRAIL
// =========================================================================
gatePassFormsRouter.get('/workers/:workerId/gate-pass-forms', requireAuth, (req: AuthedRequest, res) => {
  const workerId = Number(req.params.workerId);
  const auth = loadAuthorizedWorker(workerId, req.user!);
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }
  const { worker } = auth;

  // Build non-invented prefill from actual DB records only
  const prefill = createEmptyGatePassData();
  prefill.full_name = cleanStr(worker.name, 140);
  prefill.father_name = cleanStr(worker.father_name, 140);
  prefill.date_of_birth = cleanStr(worker.date_of_birth, 20);
  prefill.age = calculateAgeFromDob(worker.date_of_birth);
  prefill.mobile_number = cleanStr(worker.mobile, 30);
  prefill.present_address = cleanStr(worker.address, 320);
  prefill.pan_number = cleanStr(worker.pan_number, 20).toUpperCase();
  prefill.uan_number = cleanStr(worker.uan_number, 40);
  if (worker.gate_pass_number) {
    prefill.previous_pass_reference = worker.gate_pass_expiry
      ? `${worker.gate_pass_number} (Valid Upto: ${worker.gate_pass_expiry})`
      : worker.gate_pass_number;
  }

  // Only prefill Aadhaar if non-masked digits exist; never invent digits for masked XXXX values
  if (worker.aadhaar_masked && !/[xX*]/.test(worker.aadhaar_masked)) {
    prefill.aadhaar_number = worker.aadhaar_masked;
  }

  // Bank account prefill from encrypted worker_bank_accounts (fallback to worker table if non-masked)
  const bankRow = db
    .prepare(
      `SELECT bank_name, branch_name, account_number_enc, ifsc_code
       FROM worker_bank_accounts
       WHERE worker_id = ? AND is_deleted = 0
       ORDER BY id DESC LIMIT 1`
    )
    .get(worker.id) as
    | { bank_name: string; branch_name: string; account_number_enc: string; ifsc_code: string }
    | undefined;

  if (bankRow) {
    prefill.bank_name = cleanStr(bankRow.bank_name, 120);
    prefill.bank_branch = cleanStr(bankRow.branch_name, 120);
    prefill.bank_ifsc = cleanStr(bankRow.ifsc_code, 20).toUpperCase();
    const decryptedAcct = decryptBankSecret(bankRow.account_number_enc);
    if (decryptedAcct) {
      prefill.bank_account_number = decryptedAcct;
    }
  } else {
    prefill.bank_name = cleanStr(worker.bank_name, 120);
    prefill.bank_ifsc = cleanStr(worker.bank_ifsc, 20).toUpperCase();
    if (worker.bank_account_number && !/[xX*]/.test(worker.bank_account_number)) {
      prefill.bank_account_number = cleanStr(worker.bank_account_number, 32);
    }
  }

  // Location & Work Order prefill
  if (worker.location_id) {
    const loc = db
      .prepare(`SELECT id, name FROM locations WHERE id = ? AND is_deleted = 0`)
      .get(worker.location_id) as { id: number; name: string } | undefined;
    if (loc) prefill.location_name = loc.name;
  }
  if (worker.contract_id) {
    const contract = db
      .prepare(
        `SELECT id, work_order_number, description, start_date, end_date, location_id
         FROM contracts WHERE id = ? AND is_deleted = 0`
      )
      .get(worker.contract_id) as
      | {
          id: number;
          work_order_number: string;
          description: string;
          start_date: string;
          end_date: string;
          location_id: number | null;
        }
      | undefined;
    if (contract) {
      prefill.work_order_number = cleanStr(contract.work_order_number, 120);
      prefill.work_order_date = cleanStr(contract.start_date, 20);
      prefill.work_order_completion_date = cleanStr(contract.end_date, 20);
      prefill.name_of_work = cleanStr(contract.description, 260);
    }
  }

  // Contractor defaults prefill
  const cDef = readContractorDefaults();
  prefill.contractor_name = cDef.contractor_name;
  prefill.contractor_father_name = cDef.contractor_father_name;
  prefill.contractor_mobile = cDef.contractor_mobile;
  prefill.contractor_address = cDef.contractor_address;
  prefill.contractor_pf_code = cDef.contractor_pf_code;
  prefill.contractor_esi_code = cDef.contractor_esi_code;
  prefill.contractor_pan = cDef.contractor_pan;
  prefill.contractor_aadhaar = cDef.contractor_aadhaar;

  // Existing saved forms for this worker
  const rows = db
    .prepare(
      `SELECT * FROM gate_pass_forms
       WHERE worker_id = ? AND is_deleted = 0
       ORDER BY version_number DESC, id DESC`
    )
    .all(worker.id) as GatePassFormDbRow[];

  const audit = db
    .prepare(
      `SELECT id, form_id, version_number, action, old_status, new_status, details, changed_by_name, changed_at
       FROM gate_pass_form_audit
       WHERE worker_id = ?
       ORDER BY id DESC LIMIT 60`
    )
    .all(worker.id);

  const supporting_docs = db
    .prepare(
      `SELECT wd.id, wd.document_type, wd.document_number, wd.file_id,
              f.original_name, f.mime_type, f.size_bytes,
              wd.upload_date, wd.expiry_date, wd.verification_status, wd.remarks
       FROM worker_documents wd
       LEFT JOIN files f ON f.id = wd.file_id
       WHERE wd.worker_id = ? AND wd.is_deleted = 0
       ORDER BY wd.id DESC`
    )
    .all(worker.id);

  // Available locations & contracts for dropdowns
  const locations = db
    .prepare(`SELECT id, name FROM locations WHERE is_deleted = 0 ORDER BY name ASC`)
    .all();
  const contracts = db
    .prepare(
      `SELECT id, location_id, work_order_number, client_name, description, start_date, end_date, status
       FROM contracts WHERE is_deleted = 0 ORDER BY id DESC`
    )
    .all();

  res.json({
    worker: {
      id: worker.id,
      staff_code: worker.staff_code,
      name: worker.name,
      location_id: worker.location_id,
      contract_id: worker.contract_id,
      photo_file_id: worker.photo_file_id,
      aadhaar_masked: worker.aadhaar_masked,
    },
    prefill,
    forms: rows.map(hydrateFormRow),
    supporting_docs,
    audit,
    locations,
    contracts,
    can_approve: req.user!.role === 'admin',
    can_delete: req.user!.role === 'admin',
  });
});

// =========================================================================
// 2B. LIVE 2-PAGE A4 PDF PREVIEW (NO DB WRITE / NO DUPLICATE FILE)
// =========================================================================
gatePassFormsRouter.post(
  '/workers/:workerId/gate-pass-forms/preview-pdf',
  requireAuth,
  async (req: AuthedRequest, res) => {
    const workerId = Number(req.params.workerId);
    const auth = loadAuthorizedWorker(workerId, req.user!);
    if ('error' in auth) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const { worker } = auth;
    const body = (req.body || {}) as Record<string, unknown>;
    const rawForm = (body.form_data && typeof body.form_data === 'object' ? body.form_data : body) as Record<
      string,
      unknown
    >;
    const { full } = sanitizePayload(rawForm);

    const photoFileId =
      typeof body.photo_file_id === 'string' && body.photo_file_id.trim()
        ? body.photo_file_id.trim()
        : worker.photo_file_id || null;

    let photoBuffer: Buffer | null = null;
    let photoMimeType: string | null = null;
    if (photoFileId) {
      const photoLookup = resolveAuthorizedFile(photoFileId, req.user!, false);
      if (!('error' in photoLookup)) {
        try {
          photoBuffer = fs.readFileSync(photoLookup.diskPath);
          photoMimeType = photoLookup.record.mime_type;
        } catch {
          photoBuffer = null;
        }
      }
    }

    const applicationCode =
      cleanStr(body.application_code, 40) || `GP-${(worker.staff_code || `W${worker.id}`).replace(/[^A-Za-z0-9-]/g, '')}-PREVIEW`;
    const versionNumber = Number(body.version_number) > 0 ? Number(body.version_number) : 1;

    try {
      const pdfBuffer = await generateIoclGatePassPdfBuffer({
        data: full,
        applicationCode,
        versionNumber,
        workerStaffCode: worker.staff_code || `W-${worker.id}`,
        photoBuffer,
        photoMimeType,
      });

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="IOCL_GatePass_Preview_${applicationCode}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(pdfBuffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to render live IOCL Gate Pass PDF preview',
      });
    }
  }
);

// =========================================================================
// 2C. UPLOAD SUPPORTING GATE PASS DOCUMENT (WITH DUPLICATE PREVENTION)
// =========================================================================
const ALLOWED_SUPPORTING_DOC_TYPES = new Set([
  'Aadhaar',
  'PAN',
  'Bank Passbook',
  'Cancelled Cheque',
  'Photograph',
  'Police Verification',
  'Medical Certificate',
  'Gate Pass',
  'UAN Card',
  'ESIC Card',
  'PMJJBY Enrolment',
  'PMSBY Enrolment',
  'Other',
]);

function normalizeSupportingDocType(raw: string): { docType: string; labelNote: string } {
  const cleaned = cleanStr(raw, 80);
  if (ALLOWED_SUPPORTING_DOC_TYPES.has(cleaned)) {
    return { docType: cleaned, labelNote: '' };
  }
  const lower = cleaned.toLowerCase();
  if (lower.includes('aadhaar') || lower.includes('aadhar')) return { docType: 'Aadhaar', labelNote: '' };
  if (lower === 'pan card' || lower.startsWith('pan ')) return { docType: 'PAN', labelNote: '' };
  if (lower.includes('police')) return { docType: 'Police Verification', labelNote: '' };
  if (lower.includes('medical')) return { docType: 'Medical Certificate', labelNote: '' };
  if (lower.includes('passbook')) return { docType: 'Bank Passbook', labelNote: '' };
  if (lower.includes('cheque')) return { docType: 'Cancelled Cheque', labelNote: '' };
  if (lower.includes('uan')) return { docType: 'UAN Card', labelNote: '' };
  if (lower.includes('esic') || lower.includes('esi ')) return { docType: 'ESIC Card', labelNote: '' };
  if (lower.includes('gate pass')) return { docType: 'Gate Pass', labelNote: '' };
  return { docType: 'Other', labelNote: cleaned && cleaned !== 'Other' ? `[${cleaned}] ` : '' };
}

gatePassFormsRouter.post(
  '/workers/:workerId/gate-pass-forms/supporting-docs',
  requireAuth,
  memoryUpload.single('file'),
  (req: AuthedRequest, res) => {
    const workerId = Number(req.params.workerId);
    const auth = loadAuthorizedWorker(workerId, req.user!);
    if ('error' in auth) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const { worker } = auth;

    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ error: 'Please select a PDF, JPG, or PNG supporting document to upload.' });
      return;
    }
    if (file.buffer.length > 10 * 1024 * 1024) {
      res.status(400).json({ error: 'Supporting document size must be under 10 MB.' });
      return;
    }

    const buf = file.buffer;
    const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
    const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isPdf && !isJpg && !isPng) {
      res.status(400).json({ error: 'Only valid PDF, JPG, or PNG files are allowed as supporting documents.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const { docType, labelNote } = normalizeSupportingDocType(String(body.document_type || ''));
    const docNumber = cleanStr(body.document_number, 80);
    const expiryDate = cleanStr(body.expiry_date, 20);
    const remarks = `${labelNote}${cleanStr(body.remarks, 200) || 'Uploaded via IOCL Gate Pass section'}`.trim();
    const contractId = body.contract_id ? Number(body.contract_id) : worker.contract_id;
    const locationId = body.location_id ? Number(body.location_id) : worker.location_id;

    // Duplicate check: same worker + document_type + original filename + file size
    const duplicate = db
      .prepare(
        `SELECT wd.id, wd.document_type, f.original_name
         FROM worker_documents wd
         INNER JOIN files f ON f.id = wd.file_id
         WHERE wd.worker_id = ? AND wd.is_deleted = 0
           AND wd.document_type = ? AND LOWER(f.original_name) = LOWER(?) AND f.size_bytes = ?
         LIMIT 1`
      )
      .get(worker.id, docType, file.originalname, file.size) as
      | { id: number; document_type: string; original_name: string }
      | undefined;

    if (duplicate) {
      res.status(409).json({
        error: `Duplicate document prevented: "${duplicate.original_name}" (${duplicate.document_type}) is already attached to this worker.`,
      });
      return;
    }

    const savedFile = savePrivateFile({
      file,
      module: 'worker_document',
      uploadedBy: req.user!.id,
      workerId: worker.id,
      locationId: locationId || null,
      contractId: contractId || null,
    });

    const today = new Date().toISOString().slice(0, 10);
    let ins: { lastInsertRowid: number | bigint };
    try {
      ins = db
        .prepare(
          `INSERT INTO worker_documents
            (worker_id, document_type, document_number, file_id, upload_date, expiry_date, verification_status, remarks, uploaded_by, is_deleted)
           VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?, 0)`
        )
        .run(
          worker.id,
          docType,
          docNumber,
          savedFile.id,
          today,
          expiryDate,
          remarks,
          req.user!.id
        );
    } catch (err) {
      softDeletePrivateFile({
        fileId: savedFile.id,
        user: req.user!,
        reason: 'Rollback after worker_documents insert failure',
      });
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to record supporting document',
      });
      return;
    }

    writeGatePassAudit({
      formId: 0,
      workerId: worker.id,
      versionNumber: 0,
      action: 'UPDATED',
      details: `Uploaded supporting document: ${docType} (${savedFile.original_name})`,
      user: req.user!,
    });
    logActivity(
      req.user!,
      'GATE_PASS_SUPPORTING_DOC_UPLOADED',
      'Gate Pass',
      String(ins.lastInsertRowid),
      `Uploaded ${docType} (${savedFile.original_name}) for worker ${worker.name}`
    );
    checkpointDatabase();

    const supporting_docs = db
      .prepare(
        `SELECT wd.id, wd.document_type, wd.document_number, wd.file_id,
                f.original_name, f.mime_type, f.size_bytes,
                wd.upload_date, wd.expiry_date, wd.verification_status, wd.remarks
         FROM worker_documents wd
         LEFT JOIN files f ON f.id = wd.file_id
         WHERE wd.worker_id = ? AND wd.is_deleted = 0
         ORDER BY wd.id DESC`
      )
      .all(worker.id);

    res.status(201).json({
      ok: true,
      document_id: Number(ins.lastInsertRowid),
      file_id: savedFile.id,
      supporting_docs,
    });
  }
);

// =========================================================================
// 3. CREATE NEW DRAFT FORM FOR WORKER
// =========================================================================
gatePassFormsRouter.post('/workers/:workerId/gate-pass-forms', requireAuth, (req: AuthedRequest, res) => {
  const workerId = Number(req.params.workerId);
  const auth = loadAuthorizedWorker(workerId, req.user!);
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }
  const { worker } = auth;
  const body = (req.body || {}) as Record<string, unknown>;
  const rawForm = (body.form_data && typeof body.form_data === 'object' ? body.form_data : body) as Record<
    string,
    unknown
  >;

  const { formData, pii, full, category } = sanitizePayload(rawForm);

  const locationId = body.location_id ? Number(body.location_id) : worker.location_id;
  const contractId = body.contract_id ? Number(body.contract_id) : worker.contract_id;
  const photoFileId =
    typeof body.photo_file_id === 'string' && body.photo_file_id.trim()
      ? body.photo_file_id.trim()
      : worker.photo_file_id || null;

  // Resolve location_name & work_order_number if IDs given and text blank
  let locationName = formData.location_name;
  if (locationId && !locationName) {
    const loc = db.prepare(`SELECT name FROM locations WHERE id = ?`).get(locationId) as { name: string } | undefined;
    if (loc) {
      locationName = loc.name;
      formData.location_name = loc.name;
      full.location_name = loc.name;
    }
  }
  let workOrderNumber = formData.work_order_number;
  if (contractId && !workOrderNumber) {
    const con = db.prepare(`SELECT work_order_number FROM contracts WHERE id = ?`).get(contractId) as
      | { work_order_number: string }
      | undefined;
    if (con) {
      workOrderNumber = con.work_order_number;
      formData.work_order_number = con.work_order_number;
      full.work_order_number = con.work_order_number;
    }
  }

  const maxVerRow = db
    .prepare(`SELECT COALESCE(MAX(version_number), 0) as mv FROM gate_pass_forms WHERE worker_id = ?`)
    .get(worker.id) as { mv: number };
  const nextVersion = Number(maxVerRow?.mv || 0) + 1;
  const codeBase = (worker.staff_code || `W${worker.id}`).replace(/[^A-Za-z0-9-]/g, '');
  const applicationCode = `GP-${codeBase}-V${nextVersion}`;

  const missing = computeMissingRequiredFields(full, Boolean(photoFileId));
  const piiEnc = encryptBankSecret(JSON.stringify(pii));
  const actorName = req.user!.full_name || req.user!.email;

  const info = db
    .prepare(
      `INSERT INTO gate_pass_forms
        (worker_id, application_code, version_number, location_id, location_name, contract_id, work_order_number,
         refinery_unit, category_type, status, form_data_json, sensitive_pii_enc, photo_file_id, missing_fields_json,
         created_by, created_by_name, updated_by, updated_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      worker.id,
      applicationCode,
      nextVersion,
      locationId || null,
      locationName,
      contractId || null,
      workOrderNumber,
      formData.refinery_unit,
      category,
      JSON.stringify(formData),
      piiEnc,
      photoFileId,
      JSON.stringify(missing),
      req.user!.id,
      actorName,
      req.user!.id,
      actorName
    );

  const formId = Number(info.lastInsertRowid);
  writeGatePassAudit({
    formId,
    workerId: worker.id,
    versionNumber: nextVersion,
    action: 'CREATED',
    newStatus: 'Draft',
    details: `Created Gate Pass draft ${applicationCode} (Category: ${category}, WO: ${workOrderNumber || 'Unassigned'})`,
    user: req.user!,
  });
  logActivity(
    req.user!,
    'GATE_PASS_DRAFT_CREATED',
    'Gate Pass',
    String(formId),
    `Created IOCL Gate Pass draft ${applicationCode} for worker ${worker.name} (${worker.staff_code || `W-${worker.id}`})`
  );
  checkpointDatabase();

  const saved = db.prepare(`SELECT * FROM gate_pass_forms WHERE id = ?`).get(formId) as GatePassFormDbRow;
  res.status(201).json({ form: hydrateFormRow(saved) });
});

// =========================================================================
// 4. UPDATE EXISTING GATE PASS FORM
// =========================================================================
gatePassFormsRouter.put('/gate-pass-forms/:formId', requireAuth, (req: AuthedRequest, res) => {
  const formId = Number(req.params.formId);
  if (!Number.isInteger(formId) || formId <= 0) {
    res.status(400).json({ error: 'Invalid form ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM gate_pass_forms WHERE id = ? AND is_deleted = 0`)
    .get(formId) as GatePassFormDbRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Gate Pass form not found' });
    return;
  }

  const auth = loadAuthorizedWorker(existing.worker_id, req.user!);
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  if ((existing.status === 'Approved' || existing.status === 'Submitted') && req.user!.role !== 'admin') {
    res.status(403).json({
      error: `This form is ${existing.status}. Only Admin can edit it directly, or create a new version instead.`,
    });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  const rawForm = (body.form_data && typeof body.form_data === 'object' ? body.form_data : body) as Record<
    string,
    unknown
  >;
  const { formData, pii, full, category } = sanitizePayload(rawForm);

  const locationId = body.location_id !== undefined ? (body.location_id ? Number(body.location_id) : null) : existing.location_id;
  const contractId = body.contract_id !== undefined ? (body.contract_id ? Number(body.contract_id) : null) : existing.contract_id;
  const photoFileId =
    body.photo_file_id !== undefined
      ? typeof body.photo_file_id === 'string' && body.photo_file_id.trim()
        ? body.photo_file_id.trim()
        : null
      : existing.photo_file_id;

  const missing = computeMissingRequiredFields(full, Boolean(photoFileId));
  const piiEnc = encryptBankSecret(JSON.stringify(pii));
  const actorName = req.user!.full_name || req.user!.email;

  db.prepare(
    `UPDATE gate_pass_forms
     SET location_id = ?, location_name = ?, contract_id = ?, work_order_number = ?,
         refinery_unit = ?, category_type = ?, form_data_json = ?, sensitive_pii_enc = ?,
         photo_file_id = ?, missing_fields_json = ?,
         updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    locationId,
    formData.location_name,
    contractId,
    formData.work_order_number,
    formData.refinery_unit,
    category,
    JSON.stringify(formData),
    piiEnc,
    photoFileId,
    JSON.stringify(missing),
    req.user!.id,
    actorName,
    formId
  );

  writeGatePassAudit({
    formId,
    workerId: existing.worker_id,
    versionNumber: existing.version_number,
    action: 'UPDATED',
    oldStatus: existing.status,
    newStatus: existing.status,
    details: `Updated ${existing.application_code} (Missing required fields: ${missing.length})`,
    user: req.user!,
  });
  checkpointDatabase();

  const updated = db.prepare(`SELECT * FROM gate_pass_forms WHERE id = ?`).get(formId) as GatePassFormDbRow;
  res.json({ form: hydrateFormRow(updated) });
});

// =========================================================================
// 5. UPLOAD RECENT COLOUR PASSPORT PHOTOGRAPH
// =========================================================================
gatePassFormsRouter.post(
  '/gate-pass-forms/:formId/photo',
  requireAuth,
  memoryUpload.single('photo'),
  (req: AuthedRequest, res) => {
    const formId = Number(req.params.formId);
    if (!Number.isInteger(formId) || formId <= 0) {
      res.status(400).json({ error: 'Invalid form ID' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM gate_pass_forms WHERE id = ? AND is_deleted = 0`)
      .get(formId) as GatePassFormDbRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Gate Pass form not found' });
      return;
    }

    const auth = loadAuthorizedWorker(existing.worker_id, req.user!);
    if ('error' in auth) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const file = req.file;
    if (!file || !file.buffer || file.buffer.length === 0) {
      res.status(400).json({ error: 'Please select a colour passport-size JPG or PNG photograph.' });
      return;
    }
    if (file.buffer.length > 5 * 1024 * 1024) {
      res.status(400).json({ error: 'Passport photograph must be under 5 MB.' });
      return;
    }

    // Strict magic-byte check for JPEG or PNG (for reliable PDF embedding)
    const isJpg = file.buffer.length >= 3 && file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff;
    const isPng =
      file.buffer.length >= 8 &&
      file.buffer[0] === 0x89 &&
      file.buffer[1] === 0x50 &&
      file.buffer[2] === 0x4e &&
      file.buffer[3] === 0x47;
    if (!isJpg && !isPng) {
      res.status(400).json({ error: 'Only valid JPG/JPEG or PNG photographs are supported for IOCL Gate Pass PDF embedding.' });
      return;
    }

    const savedFile = savePrivateFile({
      file,
      module: 'worker_document',
      uploadedBy: req.user!.id,
      workerId: existing.worker_id,
      locationId: existing.location_id,
      contractId: existing.contract_id,
      locationLabel: existing.location_name,
      workOrderNumber: existing.work_order_number,
    });

    const hydrated = hydrateFormRow(existing);
    const missing = computeMissingRequiredFields(hydrated.form_data, true);
    const actorName = req.user!.full_name || req.user!.email;

    db.prepare(
      `UPDATE gate_pass_forms
       SET photo_file_id = ?, missing_fields_json = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(savedFile.id, JSON.stringify(missing), req.user!.id, actorName, formId);

    writeGatePassAudit({
      formId,
      workerId: existing.worker_id,
      versionNumber: existing.version_number,
      action: 'PHOTO_UPLOADED',
      details: `Uploaded passport photograph for ${existing.application_code} (${savedFile.original_name})`,
      user: req.user!,
    });
    checkpointDatabase();

    const updated = db.prepare(`SELECT * FROM gate_pass_forms WHERE id = ?`).get(formId) as GatePassFormDbRow;
    res.json({ ok: true, photo_file_id: savedFile.id, form: hydrateFormRow(updated) });
  }
);

// =========================================================================
// 6. GENERATE 2-PAGE A4 IOCL GATE PASS PDF & SAVE TO WORKER PROFILE
// =========================================================================
gatePassFormsRouter.post('/gate-pass-forms/:formId/generate-pdf', requireAuth, async (req: AuthedRequest, res) => {
  const formId = Number(req.params.formId);
  if (!Number.isInteger(formId) || formId <= 0) {
    res.status(400).json({ error: 'Invalid form ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM gate_pass_forms WHERE id = ? AND is_deleted = 0`)
    .get(formId) as GatePassFormDbRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Gate Pass form not found' });
    return;
  }

  const auth = loadAuthorizedWorker(existing.worker_id, req.user!);
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }
  const { worker } = auth;

  const hydrated = hydrateFormRow(existing);
  const missing = computeMissingRequiredFields(hydrated.form_data, Boolean(existing.photo_file_id));
  const body = (req.body || {}) as { allow_incomplete?: boolean };

  if (missing.length > 0 && !body.allow_incomplete) {
    res.status(400).json({
      error: `${missing.length} required field(s) are still blank. Please complete them before final PDF generation, or choose "Generate Draft PDF with Blanks".`,
      missing_fields: missing,
    });
    return;
  }

  // Load passport photograph bytes if uploaded
  let photoBuffer: Buffer | null = null;
  let photoMimeType: string | null = null;
  if (existing.photo_file_id) {
    const photoLookup = resolveAuthorizedFile(existing.photo_file_id, req.user!, false);
    if (!('error' in photoLookup)) {
      try {
        photoBuffer = fs.readFileSync(photoLookup.diskPath);
        photoMimeType = photoLookup.record.mime_type;
      } catch {
        photoBuffer = null;
      }
    }
  }

  try {
    const pdfBuffer = await generateIoclGatePassPdfBuffer({
      data: hydrated.form_data,
      applicationCode: existing.application_code,
      versionNumber: existing.version_number,
      workerStaffCode: worker.staff_code || `W-${worker.id}`,
      photoBuffer,
      photoMimeType,
    });

    const safeWorkerSlug = (hydrated.form_data.full_name || worker.name || `worker_${worker.id}`)
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    const filename = `IOCL_GatePass_${existing.application_code}_${safeWorkerSlug}.pdf`;

    const savedPdf = savePrivateFile({
      file: {
        fieldname: 'file',
        originalname: filename,
        encoding: '7bit',
        mimetype: 'application/pdf',
        size: pdfBuffer.length,
        buffer: pdfBuffer,
        stream: null as unknown as Express.Multer.File['stream'],
        destination: '',
        filename,
        path: '',
      },
      module: 'worker_document',
      uploadedBy: req.user!.id,
      workerId: existing.worker_id,
      locationId: existing.location_id,
      contractId: existing.contract_id,
      locationLabel: existing.location_name,
      workOrderNumber: existing.work_order_number,
    });

    const docVerifStatus =
      existing.status === 'Approved' ? 'Verified' : existing.status === 'Rejected' ? 'Rejected' : 'Pending';
    const docRemarks = `IOCL Guwahati Refinery Gate Pass Form (${existing.application_code}, v${existing.version_number}) — Status: ${existing.status}${
      existing.work_order_number ? ` | WO: ${existing.work_order_number}` : ''
    }${existing.location_name ? ` | Site: ${existing.location_name}` : ''}`;

    let workerDocId = existing.worker_document_id;
    const previousPdfFileId = existing.pdf_file_id;
    const today = new Date().toISOString().slice(0, 10);

    // Duplicate prevention: reuse linked worker_document_id or match existing active Gate Pass doc for this code
    if (!workerDocId) {
      const existingDocByCode = db
        .prepare(
          `SELECT id FROM worker_documents
           WHERE worker_id = ? AND document_type = 'Gate Pass' AND document_number = ? AND is_deleted = 0
           ORDER BY id DESC LIMIT 1`
        )
        .get(existing.worker_id, existing.application_code) as { id: number } | undefined;
      if (existingDocByCode) {
        workerDocId = existingDocByCode.id;
      }
    }

    if (workerDocId) {
      const hasDoc = db
        .prepare(`SELECT id FROM worker_documents WHERE id = ? AND is_deleted = 0`)
        .get(workerDocId);
      if (hasDoc) {
        db.prepare(
          `UPDATE worker_documents
           SET file_id = ?, document_number = ?, upload_date = ?, verification_status = ?, remarks = ?
           WHERE id = ?`
        ).run(savedPdf.id, existing.application_code, today, docVerifStatus, docRemarks, workerDocId);
      } else {
        workerDocId = null;
      }
    }

    if (!workerDocId) {
      const docIns = db
        .prepare(
          `INSERT INTO worker_documents
            (worker_id, document_type, document_number, file_id, upload_date, expiry_date, verification_status, remarks, uploaded_by, is_deleted)
           VALUES (?, 'Gate Pass', ?, ?, ?, '', ?, ?, ?, 0)`
        )
        .run(
          existing.worker_id,
          existing.application_code,
          savedPdf.id,
          today,
          docVerifStatus,
          docRemarks,
          req.user!.id
        );
      workerDocId = Number(docIns.lastInsertRowid);
    }

    const actorName = req.user!.full_name || req.user!.email;
    db.prepare(
      `UPDATE gate_pass_forms
       SET pdf_file_id = ?, worker_document_id = ?, pdf_generated_at = datetime('now'),
           missing_fields_json = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(savedPdf.id, workerDocId, JSON.stringify(missing), req.user!.id, actorName, formId);

    // Avoid duplicate orphan PDF files when regenerating the exact same version
    if (previousPdfFileId && previousPdfFileId !== savedPdf.id) {
      softDeletePrivateFile({
        fileId: previousPdfFileId,
        user: req.user!,
        reason: `Replaced by regenerated PDF for ${existing.application_code}`,
      });
    }

    writeGatePassAudit({
      formId,
      workerId: existing.worker_id,
      versionNumber: existing.version_number,
      action: 'PDF_GENERATED',
      oldStatus: existing.status,
      newStatus: existing.status,
      details: `Generated 2-page A4 IOCL Gate Pass PDF (${filename}, ${pdfBuffer.length} bytes)${
        missing.length > 0 ? ` — ${missing.length} blank field(s) left empty` : ' — complete'
      }`,
      user: req.user!,
    });
    logActivity(
      req.user!,
      'GATE_PASS_PDF_GENERATED',
      'Gate Pass',
      String(formId),
      `Generated IOCL Gate Pass PDF ${existing.application_code} for worker ${worker.name}`
    );
    checkpointDatabase();

    const updated = db.prepare(`SELECT * FROM gate_pass_forms WHERE id = ?`).get(formId) as GatePassFormDbRow;
    res.json({
      ok: true,
      pdf_file_id: savedPdf.id,
      filename,
      size_bytes: pdfBuffer.length,
      missing_fields: missing,
      form: hydrateFormRow(updated),
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to generate IOCL Gate Pass PDF',
    });
  }
});

// =========================================================================
// 7. CREATE NEW VERSION (CLONE HISTORICAL FORM WITHOUT OVERWRITING OLD PDF)
// =========================================================================
gatePassFormsRouter.post('/gate-pass-forms/:formId/new-version', requireAuth, (req: AuthedRequest, res) => {
  const formId = Number(req.params.formId);
  if (!Number.isInteger(formId) || formId <= 0) {
    res.status(400).json({ error: 'Invalid form ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM gate_pass_forms WHERE id = ? AND is_deleted = 0`)
    .get(formId) as GatePassFormDbRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Source Gate Pass form not found' });
    return;
  }

  const auth = loadAuthorizedWorker(existing.worker_id, req.user!);
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }
  const { worker } = auth;

  const maxVerRow = db
    .prepare(`SELECT COALESCE(MAX(version_number), 0) as mv FROM gate_pass_forms WHERE worker_id = ?`)
    .get(existing.worker_id) as { mv: number };
  const nextVersion = Number(maxVerRow?.mv || 0) + 1;
  const codeBase = (worker.staff_code || `W${worker.id}`).replace(/[^A-Za-z0-9-]/g, '');
  const applicationCode = `GP-${codeBase}-V${nextVersion}`;
  const actorName = req.user!.full_name || req.user!.email;

  const info = db
    .prepare(
      `INSERT INTO gate_pass_forms
        (worker_id, application_code, version_number, parent_form_id, location_id, location_name,
         contract_id, work_order_number, refinery_unit, category_type, status,
         form_data_json, sensitive_pii_enc, photo_file_id, missing_fields_json,
         created_by, created_by_name, updated_by, updated_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      existing.worker_id,
      applicationCode,
      nextVersion,
      existing.id,
      existing.location_id,
      existing.location_name,
      existing.contract_id,
      existing.work_order_number,
      existing.refinery_unit,
      existing.category_type,
      existing.form_data_json,
      existing.sensitive_pii_enc,
      existing.photo_file_id,
      existing.missing_fields_json,
      req.user!.id,
      actorName,
      req.user!.id,
      actorName
    );

  const newFormId = Number(info.lastInsertRowid);
  writeGatePassAudit({
    formId: newFormId,
    workerId: existing.worker_id,
    versionNumber: nextVersion,
    action: 'NEW_VERSION',
    oldStatus: existing.status,
    newStatus: 'Draft',
    details: `Created new version ${applicationCode} from v${existing.version_number} (${existing.application_code})`,
    user: req.user!,
  });
  checkpointDatabase();

  const created = db.prepare(`SELECT * FROM gate_pass_forms WHERE id = ?`).get(newFormId) as GatePassFormDbRow;
  res.status(201).json({ form: hydrateFormRow(created) });
});

// =========================================================================
// 8. UPDATE WORKFLOW STATUS (ADMIN-ONLY FOR APPROVED / REJECTED)
// =========================================================================
gatePassFormsRouter.patch('/gate-pass-forms/:formId/status', requireAuth, (req: AuthedRequest, res) => {
  const formId = Number(req.params.formId);
  if (!Number.isInteger(formId) || formId <= 0) {
    res.status(400).json({ error: 'Invalid form ID' });
    return;
  }

  const existing = db
    .prepare(`SELECT * FROM gate_pass_forms WHERE id = ? AND is_deleted = 0`)
    .get(formId) as GatePassFormDbRow | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Gate Pass form not found' });
    return;
  }

  const auth = loadAuthorizedWorker(existing.worker_id, req.user!);
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error });
    return;
  }

  const body = (req.body || {}) as { status?: string; remarks?: string };
  const nextStatus = cleanStr(body.status, 30) as GatePassStatus;
  if (!ALLOWED_STATUSES.includes(nextStatus)) {
    res.status(400).json({ error: `Invalid status. Allowed: ${ALLOWED_STATUSES.join(', ')}` });
    return;
  }

  // Only Admin can record official Approved or Rejected status
  if ((nextStatus === 'Approved' || nextStatus === 'Rejected') && req.user!.role !== 'admin') {
    res.status(403).json({
      error: 'Only an authorized Administrator can record Approved or Rejected Gate Pass status.',
    });
    return;
  }

  const remarks = cleanStr(body.remarks, 300);
  const actorName = req.user!.full_name || req.user!.email;

  if (nextStatus === 'Approved' || nextStatus === 'Rejected') {
    db.prepare(
      `UPDATE gate_pass_forms
       SET status = ?, status_remarks = ?, approved_by = ?, approved_by_name = ?, approved_at = datetime('now'),
           updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextStatus, remarks, req.user!.id, actorName, req.user!.id, actorName, formId);
  } else if (nextStatus === 'Ready for Review' || nextStatus === 'Submitted') {
    db.prepare(
      `UPDATE gate_pass_forms
       SET status = ?, status_remarks = ?, reviewed_by = ?, reviewed_by_name = ?, reviewed_at = datetime('now'),
           updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextStatus, remarks, req.user!.id, actorName, req.user!.id, actorName, formId);
  } else {
    db.prepare(
      `UPDATE gate_pass_forms
       SET status = ?, status_remarks = ?, updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(nextStatus, remarks, req.user!.id, actorName, formId);
  }

  // Keep linked Worker Document verification_status accurate (never falsely "Verified")
  if (existing.worker_document_id) {
    const docStatus =
      nextStatus === 'Approved' ? 'Verified' : nextStatus === 'Rejected' ? 'Rejected' : 'Pending';
    db.prepare(`UPDATE worker_documents SET verification_status = ? WHERE id = ?`).run(
      docStatus,
      existing.worker_document_id
    );
  }

  writeGatePassAudit({
    formId,
    workerId: existing.worker_id,
    versionNumber: existing.version_number,
    action: 'STATUS_CHANGED',
    oldStatus: existing.status,
    newStatus: nextStatus,
    details: `${existing.application_code}: ${existing.status} -> ${nextStatus}${remarks ? ` (${remarks})` : ''}`,
    user: req.user!,
  });
  logActivity(
    req.user!,
    'GATE_PASS_STATUS_UPDATED',
    'Gate Pass',
    String(formId),
    `Changed Gate Pass ${existing.application_code} status from ${existing.status} to ${nextStatus}`
  );
  checkpointDatabase();

  const updated = db.prepare(`SELECT * FROM gate_pass_forms WHERE id = ?`).get(formId) as GatePassFormDbRow;
  res.json({ form: hydrateFormRow(updated) });
});

// =========================================================================
// 9. REMOVE / ARCHIVE GATE PASS FORM (ADMIN ONLY)
// =========================================================================
gatePassFormsRouter.delete(
  '/gate-pass-forms/:formId',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const formId = Number(req.params.formId);
    if (!Number.isInteger(formId) || formId <= 0) {
      res.status(400).json({ error: 'Invalid form ID' });
      return;
    }

    const existing = db
      .prepare(`SELECT * FROM gate_pass_forms WHERE id = ? AND is_deleted = 0`)
      .get(formId) as GatePassFormDbRow | undefined;
    if (!existing) {
      res.status(404).json({ error: 'Gate Pass form not found' });
      return;
    }

    const body = (req.body || {}) as { reason?: string };
    const reason = cleanStr(body.reason || req.query.reason, 240);
    if (reason.length < 3) {
      res.status(400).json({ error: 'Please provide a brief removal reason (at least 3 characters) for audit compliance.' });
      return;
    }

    db.prepare(
      `UPDATE gate_pass_forms
       SET is_deleted = 1, deleted_by = ?, deleted_at = datetime('now'), delete_reason = ?
       WHERE id = ?`
    ).run(req.user!.id, reason, formId);

    if (existing.worker_document_id) {
      db.prepare(`UPDATE worker_documents SET is_deleted = 1 WHERE id = ?`).run(existing.worker_document_id);
    }
    if (existing.pdf_file_id) {
      softDeletePrivateFile({
        fileId: existing.pdf_file_id,
        user: req.user!,
        reason: `Gate Pass form ${existing.application_code} removed: ${reason}`,
      });
    }

    writeGatePassAudit({
      formId,
      workerId: existing.worker_id,
      versionNumber: existing.version_number,
      action: 'REMOVED',
      oldStatus: existing.status,
      newStatus: 'Archived',
      details: `Removed ${existing.application_code}. Reason: ${reason}`,
      user: req.user!,
    });
    logActivity(
      req.user!,
      'GATE_PASS_FORM_REMOVED',
      'Gate Pass',
      String(formId),
      `Archived Gate Pass form ${existing.application_code}. Reason: ${reason}`
    );
    checkpointDatabase();
    res.json({ ok: true });
  }
);
