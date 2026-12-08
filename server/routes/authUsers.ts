import crypto from 'crypto';
import { Router } from 'express';
import { db } from '../db.ts';
import {
  buildEnrichedAuthUser,
  buildWorkOrderScopeSql,
  canAccessContract,
  createSession,
  generateNextStaffCode,
  hasAnyAdmin,
  hashOtp,
  hashPassword,
  logActivity,
  maskAadhaarNumber,
  rateLimitMiddleware,
  requireAuth,
  requireRole,
  resolveSupervisorContext,
  revokeAllUserSessions,
  revokeSession,
  verifyPassword,
  type AuthedRequest,
  type UserRole,
} from '../auth.ts';
import { memoryUpload, savePrivateFile } from '../fileStorage.ts';
import { mergeBoolInt, mergeEnum, mergeNullableId, mergeText, parseClearFields } from '../safeUpdate.ts';

export const authUsersRouter = Router();

const loginRateLimit = rateLimitMiddleware('login', 15, 60 * 1000);
const otpRateLimit = rateLimitMiddleware('otp', 8, 5 * 60 * 1000);
const regRateLimit = rateLimitMiddleware('register', 10, 10 * 60 * 1000);

// Public auth status check
authUsersRouter.get('/auth/status', (_req, res) => {
  res.json({
    needsAdminSetup: !hasAnyAdmin(),
  });
});

// Public site & active work order list for Staff Self-Registration dropdowns (non-sensitive fields only)
authUsersRouter.get('/public/registration-options', (_req, res) => {
  const locations = db
    .prepare(`SELECT id, name, work_type FROM locations WHERE is_active = 1 ORDER BY name ASC`)
    .all();
  const contracts = db
    .prepare(
      `SELECT id, location_id, work_order_number, client_name
       FROM contracts WHERE status IN ('Active', 'Draft') ORDER BY work_order_number ASC`
    )
    .all();
  res.json({ locations, contracts });
});

// Public Mobile OTP Send (rate-limited)
authUsersRouter.post('/public/otp/send', otpRateLimit, (req, res) => {
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();
  if (!/^\+?[0-9]{10,13}$/.test(mobile)) {
    res.status(400).json({ error: 'Enter a valid 10 to 13 digit mobile number' });
    return;
  }

  const code = String(crypto.randomInt(100000, 999999));
  const otpHash = hashOtp(mobile, code);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  db.prepare(`DELETE FROM otp_verifications WHERE mobile = ? AND verified = 0`).run(mobile);
  db.prepare(
    `INSERT INTO otp_verifications (mobile, purpose, otp_hash, attempts, verified, expires_at)
     VALUES (?, 'staff_registration', ?, 0, 0, ?)`
  ).run(mobile, otpHash, expiresAt);

  const smsConfigured = Boolean(process.env.SMS_GATEWAY_URL);
  res.json({
    ok: true,
    expiresInSeconds: 600,
    deliveryMode: smsConfigured ? 'sms' : 'preview',
    // When no live SMS gateway secret is configured, surface preview OTP clearly so mobile registration can be tested end-to-end
    ...(smsConfigured ? {} : { previewOtp: code }),
  });
});

// Public Mobile OTP Verify
authUsersRouter.post('/public/otp/verify', otpRateLimit, (req, res) => {
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();
  const code = String(req.body?.code || '').trim();
  if (!mobile || !/^[0-9]{6}$/.test(code)) {
    res.status(400).json({ error: 'Enter the 6-digit OTP sent to your mobile number' });
    return;
  }

  const record = db
    .prepare(
      `SELECT * FROM otp_verifications
       WHERE mobile = ? AND purpose = 'staff_registration' AND verified = 0
       ORDER BY id DESC LIMIT 1`
    )
    .get(mobile) as
    | { id: number; otp_hash: string; attempts: number; expires_at: string }
    | undefined;

  if (!record) {
    res.status(400).json({ error: 'No active OTP found for this mobile number. Request a new OTP.' });
    return;
  }
  if (new Date(record.expires_at).getTime() <= Date.now()) {
    res.status(400).json({ error: 'OTP has expired. Request a new OTP.' });
    return;
  }
  if (record.attempts >= 5) {
    res.status(429).json({ error: 'Maximum OTP attempts exceeded. Request a new OTP.' });
    return;
  }

  const expectedHash = hashOtp(mobile, code);
  const valid =
    expectedHash.length === record.otp_hash.length &&
    crypto.timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(record.otp_hash, 'hex'));

  if (!valid) {
    db.prepare(`UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = ?`).run(record.id);
    res.status(400).json({ error: 'Incorrect OTP code. Please try again.' });
    return;
  }

  const verifiedToken = crypto.randomBytes(24).toString('base64url');
  db.prepare(`UPDATE otp_verifications SET verified = 1, verified_token = ? WHERE id = ?`).run(
    verifiedToken,
    record.id
  );

  res.json({ ok: true, verifiedToken });
});

// Public Worker Self-Registration (mobile + DOB + password, full KYC, optional email & OTP where configured)
authUsersRouter.post(
  '/public/staff-register',
  regRateLimit,
  memoryUpload.fields([
    { name: 'photo', maxCount: 1 },
    { name: 'aadhaar_doc', maxCount: 1 },
    { name: 'gate_pass_doc', maxCount: 1 },
    { name: 'pan_doc', maxCount: 1 },
    { name: 'bank_proof_doc', maxCount: 1 },
    { name: 'pmjjby_doc', maxCount: 1 },
    { name: 'pmsby_doc', maxCount: 1 },
  ]),
  (req, res) => {
    const {
      full_name,
      father_name = '',
      designation = '',
      skill_category = 'Unskilled',
      mobile,
      date_of_birth = '',
      otp_verified_token = '',
      email = '',
      password,
      address = '',
      work_type = 'Manpower',
      requested_location_id,
      requested_contract_id = '',
      aadhaar_number = '',
      pan_number = '',
      bank_account_number = '',
      bank_ifsc = '',
      bank_name = '',
      uan_number = '',
      esic_ip_number = '',
      pmjjby_enrolled = '0',
      pmsby_enrolled = '0',
      gate_pass_number = '',
      gate_pass_company = '',
      gate_pass_expiry = '',
    } = req.body ?? {};

    const cleanMobile = String(mobile || '').replace(/\s+/g, '').trim();
    const cleanDob = String(date_of_birth || '').trim();
    const rawEmail = String(email || '').trim().toLowerCase();
    const cleanEmail = rawEmail || `worker.${cleanMobile.replace(/[^0-9]/g, '')}@local.siteledger`;

    if (!full_name || String(full_name).trim().length < 2) {
      res.status(400).json({ error: 'Full name is required' });
      return;
    }
    if (!/^\+?[0-9]{10,13}$/.test(cleanMobile)) {
      res.status(400).json({ error: 'Enter a valid 10 to 13 digit mobile number' });
      return;
    }
    if (!cleanDob || !/^\d{4}-\d{2}-\d{2}$/.test(cleanDob)) {
      res.status(400).json({ error: 'Date of Birth (YYYY-MM-DD) is required for Worker registration' });
      return;
    }
    if (rawEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
      res.status(400).json({ error: 'Enter a valid email address or leave email blank to log in with your mobile number' });
      return;
    }
    if (!password || String(password).length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters long' });
      return;
    }
    if (!requested_location_id) {
      res.status(400).json({ error: 'Please select your requested site/location' });
      return;
    }

    // Enforce OTP verification when SMS gateway is configured or when token is provided
    const smsConfigured = Boolean(process.env.SMS_GATEWAY_URL);
    let otpVerified = 0;
    let otpRowId: number | null = null;
    if (otp_verified_token) {
      const otpRow = db
        .prepare(
          `SELECT id FROM otp_verifications
           WHERE mobile = ? AND verified = 1 AND verified_token = ? AND expires_at > datetime('now', '-30 minutes')
           ORDER BY id DESC LIMIT 1`
        )
        .get(cleanMobile, String(otp_verified_token)) as { id: number } | undefined;

      if (!otpRow) {
        res.status(400).json({ error: 'Mobile OTP verification is invalid or expired. Please verify your mobile again.' });
        return;
      }
      otpVerified = 1;
      otpRowId = otpRow.id;
    } else if (smsConfigured) {
      res.status(400).json({ error: 'Mobile number must be verified via OTP before submitting registration' });
      return;
    }

    // Prevent duplicate user account by email or mobile
    const existingUser = db
      .prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE OR REPLACE(mobile, ' ', '') = ?`)
      .get(cleanEmail, cleanMobile) as { id: number } | undefined;
    if (existingUser) {
      res.status(409).json({
        error: 'An account with this mobile number or email already exists. Use Worker Login or Recover Old Account instead.',
      });
      return;
    }

    // Prevent duplicate UAN registration if provided
    const cleanUan = String(uan_number || '').trim();
    if (cleanUan) {
      const dupUanWorker = db
        .prepare(`SELECT id, staff_code FROM workers WHERE uan_number = ? AND uan_number != '' LIMIT 1`)
        .get(cleanUan) as { id: number; staff_code: string } | undefined;
      if (dupUanWorker) {
        res.status(409).json({
          error: `Duplicate UAN detected: UAN ${cleanUan} is already registered to Worker ${dupUanWorker.staff_code || `#${dupUanWorker.id}`}.`,
        });
        return;
      }
      const dupUanReg = db
        .prepare(`SELECT id FROM staff_registrations WHERE uan_number = ? AND uan_number != '' AND status != 'Rejected' LIMIT 1`)
        .get(cleanUan);
      if (dupUanReg) {
        res.status(409).json({
          error: `Duplicate UAN detected: UAN ${cleanUan} already has an active registration application.`,
        });
        return;
      }
    }

    const loc = db
      .prepare(`SELECT id, name FROM locations WHERE id = ? AND is_active = 1`)
      .get(Number(requested_location_id)) as { id: number; name: string } | undefined;
    if (!loc) {
      res.status(400).json({ error: 'Selected location is not available' });
      return;
    }

    let workOrderNumber = '';
    const contractId = requested_contract_id ? Number(requested_contract_id) : null;
    if (contractId) {
      const con = db
        .prepare(`SELECT work_order_number FROM contracts WHERE id = ? AND location_id = ?`)
        .get(contractId, loc.id) as { work_order_number: string } | undefined;
      if (con) workOrderNumber = con.work_order_number;
    }

    const systemOwner = db.prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`).get() as
      | { id: number }
      | undefined;
    if (!systemOwner) {
      res.status(503).json({ error: 'System administrator account is not initialized yet' });
      return;
    }

    try {
      const filesMap = (req.files || {}) as Record<string, Express.Multer.File[]>;
      const saveOptional = (field: string): string | null => {
        if (!filesMap[field]?.[0]) return null;
        return savePrivateFile({
          file: filesMap[field][0],
          module: 'registration_doc',
          uploadedBy: systemOwner.id,
          locationId: loc.id,
        }).id;
      };

      const photoFileId = saveOptional('photo');
      const aadhaarFileId = saveOptional('aadhaar_doc');
      const gatePassFileId = saveOptional('gate_pass_doc');
      const panFileId = saveOptional('pan_doc');
      const bankProofFileId = saveOptional('bank_proof_doc');
      const pmjjbyFileId = saveOptional('pmjjby_doc');
      const pmsbyFileId = saveOptional('pmsby_doc');

      // Mask Aadhaar strictly — never store raw 12-digit Aadhaar plaintext
      const { masked: aadhaarMasked, hash: aadhaarHash } = maskAadhaarNumber(String(aadhaar_number));
      const passwordHash = hashPassword(String(password));

      const today = new Date().toISOString().slice(0, 10);
      const gpStatus = gate_pass_expiry && String(gate_pass_expiry) < today ? 'Expired' : 'Pending';
      const isPmjjby = pmjjby_enrolled === '1' || pmjjby_enrolled === 'true' || pmjjby_enrolled === true ? 1 : 0;
      const isPmsby = pmsby_enrolled === '1' || pmsby_enrolled === 'true' || pmsby_enrolled === true ? 1 : 0;

      const validSkill = ['Unskilled', 'Semi-Skilled', 'Skilled', 'Highly Skilled'].includes(String(skill_category))
        ? String(skill_category)
        : 'Unskilled';

      const info = db
        .prepare(
          `INSERT INTO staff_registrations
           (full_name, father_name, designation, skill_category, mobile, mobile_verified, date_of_birth, email, password_hash, address, work_type,
            requested_location_id, requested_contract_id, requested_work_order,
            aadhaar_masked, aadhaar_hash, aadhaar_verification_status, aadhaar_file_id,
            pan_number, pan_file_id, bank_account_number, bank_ifsc, bank_name, bank_proof_file_id,
            uan_number, esic_ip_number, pmjjby_enrolled, pmjjby_file_id, pmsby_enrolled, pmsby_file_id,
            photo_file_id, gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status, gate_pass_file_id, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Manual Review', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Manager Review')`
        )
        .run(
          String(full_name).trim(),
          String(father_name).trim(),
          String(designation).trim(),
          validSkill,
          cleanMobile,
          otpVerified,
          cleanDob,
          cleanEmail,
          passwordHash,
          String(address).trim(),
          String(work_type || 'Manpower').trim(),
          loc.id,
          contractId,
          workOrderNumber,
          aadhaarMasked,
          aadhaarHash,
          aadhaarFileId,
          String(pan_number).trim().toUpperCase(),
          panFileId,
          String(bank_account_number).trim(),
          String(bank_ifsc).trim().toUpperCase(),
          String(bank_name).trim(),
          bankProofFileId,
          cleanUan,
          String(esic_ip_number).trim(),
          isPmjjby,
          pmjjbyFileId,
          isPmsby,
          pmsbyFileId,
          photoFileId,
          String(gate_pass_number).trim(),
          String(gate_pass_company).trim(),
          String(gate_pass_expiry).trim(),
          gpStatus,
          gatePassFileId
        );

      if (otpRowId) {
        db.prepare(`DELETE FROM otp_verifications WHERE id = ?`).run(otpRowId);
      }

      logActivity(
        null,
        'STAFF_SELF_REGISTERED',
        'Staff Registrations',
        info.lastInsertRowid,
        `${full_name} (${cleanMobile}, DOB ${cleanDob}) submitted KYC registration for ${loc.name}`
      );

      res.status(201).json({
        id: info.lastInsertRowid,
        status: 'Pending Manager Review',
        message:
          'Registration submitted. Your KYC application is pending Staff review and final Admin approval before your Worker ID is activated.',
      });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to submit registration' });
    }
  }
);

// Check public registration status by mobile + (DOB or email)
authUsersRouter.post('/public/staff-registration-status', otpRateLimit, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const dob = String(req.body?.date_of_birth || '').trim();
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();
  if (!mobile || (!dob && !email)) {
    res.status(400).json({ error: 'Mobile number and either Date of Birth or Email are required' });
    return;
  }

  const row = (
    dob
      ? db
          .prepare(
            `SELECT sr.id, sr.full_name, sr.mobile, sr.date_of_birth, sr.email, sr.address, sr.work_type,
                    sr.pan_number, sr.bank_account_number, sr.bank_ifsc, sr.bank_name, sr.uan_number, sr.esic_ip_number,
                    sr.gate_pass_number, sr.gate_pass_company, sr.gate_pass_expiry,
                    sr.status, sr.correction_notes, sr.aadhaar_verification_status, sr.gate_pass_status,
                    sr.approved_staff_code, sr.manager_remarks, sr.admin_remarks, sr.created_at,
                    l.name as location_name
             FROM staff_registrations sr
             JOIN locations l ON l.id = sr.requested_location_id
             WHERE sr.mobile = ? AND sr.date_of_birth = ?
             ORDER BY sr.id DESC LIMIT 1`
          )
          .get(mobile, dob)
      : db
          .prepare(
            `SELECT sr.id, sr.full_name, sr.mobile, sr.date_of_birth, sr.email, sr.address, sr.work_type,
                    sr.pan_number, sr.bank_account_number, sr.bank_ifsc, sr.bank_name, sr.uan_number, sr.esic_ip_number,
                    sr.gate_pass_number, sr.gate_pass_company, sr.gate_pass_expiry,
                    sr.status, sr.correction_notes, sr.aadhaar_verification_status, sr.gate_pass_status,
                    sr.approved_staff_code, sr.manager_remarks, sr.admin_remarks, sr.created_at,
                    l.name as location_name
             FROM staff_registrations sr
             JOIN locations l ON l.id = sr.requested_location_id
             WHERE sr.email = ? COLLATE NOCASE AND sr.mobile = ?
             ORDER BY sr.id DESC LIMIT 1`
          )
          .get(email, mobile)
  );

  if (!row) {
    res.status(404).json({ error: 'No registration application found matching those details' });
    return;
  }
  res.json({ registration: row });
});

// Public worker correction resubmission when Admin/Staff sets status to 'Correction Requested'
authUsersRouter.post('/public/staff-registration-resubmit', regRateLimit, (req, res) => {
  const {
    registration_id,
    mobile,
    date_of_birth = '',
    address,
    pan_number,
    bank_account_number,
    bank_ifsc,
    bank_name,
    uan_number,
    esic_ip_number,
    gate_pass_number,
    gate_pass_company,
    gate_pass_expiry,
  } = req.body ?? {};

  const cleanMobile = String(mobile || '').replace(/\s+/g, '').trim();
  const reg = db
    .prepare(`SELECT * FROM staff_registrations WHERE id = ? AND mobile = ?`)
    .get(Number(registration_id), cleanMobile) as
    | { id: number; full_name: string; status: string; date_of_birth: string }
    | undefined;

  if (!reg) {
    res.status(404).json({ error: 'Registration application not found' });
    return;
  }
  if (reg.date_of_birth && date_of_birth && reg.date_of_birth !== String(date_of_birth).trim()) {
    res.status(403).json({ error: 'Date of Birth does not match this registration' });
    return;
  }
  if (reg.status !== 'Correction Requested') {
    res.status(409).json({ error: 'Corrections can only be resubmitted when status is Correction Requested' });
    return;
  }

  db.prepare(
    `UPDATE staff_registrations
     SET address = COALESCE(?, address),
         pan_number = COALESCE(?, pan_number),
         bank_account_number = COALESCE(?, bank_account_number),
         bank_ifsc = COALESCE(?, bank_ifsc),
         bank_name = COALESCE(?, bank_name),
         uan_number = COALESCE(?, uan_number),
         esic_ip_number = COALESCE(?, esic_ip_number),
         gate_pass_number = COALESCE(?, gate_pass_number),
         gate_pass_company = COALESCE(?, gate_pass_company),
         gate_pass_expiry = COALESCE(?, gate_pass_expiry),
         status = 'Pending Manager Review',
         correction_notes = ''
     WHERE id = ?`
  ).run(
    address !== undefined ? String(address).trim() : null,
    pan_number !== undefined ? String(pan_number).trim().toUpperCase() : null,
    bank_account_number !== undefined ? String(bank_account_number).trim() : null,
    bank_ifsc !== undefined ? String(bank_ifsc).trim().toUpperCase() : null,
    bank_name !== undefined ? String(bank_name).trim() : null,
    uan_number !== undefined ? String(uan_number).trim() : null,
    esic_ip_number !== undefined ? String(esic_ip_number).trim() : null,
    gate_pass_number !== undefined ? String(gate_pass_number).trim() : null,
    gate_pass_company !== undefined ? String(gate_pass_company).trim() : null,
    gate_pass_expiry !== undefined ? String(gate_pass_expiry).trim() : null,
    reg.id
  );

  logActivity(
    null,
    'STAFF_REG_RESUBMITTED',
    'Staff Registrations',
    reg.id,
    `${reg.full_name} resubmitted corrected KYC registration for verification`
  );
  res.json({ ok: true, status: 'Pending Manager Review' });
});

// ================= PUBLIC OLD USER ACCOUNT RECOVERY (EMAIL + MOBILE OTP) =================

authUsersRouter.post('/public/account-recovery/send-otp', otpRateLimit, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();

  if (!email || !mobile) {
    res.status(400).json({ error: 'Enter both your registered email address and mobile number' });
    return;
  }

  const userRow = db
    .prepare(
      `SELECT id, full_name, email, mobile, role, is_active
       FROM users
       WHERE email = ? COLLATE NOCASE AND REPLACE(mobile, ' ', '') = ?`
    )
    .get(email, mobile) as
    | { id: number; full_name: string; email: string; mobile: string; role: UserRole; is_active: number }
    | undefined;

  if (!userRow) {
    res.status(404).json({ error: 'No user account found matching that email and mobile number' });
    return;
  }

  const code = String(crypto.randomInt(100000, 999999));
  const otpHash = hashOtp(`${email}|${mobile}`, code);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

  db.prepare(`DELETE FROM otp_verifications WHERE mobile = ? AND purpose = 'account_recovery'`).run(mobile);
  db.prepare(
    `INSERT INTO otp_verifications (mobile, purpose, otp_hash, attempts, verified, expires_at)
     VALUES (?, 'account_recovery', ?, 0, 0, ?)`
  ).run(mobile, otpHash, expiresAt);

  const smsConfigured = Boolean(process.env.SMS_GATEWAY_URL);
  res.json({
    ok: true,
    fullName: userRow.full_name,
    role: userRow.role,
    isDeactivated: userRow.is_active === 0,
    expiresInSeconds: 600,
    deliveryMode: smsConfigured ? 'sms' : 'preview',
    ...(smsConfigured ? {} : { previewOtp: code }),
  });
});

authUsersRouter.post('/public/account-recovery/reset', otpRateLimit, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();
  const code = String(req.body?.code || '').trim();
  const newPassword = String(req.body?.new_password || '');

  if (!email || !mobile || !/^[0-9]{6}$/.test(code)) {
    res.status(400).json({ error: 'Registered email, mobile number, and 6-digit OTP are required' });
    return;
  }
  if (newPassword.length < 8) {
    res.status(400).json({ error: 'New password must be at least 8 characters long' });
    return;
  }

  const userRow = db
    .prepare(
      `SELECT id, full_name, email, mobile, role, sub_role, is_active, worker_id, staff_code
       FROM users
       WHERE email = ? COLLATE NOCASE AND REPLACE(mobile, ' ', '') = ?`
    )
    .get(email, mobile) as
    | {
        id: number;
        full_name: string;
        email: string;
        mobile: string;
        role: UserRole;
        sub_role: string;
        is_active: number;
        worker_id: number | null;
        staff_code: string;
      }
    | undefined;

  if (!userRow) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  const otpRecord = db
    .prepare(
      `SELECT * FROM otp_verifications
       WHERE mobile = ? AND purpose = 'account_recovery' AND verified = 0
       ORDER BY id DESC LIMIT 1`
    )
    .get(mobile) as { id: number; otp_hash: string; attempts: number; expires_at: string } | undefined;

  if (!otpRecord) {
    res.status(400).json({ error: 'No active recovery OTP found. Please request a new OTP.' });
    return;
  }
  if (new Date(otpRecord.expires_at).getTime() <= Date.now()) {
    res.status(400).json({ error: 'Recovery OTP has expired. Please request a new OTP.' });
    return;
  }
  if (otpRecord.attempts >= 5) {
    res.status(429).json({ error: 'Maximum OTP attempts exceeded. Request a new OTP.' });
    return;
  }

  const expectedHash = hashOtp(`${email}|${mobile}`, code);
  const valid =
    expectedHash.length === otpRecord.otp_hash.length &&
    crypto.timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(otpRecord.otp_hash, 'hex'));

  if (!valid) {
    db.prepare(`UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = ?`).run(otpRecord.id);
    res.status(400).json({ error: 'Incorrect OTP code. Please try again.' });
    return;
  }

  const newHash = hashPassword(newPassword);
  db.transaction(() => {
    db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(newHash, userRow.id);
    db.prepare(`DELETE FROM otp_verifications WHERE id = ?`).run(otpRecord.id);
  })();
  revokeAllUserSessions(userRow.id);

  logActivity(
    {
      id: userRow.id,
      full_name: userRow.full_name,
      email: userRow.email,
      mobile: userRow.mobile,
      role: userRow.role,
      is_active: userRow.is_active,
      worker_id: userRow.worker_id,
      staff_code: userRow.staff_code || '',
    },
    'USER_ACCOUNT_RECOVERED',
    'Users',
    userRow.id,
    `Password reset via mobile OTP recovery${userRow.is_active ? '' : ' (account still deactivated — awaits Admin reactivation)'}`
  );

  res.json({
    ok: true,
    isDeactivated: userRow.is_active === 0,
    role: userRow.role,
    subRole: userRow.sub_role || '',
    message:
      userRow.is_active === 0
        ? 'Your password has been reset, but your old account is currently deactivated. Ask your Administrator to reactivate it under User Accounts → Recover Old Accounts.'
        : 'Your old account password has been recovered. You can now sign in with your new password.',
  });
});

// ================= FIRST-RUN ADMIN SETUP & LOGIN =================

authUsersRouter.post('/auth/setup-admin', (req, res) => {
  const { full_name, email, mobile = '', password } = req.body ?? {};
  if (!full_name || typeof full_name !== 'string' || full_name.trim().length < 2) {
    res.status(400).json({ error: 'Full name is required (at least 2 characters)' });
    return;
  }
  if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    res.status(400).json({ error: 'A valid email address is required' });
    return;
  }
  if (!password || typeof password !== 'string' || password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters long' });
    return;
  }

  try {
    const createFirstAdmin = db.transaction(() => {
      if (hasAnyAdmin()) {
        throw new Error('ADMIN_EXISTS');
      }
      const passwordHash = hashPassword(password);
      const info = db
        .prepare(
          `INSERT INTO users (full_name, email, mobile, password_hash, role, is_active)
           VALUES (?, ?, ?, ?, 'admin', 1)`
        )
        .run(full_name.trim(), email.trim().toLowerCase(), String(mobile).trim(), passwordHash);

      return db
        .prepare(
          `SELECT id, full_name, email, mobile, role, is_active, worker_id, staff_code FROM users WHERE id = ?`
        )
        .get(info.lastInsertRowid) as {
        id: number;
        full_name: string;
        email: string;
        mobile: string;
        role: UserRole;
        is_active: number;
        worker_id: number | null;
        staff_code: string;
      };
    });

    const user = createFirstAdmin();
    const { token, expiresAt } = createSession(user);
    logActivity(user, 'ADMIN_SETUP', 'Auth', user.id, 'Initial Admin account created');
    res.status(201).json({ token, expiresAt, user });
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'ADMIN_EXISTS') {
      res.status(409).json({ error: 'Admin account is already configured. Please sign in.' });
      return;
    }
    res.status(400).json({ error: 'Could not create initial Admin account' });
  }
});

authUsersRouter.post('/auth/login', loginRateLimit, async (req, res) => {
  const { email, identifier, password, portal } = req.body ?? {};
  const loginKey = String(identifier || email || '').trim();
  const normalizedKey = loginKey.toLowerCase();
  const cleanedMobile = loginKey.replace(/\s+/g, '');
  const upperCode = loginKey.toUpperCase();

  if (!loginKey || !password || typeof password !== 'string') {
    res.status(400).json({ error: 'Email, mobile number, or Worker ID and password are required' });
    return;
  }
  if (!['admin', 'manager', 'hr', 'staff'].includes(portal)) {
    res.status(400).json({ error: 'Please select a valid login portal (Admin, Staff, HR, or Worker)' });
    return;
  }

  const row = db
    .prepare(
      `SELECT id, full_name, email, mobile, password_hash, role, sub_role, is_active, worker_id, staff_code,
              COALESCE(can_view_full_bank_details, 0) as can_view_full_bank_details,
              COALESCE(admin_otp_enabled, 1) as admin_otp_enabled,
              COALESCE(mobile_verified, 0) as mobile_verified
       FROM users
       WHERE email = ? COLLATE NOCASE
          OR (mobile != '' AND REPLACE(mobile, ' ', '') = ?)
          OR (staff_code != '' AND UPPER(staff_code) = ?)
       LIMIT 1`
    )
    .get(normalizedKey, cleanedMobile, upperCode) as
    | {
        id: number;
        full_name: string;
        email: string;
        mobile: string;
        password_hash: string;
        role: UserRole;
        sub_role: string;
        is_active: number;
        worker_id: number | null;
        staff_code: string;
        can_view_full_bank_details: number;
        admin_otp_enabled: number;
        mobile_verified: number;
      }
    | undefined;

  if (!row) {
    // Give helpful status message if a pending worker registration exists
    if (portal === 'staff') {
      const pendingReg = db
        .prepare(
          `SELECT status, correction_notes FROM staff_registrations
           WHERE email = ? COLLATE NOCASE OR REPLACE(mobile, ' ', '') = ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(normalizedKey, cleanedMobile) as { status: string; correction_notes: string } | undefined;
      if (pendingReg && pendingReg.status !== 'Approved') {
        const extra = pendingReg.status === 'Correction Requested' && pendingReg.correction_notes
          ? ` Requested changes: ${pendingReg.correction_notes}`
          : '';
        res.status(403).json({
          error: `Your Worker registration is currently "${pendingReg.status}".${extra} Login is activated once review and Admin approval are complete.`,
        });
        return;
      }
    }
    res.status(401).json({ error: 'Invalid credentials (Email / Mobile / Worker ID or password)' });
    return;
  }

  if (!verifyPassword(password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid credentials (Email / Mobile / Worker ID or password)' });
    return;
  }

  if (!row.is_active) {
    res.status(403).json({ error: 'This account is deactivated. Contact your Administrator to recover your old account.' });
    return;
  }

  const isHrAccount = row.role === 'manager' && /\bhr\b/i.test(row.sub_role || '');
  const actualPortal: 'admin' | 'manager' | 'hr' | 'staff' =
    row.role === 'admin'
      ? 'admin'
      : isHrAccount
      ? 'hr'
      : row.role === 'manager'
      ? 'manager'
      : 'staff';

  if (actualPortal !== portal) {
    const portalLabels: Record<'admin' | 'manager' | 'hr' | 'staff', string> = {
      admin: 'Admin Control Login',
      manager: 'Staff Login',
      hr: 'HR Login',
      staff: 'Worker Login',
    };
    res.status(403).json({
      error: `This account belongs to ${portalLabels[actualPortal]}. Please switch to the ${portalLabels[actualPortal]} portal.`,
    });
    return;
  }

  const user = buildEnrichedAuthUser(row);

  const { token, expiresAt } = createSession(user);
  logActivity(user, 'LOGIN', 'Auth', user.id, `Signed in via ${portal} portal`);
  res.json({ token, expiresAt, user });
});

authUsersRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

authUsersRouter.post('/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  if (req.sessionTokenHash) {
    revokeSession(req.sessionTokenHash);
  }
  logActivity(req.user, 'LOGOUT', 'Auth', req.user?.id ?? '', 'Signed out');
  res.json({ ok: true });
});

authUsersRouter.post('/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  if (!currentPassword || !newPassword || typeof newPassword !== 'string' || newPassword.length < 8) {
    res.status(400).json({ error: 'Current password and a new password (min 8 characters) are required' });
    return;
  }

  const row = db
    .prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .get(req.user!.id) as { password_hash: string } | undefined;

  if (!row || !verifyPassword(String(currentPassword), row.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect' });
    return;
  }

  const newHash = hashPassword(newPassword);
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?`).run(
    newHash,
    req.user!.id
  );
  logActivity(req.user, 'PASSWORD_CHANGED', 'Auth', req.user!.id, 'User updated account password');
  res.json({ ok: true });
});

// ================= ADMIN OWNER PROFILE & GMAIL ACCOUNT CORRECTION =================

authUsersRouter.get('/auth/owner-profile', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const userRow = db
    .prepare(
      `SELECT id, full_name, email, mobile, role, sub_role, is_active, worker_id, staff_code,
              COALESCE(admin_otp_enabled, 1) as admin_otp_enabled,
              COALESCE(mobile_verified, 0) as mobile_verified,
              updated_at
       FROM users WHERE id = ?`
    )
    .get(req.user!.id) as Record<string, unknown> | undefined;

  const companyRow = db
    .prepare(`SELECT company_name FROM statutory_configs WHERE location_id IS NULL ORDER BY id ASC LIMIT 1`)
    .get() as { company_name?: string } | undefined;

  const emailRow = db
    .prepare(`SELECT from_name, from_email, smtp_user, reply_to FROM email_settings WHERE id = 1`)
    .get() as { from_name?: string; from_email?: string; smtp_user?: string; reply_to?: string } | undefined;

  res.json({
    owner: userRow || req.user,
    company_name: companyRow?.company_name || '',
    email_settings: emailRow || { from_name: '', from_email: '', smtp_user: '', reply_to: '' },
  });
});

authUsersRouter.put('/auth/owner-profile', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const {
    full_name,
    email,
    mobile,
    company_name,
    sync_email_center = false,
  } = (req.body ?? {}) as Record<string, unknown>;

  const existing = db
    .prepare(
      `SELECT id, full_name, email, mobile, role, sub_role, is_active, worker_id, staff_code
       FROM users WHERE id = ?`
    )
    .get(req.user!.id) as
    | {
        id: number;
        full_name: string;
        email: string;
        mobile: string;
        role: UserRole;
        sub_role: string;
        is_active: number;
        worker_id: number | null;
        staff_code: string;
      }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'Admin account not found' });
    return;
  }

  const nextFullName =
    typeof full_name === 'string' && full_name.trim().length >= 2 ? full_name.trim() : existing.full_name;
  const rawEmail = typeof email === 'string' ? email.trim().toLowerCase() : existing.email;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail)) {
    res.status(400).json({ error: 'Please enter a valid Gmail / email address.' });
    return;
  }
  const nextMobile = typeof mobile === 'string' ? mobile.trim() : existing.mobile;

  try {
    db.transaction(() => {
      db.prepare(
        `UPDATE users
         SET full_name = ?,
             email = ?,
             mobile = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextFullName, rawEmail, nextMobile, existing.id);

      if (typeof company_name === 'string' && company_name.trim().length > 0) {
        db.prepare(
          `UPDATE statutory_configs
           SET company_name = ?, updated_by = ?, updated_at = datetime('now')
           WHERE location_id IS NULL`
        ).run(company_name.trim(), existing.id);
      }

      if (sync_email_center === true) {
        db.prepare(
          `UPDATE email_settings
           SET from_name = ?,
               from_email = ?,
               reply_to = ?,
               smtp_user = CASE WHEN smtp_user = '' OR smtp_user = ? THEN ? ELSE smtp_user END,
               updated_by = ?,
               updated_at = datetime('now')
           WHERE id = 1`
        ).run(nextFullName, rawEmail, rawEmail, existing.email, rawEmail, existing.id);
      }
    })();

    const updatedUserRow = db
      .prepare(
        `SELECT id, full_name, email, mobile, role, sub_role, is_active, worker_id, staff_code,
                COALESCE(can_view_full_bank_details, 0) as can_view_full_bank_details,
                COALESCE(admin_otp_enabled, 1) as admin_otp_enabled,
                COALESCE(mobile_verified, 0) as mobile_verified
         FROM users WHERE id = ?`
      )
      .get(existing.id) as {
      id: number;
      full_name: string;
      email: string;
      mobile: string;
      role: UserRole;
      sub_role: string;
      is_active: number;
      worker_id: number | null;
      staff_code: string;
      can_view_full_bank_details: number;
      admin_otp_enabled: number;
      mobile_verified: number;
    };
    const updatedUser = buildEnrichedAuthUser(updatedUserRow);

    logActivity(
      updatedUser,
      'OWNER_PROFILE_UPDATED',
      'Auth',
      updatedUser.id,
      `Updated Owner profile: ${updatedUser.full_name} (${existing.email} -> ${updatedUser.email})`
    );
    res.json({ ok: true, user: updatedUser });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      res.status(409).json({ error: 'That Gmail / email address is already used by another account.' });
      return;
    }
    res.status(400).json({ error: 'Could not update owner profile' });
  }
});

// ================= STAFF REGISTRATION APPROVAL WORKFLOW (MANAGER + ADMIN) =================

authUsersRouter.get('/staff-registrations', requireAuth, requireRole('admin', 'manager'), (req: AuthedRequest, res) => {
  const user = req.user!;
  let where = '1=1';
  const params: unknown[] = [];

  if (user.role === 'manager') {
    where = buildWorkOrderScopeSql(user, 'sr.requested_contract_id', params);
  }
  if (req.query.contract_id && Number(req.query.contract_id) > 0) {
    where += ' AND sr.requested_contract_id = ?';
    params.push(Number(req.query.contract_id));
  }

  const registrations = db
    .prepare(
      `SELECT sr.id, sr.full_name, sr.father_name, sr.designation, sr.skill_category, sr.mobile, sr.mobile_verified, sr.date_of_birth, sr.email, sr.address, sr.work_type,
              sr.requested_location_id, sr.requested_contract_id, sr.requested_work_order,
              sr.aadhaar_masked, sr.aadhaar_verification_status, sr.aadhaar_file_id,
              sr.pan_number, sr.pan_file_id, sr.bank_account_number, sr.bank_ifsc, sr.bank_name, sr.bank_proof_file_id,
              sr.uan_number, sr.esic_ip_number, sr.pmjjby_enrolled, sr.pmjjby_file_id, sr.pmsby_enrolled, sr.pmsby_file_id,
              sr.photo_file_id, sr.gate_pass_number, sr.gate_pass_company, sr.gate_pass_expiry,
              sr.gate_pass_status, sr.gate_pass_file_id, sr.status, sr.correction_notes,
              sr.manager_remarks, sr.manager_reviewed_at, sr.admin_remarks, sr.admin_reviewed_at,
              sr.approved_staff_code, sr.created_at,
              l.name as location_name,
              mu.full_name as manager_reviewer_name,
              au.full_name as admin_reviewer_name
       FROM staff_registrations sr
       JOIN locations l ON l.id = sr.requested_location_id
       LEFT JOIN users mu ON mu.id = sr.manager_reviewed_by
       LEFT JOIN users au ON au.id = sr.admin_reviewed_by
       WHERE ${where}
       ORDER BY sr.id DESC`
    )
    .all(...params);

  res.json({ registrations });
});

// Staff verification review step (recommend, request_correction, or reject)
authUsersRouter.patch(
  '/staff-registrations/:id/manager-review',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const {
      decision,
      aadhaar_verification_status = 'Verified (Manual Review)',
      gate_pass_status = 'Verified',
      remarks = '',
    } = req.body ?? {};

    if (!['recommend', 'request_correction', 'reject'].includes(decision)) {
      res.status(400).json({ error: 'Decision must be recommend, request_correction, or reject' });
      return;
    }

    const reg = db.prepare(`SELECT * FROM staff_registrations WHERE id = ?`).get(id) as
      | { id: number; full_name: string; requested_location_id: number; requested_contract_id: number | null; status: string }
      | undefined;

    if (!reg) {
      res.status(404).json({ error: 'Registration application not found' });
      return;
    }
    if (!canAccessContract(req.user!, reg.requested_contract_id)) {
      res.status(403).json({ error: 'You can only review worker applications for your assigned work orders' });
      return;
    }
    if (reg.status === 'Approved') {
      res.status(409).json({ error: 'Application has already been approved' });
      return;
    }

    const cleanRemarks = String(remarks).trim();
    if (decision === 'request_correction' && cleanRemarks.length < 3) {
      res.status(400).json({ error: 'Provide clear correction notes so the worker knows what to fix' });
      return;
    }

    const nextStatus =
      decision === 'recommend'
        ? 'Pending Admin Approval'
        : decision === 'request_correction'
        ? 'Correction Requested'
        : 'Rejected';

    db.prepare(
      `UPDATE staff_registrations
       SET aadhaar_verification_status = ?, gate_pass_status = ?, status = ?,
           correction_notes = ?,
           manager_reviewed_by = ?, manager_reviewed_at = datetime('now'), manager_remarks = ?
       WHERE id = ?`
    ).run(
      String(aadhaar_verification_status),
      String(gate_pass_status),
      nextStatus,
      decision === 'request_correction' ? cleanRemarks : '',
      req.user!.id,
      cleanRemarks,
      id
    );

    logActivity(
      req.user,
      decision === 'recommend'
        ? 'STAFF_REG_MANAGER_VERIFIED'
        : decision === 'request_correction'
        ? 'STAFF_REG_CORRECTION_REQUESTED'
        : 'STAFF_REG_REJECTED',
      'Staff Registrations',
      id,
      `${reg.full_name} -> ${nextStatus} (${cleanRemarks || 'No remarks'})`
    );
    res.json({ ok: true, status: nextStatus });
  }
);

// Admin final decision -> approve (generates Worker ID + Worker & User + KYC docs), request_correction, or reject
authUsersRouter.patch(
  '/staff-registrations/:id/admin-decision',
  requireAuth,
  requireRole('admin'),
  (req: AuthedRequest, res) => {
    const id = Number(req.params.id);
    const {
      decision,
      daily_wage = 0,
      aadhaar_verification_status,
      gate_pass_status,
      remarks = '',
    } = req.body ?? {};

    if (!['approve', 'request_correction', 'reject'].includes(decision)) {
      res.status(400).json({ error: 'Decision must be approve, request_correction, or reject' });
      return;
    }

    const reg = db.prepare(`SELECT * FROM staff_registrations WHERE id = ?`).get(id) as
      | {
          id: number;
          full_name: string;
          father_name?: string;
          designation?: string;
          skill_category?: string;
          mobile: string;
          date_of_birth: string;
          email: string;
          password_hash: string;
          address: string;
          work_type: string;
          requested_location_id: number;
          requested_contract_id: number | null;
          aadhaar_masked: string;
          aadhaar_verification_status: string;
          aadhaar_file_id: string | null;
          pan_number: string;
          pan_file_id: string | null;
          bank_account_number: string;
          bank_ifsc: string;
          bank_name: string;
          bank_proof_file_id: string | null;
          uan_number: string;
          esic_ip_number: string;
          pmjjby_enrolled: number;
          pmjjby_file_id: string | null;
          pmsby_enrolled: number;
          pmsby_file_id: string | null;
          photo_file_id: string | null;
          gate_pass_number: string;
          gate_pass_company: string;
          gate_pass_expiry: string;
          gate_pass_status: string;
          gate_pass_file_id: string | null;
          status: string;
        }
      | undefined;

    if (!reg) {
      res.status(404).json({ error: 'Registration application not found' });
      return;
    }
    if (reg.status === 'Approved') {
      res.status(409).json({ error: 'Application is already approved' });
      return;
    }

    const finalAadhaarStatus = aadhaar_verification_status || reg.aadhaar_verification_status;
    const finalGpStatus = gate_pass_status || reg.gate_pass_status;
    const cleanRemarks = String(remarks).trim();

    if (decision === 'request_correction') {
      if (cleanRemarks.length < 3) {
        res.status(400).json({ error: 'Provide clear correction notes so the worker knows what to fix' });
        return;
      }
      db.prepare(
        `UPDATE staff_registrations
         SET status = 'Correction Requested', correction_notes = ?,
             aadhaar_verification_status = ?, gate_pass_status = ?,
             admin_reviewed_by = ?, admin_reviewed_at = datetime('now'), admin_remarks = ?
         WHERE id = ?`
      ).run(cleanRemarks, finalAadhaarStatus, finalGpStatus, req.user!.id, cleanRemarks, id);

      logActivity(
        req.user,
        'STAFF_REG_CORRECTION_REQUESTED',
        'Staff Registrations',
        id,
        `Requested correction from ${reg.full_name}: ${cleanRemarks}`
      );
      res.json({ ok: true, status: 'Correction Requested' });
      return;
    }

    if (decision === 'reject') {
      db.prepare(
        `UPDATE staff_registrations
         SET status = 'Rejected', aadhaar_verification_status = ?, gate_pass_status = ?,
             admin_reviewed_by = ?, admin_reviewed_at = datetime('now'), admin_remarks = ?
         WHERE id = ?`
      ).run(finalAadhaarStatus, finalGpStatus, req.user!.id, cleanRemarks, id);

      logActivity(req.user, 'STAFF_REG_ADMIN_REJECTED', 'Staff Registrations', id, `Rejected ${reg.full_name}`);
      res.json({ ok: true, status: 'Rejected' });
      return;
    }

    try {
      const result = db.transaction(() => {
        const staffCode = generateNextStaffCode();
        const today = new Date().toISOString().slice(0, 10);

        const workerInfo = db
          .prepare(
            `INSERT INTO workers
             (staff_code, name, father_name, designation, skill_category, mobile, date_of_birth, address, daily_wage, location_id, contract_id, work_type, joining_date,
              is_active, aadhaar_masked, aadhaar_status, pan_number, bank_account_number, bank_ifsc, bank_name,
              uan_number, esic_ip_number, pmjjby_enrolled, pmsby_enrolled,
              gate_pass_number, gate_pass_company, gate_pass_expiry, gate_pass_status, photo_file_id, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            staffCode,
            reg.full_name,
            reg.father_name || '',
            reg.designation || '',
            reg.skill_category || 'Unskilled',
            reg.mobile,
            reg.date_of_birth || '',
            reg.address,
            Number(daily_wage) || 0,
            reg.requested_location_id,
            reg.requested_contract_id,
            reg.work_type,
            today,
            reg.aadhaar_masked,
            finalAadhaarStatus,
            reg.pan_number || '',
            reg.bank_account_number || '',
            reg.bank_ifsc || '',
            reg.bank_name || '',
            reg.uan_number || '',
            reg.esic_ip_number || '',
            reg.pmjjby_enrolled ? 1 : 0,
            reg.pmsby_enrolled ? 1 : 0,
            reg.gate_pass_number,
            reg.gate_pass_company,
            reg.gate_pass_expiry,
            finalGpStatus,
            reg.photo_file_id,
            req.user!.id
          );

        const workerId = Number(workerInfo.lastInsertRowid);

        const userInfo = db
          .prepare(
            `INSERT INTO users (full_name, email, mobile, password_hash, role, sub_role, is_active, worker_id, staff_code)
             VALUES (?, ?, ?, ?, 'staff', 'Worker / Employee', 1, ?, ?)`
          )
          .run(reg.full_name, reg.email, reg.mobile, reg.password_hash, workerId, staffCode);

        const userId = Number(userInfo.lastInsertRowid);

        const linkFile = (fileId: string | null, docType: string, docNum: string, expiry: string, vStatus: string) => {
          if (!fileId) return;
          db.prepare(`UPDATE files SET module = 'worker_document', worker_id = ? WHERE id = ?`).run(workerId, fileId);
          db.prepare(
            `INSERT INTO worker_documents (worker_id, document_type, document_number, file_id, upload_date, expiry_date, verification_status, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(workerId, docType, docNum, fileId, today, expiry, vStatus, req.user!.id);
        };

        linkFile(reg.photo_file_id, 'Photograph', '', '', 'Verified');
        linkFile(
          reg.aadhaar_file_id,
          'Aadhaar',
          reg.aadhaar_masked,
          '',
          finalAadhaarStatus.startsWith('Verified') ? 'Verified' : 'Pending'
        );
        linkFile(
          reg.gate_pass_file_id,
          'Gate Pass',
          reg.gate_pass_number,
          reg.gate_pass_expiry,
          finalGpStatus === 'Verified' ? 'Verified' : 'Pending'
        );
        linkFile(reg.pan_file_id, 'PAN', reg.pan_number || '', '', 'Verified');
        linkFile(reg.bank_proof_file_id, 'Bank Passbook', reg.bank_account_number || '', '', 'Verified');
        linkFile(reg.pmjjby_file_id, 'PMJJBY Enrolment', '', '', 'Verified');
        linkFile(reg.pmsby_file_id, 'PMSBY Enrolment', '', '', 'Verified');

        db.prepare(
          `UPDATE staff_registrations
           SET status = 'Approved', correction_notes = '', aadhaar_verification_status = ?, gate_pass_status = ?,
               admin_reviewed_by = ?, admin_reviewed_at = datetime('now'), admin_remarks = ?,
               approved_staff_code = ?, approved_worker_id = ?, approved_user_id = ?
           WHERE id = ?`
        ).run(
          finalAadhaarStatus,
          finalGpStatus,
          req.user!.id,
          cleanRemarks,
          staffCode,
          workerId,
          userId,
          id
        );

        return { staffCode, workerId, userId };
      })();

      logActivity(
        req.user,
        'STAFF_REG_APPROVED',
        'Staff Registrations',
        id,
        `Approved ${reg.full_name} -> Generated Worker ID ${result.staffCode} and activated Worker account`
      );
      res.json({ ok: true, status: 'Approved', ...result });
    } catch (err: unknown) {
      if (err instanceof Error && err.message.includes('UNIQUE')) {
        res.status(409).json({ error: 'An account with this email already exists' });
        return;
      }
      res.status(400).json({ error: 'Could not approve registration' });
    }
  }
);

// ================= ADMIN USER MANAGEMENT =================

function inferWorkOrderDesignation(subRole: string): 'Staff' | 'HR' | 'Supervisor' {
  if (/\bsupervisor\b/i.test(subRole)) return 'Supervisor';
  if (/\bhr\b|human\s*resource/i.test(subRole)) return 'HR';
  return 'Staff';
}

function syncUserWorkOrders(
  userId: number,
  workOrderIds: unknown[],
  subRole: string,
  assignedBy: number | null
): number {
  const validContractIds = Array.from(
    new Set(workOrderIds.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0))
  );
  if (validContractIds.length === 0) {
    db.prepare(`UPDATE work_order_assignments SET is_active = 0, updated_at = datetime('now') WHERE user_id = ?`).run(userId);
    return 0;
  }
  const ph = validContractIds.map(() => '?').join(',');
  db.prepare(
    `UPDATE work_order_assignments SET is_active = 0, updated_at = datetime('now')
     WHERE user_id = ? AND contract_id NOT IN (${ph})`
  ).run(userId, ...validContractIds);

  const designation = inferWorkOrderDesignation(subRole);
  const getContract = db.prepare(`SELECT id, location_id FROM contracts WHERE id = ? AND is_deleted = 0`);
  const upsertWo = db.prepare(
    `INSERT INTO work_order_assignments (contract_id, location_id, user_id, designation, responsibilities, start_date, is_active, assigned_by)
     VALUES (?, ?, ?, ?, ?, date('now'), 1, ?)
     ON CONFLICT(contract_id, user_id) DO UPDATE SET
       location_id = excluded.location_id,
       designation = excluded.designation,
       is_active = 1,
       updated_at = datetime('now')`
  );
  let count = 0;
  for (const cid of validContractIds) {
    const c = getContract.get(cid) as { id: number; location_id: number } | undefined;
    if (!c) continue;
    upsertWo.run(c.id, c.location_id, userId, designation, subRole || designation, assignedBy);
    count++;
  }
  return count;
}

authUsersRouter.get('/users', requireAuth, requireRole('admin'), (_req, res) => {
  const users = db
    .prepare(
      `SELECT u.id, u.full_name, u.email, u.mobile, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code,
              COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details, u.created_at, u.updated_at,
              w.name as worker_name,
              (SELECT GROUP_CONCAT(c.work_order_number, ', ')
               FROM work_order_assignments wa
               JOIN contracts c ON c.id = wa.contract_id
               WHERE wa.user_id = u.id AND wa.is_active = 1 AND c.is_deleted = 0) as assigned_work_orders,
              (SELECT GROUP_CONCAT(DISTINCT l.name)
               FROM work_order_assignments wa
               JOIN contracts c ON c.id = wa.contract_id
               JOIN locations l ON l.id = c.location_id
               WHERE wa.user_id = u.id AND wa.is_active = 1 AND c.is_deleted = 0 AND l.is_deleted = 0) as assigned_locations
       FROM users u
       LEFT JOIN workers w ON w.id = u.worker_id
       ORDER BY u.is_active DESC, u.role ASC, u.full_name ASC`
    )
    .all();

  const userWorkOrders = db
    .prepare(
      `SELECT wa.contract_id, wa.user_id
       FROM work_order_assignments wa
       JOIN contracts c ON c.id = wa.contract_id
       WHERE wa.is_active = 1 AND c.is_deleted = 0`
    )
    .all() as Array<{ contract_id: number; user_id: number }>;

  const recoveryLogs = db
    .prepare(
      `SELECT id, user_name, user_role, action, entity_id, details, created_at
       FROM activity_logs
       WHERE action IN ('USER_DEACTIVATED', 'USER_RECOVERED', 'USER_ACCOUNT_RECOVERED')
       ORDER BY created_at DESC, id DESC
       LIMIT 100`
    )
    .all();

  res.json({ users, userWorkOrders, managerLocations: [], recoveryLogs });
});

authUsersRouter.post('/users', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const {
    full_name,
    email,
    mobile = '',
    password,
    role,
    sub_role = '',
    worker_id = null,
    work_order_ids = [],
    can_view_full_bank_details = 0,
  } = req.body ?? {};
  if (!full_name || !email || !password || !['admin', 'manager', 'staff'].includes(role)) {
    res.status(400).json({ error: 'Full name, email, password, and valid role are required' });
    return;
  }
  if (typeof password !== 'string' || password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters' });
    return;
  }

  try {
    const hash = hashPassword(password);
    const createdId = db.transaction(() => {
      let staffCode = '';
      if (role === 'staff' && worker_id) {
        const w = db.prepare(`SELECT staff_code FROM workers WHERE id = ?`).get(Number(worker_id)) as
          | { staff_code: string }
          | undefined;
        staffCode = w?.staff_code || generateNextStaffCode();
        if (w && !w.staff_code) {
          db.prepare(`UPDATE workers SET staff_code = ? WHERE id = ?`).run(staffCode, Number(worker_id));
        }
      }

      const defaultSubRole =
        role === 'admin' ? 'Super Admin' : role === 'manager' ? 'Site Admin / Site In-Charge' : 'Worker / Employee';
      const resolvedSubRole = String(sub_role || defaultSubRole).trim();
      const isSupRole = role === 'manager' && /\bsupervisor\b/i.test(resolvedSubRole);
      const bankAccessFlag =
        role === 'admin'
          ? 1
          : role === 'manager' && !isSupRole && (can_view_full_bank_details === true || Number(can_view_full_bank_details) === 1)
          ? 1
          : 0;

      const info = db
        .prepare(
          `INSERT INTO users (full_name, email, mobile, password_hash, role, sub_role, is_active, worker_id, staff_code, can_view_full_bank_details)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
        )
        .run(
          String(full_name).trim(),
          String(email).trim().toLowerCase(),
          String(mobile).trim(),
          hash,
          role,
          resolvedSubRole,
          role === 'staff' && worker_id ? Number(worker_id) : null,
          staffCode,
          bankAccessFlag
        );
      const userId = Number(info.lastInsertRowid);

      if (role === 'manager' && Array.isArray(work_order_ids) && work_order_ids.length > 0) {
        syncUserWorkOrders(userId, work_order_ids, resolvedSubRole, req.user?.id ?? null);
      }
      return userId;
    })();

    logActivity(req.user, 'USER_CREATED', 'Users', createdId, `Created ${role}${sub_role ? ` (${sub_role})` : ''} account for ${email}`);
    res.status(201).json({ id: createdId });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.startsWith('LIMIT_EXCEEDED:')) {
      res.status(400).json({ error: err.message.replace('LIMIT_EXCEEDED:', '') });
      return;
    }
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }
    res.status(400).json({ error: 'Failed to create user account' });
  }
});

authUsersRouter.put('/users/:id', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const userId = Number(req.params.id);
  const body = (req.body ?? {}) as Record<string, unknown>;
  const clearFields = parseClearFields(body);
  const { new_password, work_order_ids } = body;

  const existing = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as
    | {
        id: number;
        full_name: string;
        email: string;
        mobile: string;
        role: UserRole;
        sub_role: string;
        is_active: number;
        worker_id: number | null;
        can_view_full_bank_details?: number;
      }
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const nextIsActive = mergeBoolInt(body.is_active, existing.is_active);
  if (userId === req.user!.id && nextIsActive === 0) {
    res.status(400).json({ error: 'You cannot deactivate your own active Admin account' });
    return;
  }

  const nextFullName = mergeText(body.full_name, existing.full_name, 'full_name', clearFields, { required: true });
  const nextEmail = mergeText(body.email, existing.email, 'email', clearFields, { lower: true, required: true });
  const nextMobile = mergeText(body.mobile, existing.mobile, 'mobile', clearFields);
  const nextRole = mergeEnum(body.role, existing.role, ['admin', 'manager', 'staff'], existing.role) as UserRole;
  const nextSubRole = mergeText(body.sub_role, existing.sub_role, 'sub_role', clearFields);
  const nextWorkerId =
    nextRole === 'staff'
      ? mergeNullableId(body.worker_id, existing.worker_id, 'worker_id', clearFields)
      : body.role !== undefined
      ? null
      : existing.worker_id;

  const isNextSupervisor = nextRole === 'manager' && /\bsupervisor\b/i.test(nextSubRole || '');
  const nextCanViewFullBank =
    nextRole === 'admin'
      ? 1
      : nextRole === 'manager' && !isNextSupervisor
      ? mergeBoolInt(body.can_view_full_bank_details, Number(existing.can_view_full_bank_details || 0))
      : 0;

  try {
    db.transaction(() => {
      db.prepare(
        `UPDATE users
         SET full_name = ?,
             email = ?,
             mobile = ?,
             role = ?,
             sub_role = ?,
             is_active = ?,
             worker_id = ?,
             can_view_full_bank_details = ?,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(nextFullName, nextEmail, nextMobile, nextRole, nextSubRole, nextIsActive, nextWorkerId, nextCanViewFullBank, userId);

      if (new_password && typeof new_password === 'string' && new_password.length >= 8) {
        const hash = hashPassword(new_password);
        db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hash, userId);
      }

      if (nextIsActive === 0) {
        revokeAllUserSessions(userId);
      }

      if (nextRole === 'manager' && Array.isArray(work_order_ids)) {
        syncUserWorkOrders(userId, work_order_ids, nextSubRole, req.user?.id ?? null);
      }
    })();

    const actionType =
      nextIsActive === 0 && existing.is_active === 1
        ? 'USER_DEACTIVATED'
        : nextIsActive === 1 && existing.is_active === 0
        ? 'USER_RECOVERED'
        : 'USER_UPDATED';
    logActivity(
      req.user,
      actionType,
      'Users',
      userId,
      actionType === 'USER_DEACTIVATED'
        ? `Deactivated account #${userId} (${nextEmail || nextFullName})`
        : actionType === 'USER_RECOVERED'
        ? `Recovered & reactivated account #${userId} (${nextEmail || nextFullName})`
        : `Updated user #${userId} (${nextFullName})`
    );
    res.json({ ok: true });
  } catch (err: unknown) {
    if (err instanceof Error && err.message.startsWith('LIMIT_EXCEEDED:')) {
      res.status(400).json({ error: err.message.replace('LIMIT_EXCEEDED:', '') });
      return;
    }
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      res.status(409).json({ error: 'Email already in use by another account' });
      return;
    }
    res.status(400).json({ error: 'Failed to update user account' });
  }
});

// Admin dedicated Old / Deactivated User Account Recovery endpoint
authUsersRouter.post('/users/:id/recover', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const userId = Number(req.params.id);
  const { new_password = '', role, worker_id = null, work_order_ids, reason = '' } = req.body ?? {};

  const existing = db
    .prepare(`SELECT id, full_name, email, role, sub_role, is_active, worker_id FROM users WHERE id = ?`)
    .get(userId) as
    | { id: number; full_name: string; email: string; role: UserRole; sub_role: string; is_active: number; worker_id: number | null }
    | undefined;

  if (!existing) {
    res.status(404).json({ error: 'User account not found' });
    return;
  }

  if (new_password && (typeof new_password !== 'string' || new_password.length < 8)) {
    res.status(400).json({ error: 'Optional new password must be at least 8 characters long' });
    return;
  }

  const finalRole: UserRole = ['admin', 'manager', 'staff'].includes(role) ? role : existing.role;

  db.transaction(() => {
    db.prepare(
      `UPDATE users
       SET is_active = 1,
           role = ?,
           worker_id = ?,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(finalRole, finalRole === 'staff' && worker_id ? Number(worker_id) : finalRole === 'staff' ? existing.worker_id : null, userId);

    if (new_password && typeof new_password === 'string' && new_password.length >= 8) {
      const hash = hashPassword(new_password);
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hash, userId);
    }

    if (finalRole === 'manager' && Array.isArray(work_order_ids)) {
      syncUserWorkOrders(userId, work_order_ids, existing.sub_role || '', req.user?.id ?? null);
    }
  })();

  const note = String(reason || '').trim();
  logActivity(
    req.user,
    'USER_RECOVERED',
    'Users',
    userId,
    `Admin recovered old account ${existing.full_name} (${existing.email})${new_password ? ' with password reset' : ''}${note ? `. Note: ${note}` : ''}`
  );
  res.json({ ok: true });
});
