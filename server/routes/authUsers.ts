import crypto from 'crypto';
import { Router } from 'express';
import { db } from '../db.ts';
import {
  buildEnrichedAuthUser,
  buildWorkOrderScopeSql,
  canAccessContract,
  checkLoginThrottle,
  clearFailedLogins,
  clearSessionCookie,
  createSession,
  extractSessionTokenHash,
  generateNextStaffCode,
  getClientIp,
  hasAnyAdmin,
  hashOpaqueToken,
  hashOtp,
  hashPassword,
  isDatabaseUnavailableError,
  logActivity,
  maskAadhaarNumber,
  rateLimitMiddleware,
  recordFailedLogin,
  requireAuth,
  requireRole,
  resolveSupervisorContext,
  resolveUserFromAuthHeader,
  revokeAllUserSessions,
  revokeSession,
  rotateSession,
  sanitizeLoginIdentifier,
  setSessionCookie,
  verifyPassword,
  verifyPasswordAsync,
  type AuthedRequest,
  type UserRole,
} from '../auth.ts';
import { buildUserNotifications, buildUserRecentWork } from './financeDocs.ts';
import {
  buildOtpAuthUri,
  decryptMfaSecret,
  encryptMfaSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  validateStrongPassword,
  verifyAndConsumeRecoveryCode,
  verifyTotpCode,
} from '../totp.ts';
import { memoryUpload, savePrivateFile } from '../fileStorage.ts';
import { mergeBoolInt, mergeEnum, mergeNullableId, mergeText, parseClearFields } from '../safeUpdate.ts';
import {
  evaluateWorkerDuplicateAgainstDb,
  upsertWorkerDuplicateReview,
} from '../workerDuplicateDetector.ts';
import {
  BOOTSTRAP_ADMIN_EMAILS,
  verifyFirebaseIdToken,
} from './cloudSync.ts';
import { getOrCreateCloudUser, isCloudAdminEmail } from '../../src/db/users.ts';

export const authUsersRouter = Router();

const AUTH_RATE_LIMIT_MAX = Math.max(5, Number(process.env.AUTH_RATE_LIMIT_MAX) || 15);
const loginRateLimit = rateLimitMiddleware('login', AUTH_RATE_LIMIT_MAX, 60 * 1000);
const mfaRateLimit = rateLimitMiddleware('mfa_verify', 10, 5 * 60 * 1000);
const otpRateLimit = rateLimitMiddleware('otp', 8, 5 * 60 * 1000);
const regRateLimit = rateLimitMiddleware('register', 10, 10 * 60 * 1000);

function maskTail(raw: unknown, keep = 4): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.length <= keep) return '*'.repeat(s.length);
  return `${'X'.repeat(Math.max(4, s.length - keep))}${s.slice(-keep)}`;
}

// Public auth status check (supports ?include_user=1 to avoid a separate /auth/me round trip on startup)
authUsersRouter.get('/auth/status', (req: AuthedRequest, res) => {
  try {
    const needsAdminSetup = !hasAnyAdmin();
    if (req.query?.include_user === '1') {
      const user = resolveUserFromAuthHeader(req);
      res.json({
        needsAdminSetup,
        authenticated: Boolean(user),
        user: user || null,
      });
      return;
    }
    res.json({ needsAdminSetup });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({
        error: 'Database is temporarily busy or unavailable. Please try again in a moment.',
        code: 'DB_UNAVAILABLE',
      });
      return;
    }
    res.status(500).json({
      error: 'Unable to check authentication status right now. Please retry.',
      code: 'SERVER_ERROR',
    });
  }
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
  const allowDevPreview = !smsConfigured && process.env.NODE_ENV !== 'production';
  res.json({
    ok: true,
    expiresInSeconds: 600,
    deliveryMode: smsConfigured ? 'sms' : 'preview',
    ...(allowDevPreview ? { previewOtp: code } : {}),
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
  const safeRow = {
    ...(row as Record<string, unknown>),
    bank_account_number: maskTail((row as Record<string, unknown>).bank_account_number, 4),
    pan_number: maskTail((row as Record<string, unknown>).pan_number, 4),
    uan_number: maskTail((row as Record<string, unknown>).uan_number, 4),
    esic_ip_number: maskTail((row as Record<string, unknown>).esic_ip_number, 4),
  };
  res.json({ registration: safeRow });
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
  const cleanDob = String(date_of_birth || '').trim();
  const reg = db
    .prepare(`SELECT * FROM staff_registrations WHERE id = ? AND mobile = ?`)
    .get(Number(registration_id), cleanMobile) as
    | { id: number; full_name: string; status: string; date_of_birth: string }
    | undefined;

  if (!reg) {
    res.status(404).json({ error: 'Registration application not found' });
    return;
  }
  if (reg.date_of_birth && (!cleanDob || reg.date_of_birth !== cleanDob)) {
    res.status(403).json({ error: 'Date of Birth is required and must match this registration' });
    return;
  }
  if (reg.status !== 'Correction Requested') {
    res.status(409).json({ error: 'Corrections can only be resubmitted when status is Correction Requested' });
    return;
  }

  const ignoreMasked = (val: unknown) => {
    if (val === undefined || val === null) return null;
    const s = String(val).trim();
    if (!s || /^X{3,}/i.test(s)) return null;
    return s;
  };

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
    ignoreMasked(pan_number)?.toUpperCase() ?? null,
    ignoreMasked(bank_account_number),
    bank_ifsc !== undefined ? String(bank_ifsc).trim().toUpperCase() : null,
    bank_name !== undefined ? String(bank_name).trim() : null,
    ignoreMasked(uan_number),
    ignoreMasked(esic_ip_number),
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

// ================= PUBLIC OLD USER ACCOUNT RECOVERY (NON-ADMIN, SMS GATEWAY REQUIRED) =================

authUsersRouter.post('/public/account-recovery/send-otp', otpRateLimit, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const mobile = String(req.body?.mobile || '').replace(/\s+/g, '').trim();

  if (!email || !mobile) {
    res.status(400).json({ error: 'Enter both your registered email address and mobile number' });
    return;
  }

  const smsConfigured = Boolean(process.env.SMS_GATEWAY_URL);
  if (!smsConfigured) {
    res.status(503).json({
      error:
        'Self-service SMS recovery is not configured on this server. Please contact your Company Administrator to reset your password.',
    });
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

  // Never allow public unauthenticated self-service recovery for Admin accounts, and never enumerate accounts
  if (userRow && userRow.role !== 'admin') {
    const code = String(crypto.randomInt(100000, 999999));
    const otpHash = hashOtp(`${email}|${mobile}`, code);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

    db.prepare(`DELETE FROM otp_verifications WHERE mobile = ? AND purpose = 'account_recovery'`).run(mobile);
    db.prepare(
      `INSERT INTO otp_verifications (mobile, purpose, otp_hash, attempts, verified, expires_at)
       VALUES (?, 'account_recovery', ?, 0, 0, ?)`
    ).run(mobile, otpHash, expiresAt);

    logActivity(null, 'ACCOUNT_RECOVERY_OTP_REQUESTED', 'Auth', userRow.id, `Recovery OTP generated for non-admin account`);
  }

  res.json({
    ok: true,
    expiresInSeconds: 600,
    deliveryMode: 'sms',
    message: 'If a matching non-admin account exists, a 6-digit recovery OTP has been sent to the registered mobile number.',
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
  const pwdCheck = validateStrongPassword(newPassword, false);
  if (!pwdCheck.valid) {
    res.status(400).json({ error: pwdCheck.error });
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

  if (!userRow || userRow.role === 'admin') {
    res.status(400).json({ error: 'Invalid or expired recovery request' });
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
    res.status(400).json({ error: 'Invalid or expired recovery OTP. Please request a new OTP.' });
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
        ? 'Your password has been reset, but your account is currently deactivated. Ask your Administrator to reactivate it.'
        : 'Your account password has been updated. You can now sign in with your new password.',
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
  const pwdCheck = validateStrongPassword(String(password || ''), true);
  if (!pwdCheck.valid) {
    res.status(400).json({ error: pwdCheck.error });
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
    const { token, expiresAt, ttlHours } = createSession(user);
    setSessionCookie(req, res, token, ttlHours);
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

authUsersRouter.post('/auth/login', loginRateLimit, async (req: AuthedRequest, res) => {
  const { email, identifier, password, portal } = req.body ?? {};
  const loginKey = sanitizeLoginIdentifier(identifier || email || '');
  const normalizedKey = loginKey.toLowerCase();
  const cleanedMobile = loginKey.replace(/[\s\-()+]+/g, '');
  const mobileDigits = loginKey.replace(/\D/g, '');
  const mobileLast10 = mobileDigits.length >= 10 && mobileDigits.length <= 13 ? mobileDigits.slice(-10) : '';
  const upperCode = loginKey.toUpperCase();
  const clientIp = getClientIp(req);

  if (!loginKey || !password || typeof password !== 'string') {
    res.status(400).json({
      error: 'Email, mobile number, or Worker ID and password are required',
      code: 'MISSING_CREDENTIALS',
    });
    return;
  }
  if (!['admin', 'manager', 'hr', 'staff'].includes(portal)) {
    res.status(400).json({
      error: 'Invalid login portal selected',
      code: 'INVALID_PORTAL',
    });
    return;
  }

  try {
    const throttle = checkLoginThrottle(clientIp, normalizedKey);
    if (!throttle.allowed) {
      const mins = Math.ceil((throttle.retryAfterSec || 60) / 60);
      res.setHeader('Retry-After', String(throttle.retryAfterSec || 60));
      res.status(429).json({
        error: `Too many failed login attempts. Please wait ${mins} minute(s) before trying again.`,
        code: 'LOGIN_LOCKED',
        retry_after_seconds: throttle.retryAfterSec || 60,
      });
      return;
    }
    if (throttle.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, throttle.delayMs));
    }

    const failGeneric = (auditDetail: string, targetUserId: number | string = '') => {
      const outcome = recordFailedLogin(clientIp, normalizedKey);
      logActivity(
        null,
        outcome.locked ? 'AUTH_LOCKOUT_TRIGGERED' : 'LOGIN_FAILED',
        'Auth',
        targetUserId,
        `${auditDetail} (portal=${portal}, ip=${clientIp}, failures=${outcome.failedCount})`
      );
      if (outcome.locked) {
        res.status(429).json({
          error: `Too many failed login attempts. Access is temporarily locked for ${outcome.lockoutMinutes} minutes.`,
          code: 'LOGIN_LOCKED',
        });
        return;
      }
      res.status(401).json({
        error: 'Invalid login credentials. Please check your email or mobile number and password.',
        code: 'INVALID_CREDENTIALS',
      });
    };

    type LoginUserRow = {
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
      mfa_enabled_flag: number;
    };

    const userSelectFrom = `
      SELECT u.id, u.full_name, u.email, u.mobile, u.password_hash, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code,
             COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details,
             COALESCE(u.admin_otp_enabled, 1) as admin_otp_enabled,
             COALESCE(u.mobile_verified, 0) as mobile_verified,
             COALESCE(m.is_enabled, 0) as mfa_enabled_flag
      FROM users u
      LEFT JOIN admin_mfa_configs m ON m.user_id = u.id`;

    const resolvePortalForRow = (r: LoginUserRow): 'admin' | 'manager' | 'hr' | 'staff' => {
      if (r.role === 'admin') return 'admin';
      if (r.role === 'manager' && /\bhr\b/i.test(r.sub_role || '')) return 'hr';
      if (r.role === 'manager') return 'manager';
      return 'staff';
    };

    const isAllowedForSelectedPortal = (r: LoginUserRow): boolean => {
      const actual = resolvePortalForRow(r);
      return actual === portal || (actual === 'admin' && portal === 'manager');
    };

    const candidatesById = new Map<number, LoginUserRow>();
    const addCandidates = (rows: LoginUserRow[]) => {
      for (const r of rows) {
        if (!candidatesById.has(r.id)) {
          candidatesById.set(r.id, r);
        }
      }
    };

    // 1. Indexed fast-path lookup (1 single SQL query for standard email or staff_code logins)
    if (loginKey.includes('@')) {
      addCandidates(
        db
          .prepare(`${userSelectFrom} WHERE u.email = ? COLLATE NOCASE ORDER BY u.is_active DESC, u.id ASC LIMIT 10`)
          .all(normalizedKey) as LoginUserRow[]
      );
    } else if (/^[A-Za-z]{2,}-\d{4}-\d+/.test(loginKey)) {
      addCandidates(
        db
          .prepare(`${userSelectFrom} WHERE u.staff_code = ? ORDER BY u.is_active DESC, u.id ASC LIMIT 10`)
          .all(upperCode) as LoginUserRow[]
      );
    }

    // 2. Normalized fallback for trimmed/whitespace emails, formatted mobiles (+91, spaces, hyphens, parentheses), or staff codes
    if (candidatesById.size === 0) {
      addCandidates(
        db
          .prepare(
            `${userSelectFrom}
             WHERE LOWER(TRIM(REPLACE(REPLACE(u.email, char(160), ' '), char(9), ''))) = ?
                OR (u.mobile != '' AND REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(u.mobile), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') = ?)
                OR (u.staff_code != '' AND UPPER(TRIM(u.staff_code)) = ?)
             ORDER BY u.is_active DESC, u.id ASC
             LIMIT 10`
          )
          .all(normalizedKey, cleanedMobile, upperCode) as LoginUserRow[]
      );
    }

    // 3. Last-10-digit mobile fallback (handles +91 / 0-prefix / hyphenated / spaced / parenthesized stored numbers reliably)
    if (mobileLast10 && (candidatesById.size === 0 || !Array.from(candidatesById.values()).some((c) => isAllowedForSelectedPortal(c)))) {
      const mobileCandidates = db
        .prepare(
          `${userSelectFrom}
           WHERE u.mobile != ''
             AND REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(u.mobile, ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') LIKE ?
           ORDER BY u.is_active DESC, u.id ASC
           LIMIT 25`
        )
        .all(`%${mobileLast10}`) as LoginUserRow[];

      const exactMobileMatched = mobileCandidates.filter((u) => {
        const d = String(u.mobile || '').replace(/\D/g, '');
        return d.length >= 10 && d.slice(-10) === mobileLast10;
      });
      addCandidates(exactMobileMatched);
    }

    // 4. Linked Cloud Admin email fallback (e.g. verified owner Gmail linked in cloud_users / bootstrap list)
    // Still enforces full scrypt password verification against the existing Admin account without modifying it
    if (candidatesById.size === 0 && loginKey.includes('@') && (portal === 'admin' || portal === 'manager')) {
      const isLinkedCloudAdmin =
        BOOTSTRAP_ADMIN_EMAILS.has(normalizedKey) || (await isCloudAdminEmail(normalizedKey));
      if (isLinkedCloudAdmin) {
        addCandidates(
          db
            .prepare(`${userSelectFrom} WHERE u.role = 'admin' AND u.is_active = 1 ORDER BY u.id ASC LIMIT 5`)
            .all() as LoginUserRow[]
        );
      }
    }

    const candidates = Array.from(candidatesById.values()).sort((a, b) => {
      const aPortalOk = isAllowedForSelectedPortal(a) ? 0 : 1;
      const bPortalOk = isAllowedForSelectedPortal(b) ? 0 : 1;
      if (aPortalOk !== bPortalOk) return aPortalOk - bPortalOk;
      if (b.is_active !== a.is_active) return b.is_active - a.is_active;
      return a.id - b.id;
    });

    if (candidates.length === 0) {
      if (portal === 'staff') {
        const pendingReg = db
          .prepare(
            `SELECT status FROM staff_registrations
             WHERE TRIM(email) = ? COLLATE NOCASE
                OR REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(TRIM(mobile), ' ', ''), '-', ''), '(', ''), ')', ''), '+', '') = ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(normalizedKey, cleanedMobile) as { status: string } | undefined;
        if (pendingReg && pendingReg.status !== 'Approved') {
          res.status(403).json({
            error: `Your Worker registration is currently "${pendingReg.status}". Login activates after approval.`,
            code: 'REGISTRATION_PENDING',
          });
          return;
        }
      }
      failGeneric('Unknown account or invalid identifier');
      return;
    }

    // Verify password against matching candidates (prioritizing active, portal-compatible accounts)
    let matchedRow: LoginUserRow | undefined;
    let firstVerifiedFallback: LoginUserRow | undefined;
    for (const candidate of candidates) {
      if (await verifyPasswordAsync(password, candidate.password_hash)) {
        if (!firstVerifiedFallback) firstVerifiedFallback = candidate;
        if (candidate.is_active && isAllowedForSelectedPortal(candidate)) {
          matchedRow = candidate;
          break;
        }
      }
    }

    const row = matchedRow || firstVerifiedFallback;
    if (!row) {
      failGeneric('Invalid password', candidates[0].id);
      return;
    }

    // Password is verified — safe to give clear guidance for deactivated accounts or wrong portal tab without leaking accounts to unauthenticated callers
    if (!row.is_active) {
      logActivity(null, 'LOGIN_DEACTIVATED', 'Auth', row.id, `Attempted login to deactivated account (portal=${portal}, ip=${clientIp})`);
      res.status(403).json({
        error: 'Your account is currently deactivated. Please contact the Administrator.',
        code: 'ACCOUNT_DEACTIVATED',
      });
      return;
    }

    const actualPortal = resolvePortalForRow(row);
    const isHiddenAdminViaStaffPortal = actualPortal === 'admin' && portal === 'manager';

    if (actualPortal !== portal && !isHiddenAdminViaStaffPortal) {
      // Keep non-admin accounts strictly blocked from the restricted Admin login portal
      // and never leak Admin account existence from HR/Worker tabs
      if (actualPortal === 'admin' || portal === 'admin') {
        failGeneric(`Restricted portal mismatch (selected=${portal}, actual=${actualPortal})`, row.id);
        return;
      }

      clearFailedLogins(clientIp, normalizedKey);
      logActivity(
        null,
        'LOGIN_PORTAL_MISMATCH',
        'Auth',
        row.id,
        `Portal mismatch after valid password (selected=${portal}, expected=${actualPortal}, ip=${clientIp})`
      );
      const portalLabel =
        actualPortal === 'hr'
          ? 'HR Login'
          : actualPortal === 'manager'
          ? 'Staff Login'
          : 'Worker Login';
      const message = `This account belongs to ${portalLabel}. Please switch to the ${portalLabel} tab to sign in.`;
      res.status(403).json({
        error: message,
        code: 'PORTAL_MISMATCH',
        expected_portal: actualPortal,
      });
      return;
    }

    // Credentials valid — clear failed login buckets only if prior failure records exist
    if (throttle.hasRecords) {
      clearFailedLogins(clientIp, normalizedKey);
    }
    const user = buildEnrichedAuthUser(row);

    // If Admin has TOTP Authenticator MFA enabled, require second factor before issuing full session
    if (user.role === 'admin' && user.mfa_enabled) {
      const rawChallenge = crypto.randomBytes(32).toString('base64url');
      const challengeHash = hashOpaqueToken(`mfa:${rawChallenge}`);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      db.prepare(`DELETE FROM admin_mfa_challenges WHERE user_id = ? AND consumed = 0`).run(user.id);
      db.prepare(
        `INSERT INTO admin_mfa_challenges (challenge_hash, user_id, attempts, consumed, expires_at)
         VALUES (?, ?, 0, 0, ?)`
      ).run(challengeHash, user.id, expiresAt);
      logActivity(user, 'ADMIN_MFA_CHALLENGE_ISSUED', 'Auth', user.id, `MFA verification required (ip=${clientIp})`);
      res.json({
        mfa_required: true,
        mfa_challenge_token: rawChallenge,
        expires_in_seconds: 300,
      });
      return;
    }

    // Rotate any existing session token sent in Authorization header or cookie without extra JOIN query
    const prevTokenHash = extractSessionTokenHash(req);
    const { token, expiresAt, ttlHours } = rotateSession(user, prevTokenHash);
    setSessionCookie(req, res, token, ttlHours);
    logActivity(
      user,
      user.role === 'admin' ? 'ADMIN_LOGIN_SUCCESS' : 'LOGIN',
      'Auth',
      user.id,
      `Signed in via ${portal} portal (ip=${clientIp})`
    );
    res.json({ token, expiresAt, user });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      console.error('[auth/login] database unavailable:', err instanceof Error ? err.message : 'db_error');
      res.status(503).json({
        error: 'Database is temporarily busy or unavailable. Please wait a moment and try again.',
        code: 'DB_UNAVAILABLE',
      });
      return;
    }
    console.error('[auth/login] unexpected error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: 'Authentication service encountered a temporary server error. Please try again.',
      code: 'SERVER_ERROR',
    });
  }
});

// Cryptographically verified Google Sign-In strictly for authorized Administrators
authUsersRouter.post('/auth/google-admin-login', loginRateLimit, async (req: AuthedRequest, res) => {
  const rawToken = String(req.body?.id_token || '').trim();
  const clientIp = getClientIp(req);

  if (!rawToken || rawToken.length < 20) {
    res.status(400).json({
      error: 'Verified Google sign-in token is required.',
      code: 'MISSING_GOOGLE_TOKEN',
    });
    return;
  }

  try {
    const verified = await verifyFirebaseIdToken(rawToken);
    if (!verified || !verified.email || !verified.emailVerified) {
      logActivity(null, 'ADMIN_GOOGLE_LOGIN_FAILED', 'Auth', '', `Invalid or unverified Google ID token (ip=${clientIp})`);
      res.status(401).json({
        error: 'Google account verification failed or email is not verified. Please sign in again.',
        code: 'INVALID_GOOGLE_TOKEN',
      });
      return;
    }

    const verifiedEmail = verified.email.trim().toLowerCase();
    type AdminJoinRow = {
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
      mfa_enabled_flag: number;
    };

    const adminSelectFrom = `
      SELECT u.id, u.full_name, u.email, u.mobile, u.role, u.sub_role, u.is_active, u.worker_id, u.staff_code,
             COALESCE(u.can_view_full_bank_details, 0) as can_view_full_bank_details,
             COALESCE(u.admin_otp_enabled, 1) as admin_otp_enabled,
             COALESCE(u.mobile_verified, 0) as mobile_verified,
             COALESCE(m.is_enabled, 0) as mfa_enabled_flag
      FROM users u
      LEFT JOIN admin_mfa_configs m ON m.user_id = u.id`;

    // 1. Direct match against active Admin row in SQLite
    let adminRow = db
      .prepare(`${adminSelectFrom} WHERE u.email = ? COLLATE NOCASE AND u.role = 'admin' ORDER BY u.is_active DESC, u.id ASC LIMIT 1`)
      .get(verifiedEmail) as AdminJoinRow | undefined;

    // 2. Authorized Cloud Admin match (cloud_users role='admin' or bootstrap owner email) mapped to existing active primary Admin account
    if (!adminRow) {
      const authorizedCloudAdmin =
        BOOTSTRAP_ADMIN_EMAILS.has(verifiedEmail) || (await isCloudAdminEmail(verifiedEmail));
      if (authorizedCloudAdmin) {
        adminRow = db
          .prepare(`${adminSelectFrom} WHERE u.role = 'admin' AND u.is_active = 1 ORDER BY u.id ASC LIMIT 1`)
          .get() as AdminJoinRow | undefined;
      }
    }

    if (!adminRow) {
      logActivity(
        null,
        'ADMIN_GOOGLE_LOGIN_DENIED',
        'Auth',
        '',
        `Unauthorized Google account attempted Admin login: ${verifiedEmail} (ip=${clientIp})`
      );
      res.status(403).json({
        error: `Google account "${verifiedEmail}" is not authorized for Administrator access.`,
        code: 'UNAUTHORIZED_ADMIN_GOOGLE',
      });
      return;
    }

    if (!adminRow.is_active) {
      logActivity(null, 'LOGIN_DEACTIVATED', 'Auth', adminRow.id, `Deactivated Admin attempted Google login (ip=${clientIp})`);
      res.status(403).json({
        error: 'This Administrator account is currently deactivated.',
        code: 'ACCOUNT_DEACTIVATED',
      });
      return;
    }

    void getOrCreateCloudUser(verified.uid, verifiedEmail, 'admin').catch(() => {});
    clearFailedLogins(clientIp, verifiedEmail);
    clearFailedLogins(clientIp, adminRow.email);

    const user = buildEnrichedAuthUser(adminRow);

    if (user.mfa_enabled) {
      const rawChallenge = crypto.randomBytes(32).toString('base64url');
      const challengeHash = hashOpaqueToken(`mfa:${rawChallenge}`);
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
      db.prepare(`DELETE FROM admin_mfa_challenges WHERE user_id = ? AND consumed = 0`).run(user.id);
      db.prepare(
        `INSERT INTO admin_mfa_challenges (challenge_hash, user_id, attempts, consumed, expires_at)
         VALUES (?, ?, 0, 0, ?)`
      ).run(challengeHash, user.id, expiresAt);
      logActivity(
        user,
        'ADMIN_MFA_CHALLENGE_ISSUED',
        'Auth',
        user.id,
        `MFA verification required after verified Google Admin sign-in (${verifiedEmail}, ip=${clientIp})`
      );
      res.json({
        mfa_required: true,
        mfa_challenge_token: rawChallenge,
        expires_in_seconds: 300,
      });
      return;
    }

    const prevTokenHash = extractSessionTokenHash(req);
    const { token, expiresAt, ttlHours } = rotateSession(user, prevTokenHash);
    setSessionCookie(req, res, token, ttlHours);
    logActivity(
      user,
      'ADMIN_GOOGLE_LOGIN_SUCCESS',
      'Auth',
      user.id,
      `Signed in via verified Google Admin account (${verifiedEmail}, ip=${clientIp})`
    );
    res.json({ token, expiresAt, user });
  } catch (err) {
    if (isDatabaseUnavailableError(err)) {
      res.status(503).json({
        error: 'Database is temporarily busy or unavailable. Please wait a moment and try again.',
        code: 'DB_UNAVAILABLE',
      });
      return;
    }
    console.error('[auth/google-admin-login] unexpected error:', err instanceof Error ? err.message : 'unknown');
    res.status(500).json({
      error: 'Google Administrator sign-in encountered a temporary server error. Please try again.',
      code: 'SERVER_ERROR',
    });
  }
});

// Consolidated post-login workspace bootstrap (replaces 5 separate startup requests with 1 fast call)
authUsersRouter.get('/auth/bootstrap', requireAuth, (req: AuthedRequest, res) => {
  const user = req.user!;
  const notif = buildUserNotifications(req);
  const recentWork = buildUserRecentWork(user);

  let pendingAttendanceApprovalCount = 0;
  let pendingLeaveCount = 0;
  let statutoryConfig: {
    company_name?: string;
    company_address?: string;
    contractor_pf_code?: string;
    contractor_esic_code?: string;
    labour_license_no?: string;
    iocl_vendor_code?: string;
  } | null = null;

  if (user.role === 'admin') {
    pendingAttendanceApprovalCount = (
      db
        .prepare(
          `SELECT COUNT(*) as c FROM (
             SELECT a.location_id, COALESCE(a.contract_id, w.contract_id, 0) as cid, substr(a.attendance_date, 1, 7) as m
             FROM attendance a
             JOIN workers w ON w.id = a.worker_id
             WHERE a.approval_status = 'Submitted'
             GROUP BY a.location_id, COALESCE(a.contract_id, w.contract_id, 0), substr(a.attendance_date, 1, 7)
           )`
        )
        .get() as { c: number }
    ).c;
  }

  if (user.role === 'admin' || user.role === 'manager') {
    if (user.role === 'admin') {
      pendingLeaveCount = (
        db
          .prepare(`SELECT COUNT(*) as c FROM worker_leave_requests WHERE is_deleted = 0 AND status = 'Pending'`)
          .get() as { c: number }
      ).c;
    } else {
      const lvParams: unknown[] = [];
      const lvClause = buildWorkOrderScopeSql(user, 'w.contract_id', lvParams);
      pendingLeaveCount = (
        db
          .prepare(
            `SELECT COUNT(*) as c
             FROM worker_leave_requests lr
             LEFT JOIN workers w ON w.id = lr.worker_id
             WHERE lr.is_deleted = 0 AND lr.status = 'Pending' AND ${lvClause}`
          )
          .get(...lvParams) as { c: number }
      ).c;
    }

    const sc = db
      .prepare(
        `SELECT company_name, company_address, contractor_pf_code, contractor_esic_code, labour_license_no, iocl_vendor_code
         FROM statutory_configs
         WHERE location_id IS NULL
         ORDER BY id ASC
         LIMIT 1`
      )
      .get() as typeof statutoryConfig;
    statutoryConfig = sc || {
      company_name: 'M/S GULSHAN KUMAR',
      company_address: 'Industrial Painting, Blasting & Workforce Contractor',
    };
  }

  res.json({
    alerts: notif.alerts,
    alert_count: notif.count,
    recent_work: recentWork,
    pending_attendance_approval_count: pendingAttendanceApprovalCount,
    pending_leave_count: pendingLeaveCount,
    statutory_config: statutoryConfig,
  });
});

// ================= ADMIN TOTP MFA (AUTHENTICATOR APP + RECOVERY CODES) =================

authUsersRouter.post('/auth/mfa/login-verify', mfaRateLimit, async (req: AuthedRequest, res) => {
  const challengeToken = String(req.body?.mfa_challenge_token || '').trim();
  const rawCode = String(req.body?.code || '').trim();
  const clientIp = getClientIp(req);

  if (!challengeToken || !rawCode) {
    res.status(400).json({ error: 'Verification challenge and authenticator or recovery code are required' });
    return;
  }

  const challengeHash = hashOpaqueToken(`mfa:${challengeToken}`);
  const challenge = db
    .prepare(
      `SELECT id, user_id, attempts, consumed, expires_at
       FROM admin_mfa_challenges
       WHERE challenge_hash = ?`
    )
    .get(challengeHash) as
    | { id: number; user_id: number; attempts: number; consumed: number; expires_at: string }
    | undefined;

  if (!challenge || challenge.consumed === 1 || new Date(challenge.expires_at).getTime() <= Date.now()) {
    res.status(401).json({ error: 'MFA verification session expired. Please sign in again.' });
    return;
  }

  if (challenge.attempts >= 5) {
    db.prepare(`UPDATE admin_mfa_challenges SET consumed = 1 WHERE id = ?`).run(challenge.id);
    logActivity(null, 'ADMIN_MFA_LOCKED', 'Auth', challenge.user_id, `MFA challenge exhausted (ip=${clientIp})`);
    res.status(429).json({ error: 'Too many invalid verification attempts. Please sign in again.' });
    return;
  }

  const mfaCfg = db
    .prepare(`SELECT totp_secret_enc, is_enabled, recovery_codes_json FROM admin_mfa_configs WHERE user_id = ?`)
    .get(challenge.user_id) as
    | { totp_secret_enc: string; is_enabled: number; recovery_codes_json: string }
    | undefined;

  const userRow = db
    .prepare(
      `SELECT id, full_name, email, mobile, role, sub_role, is_active, worker_id, staff_code,
              COALESCE(can_view_full_bank_details, 0) as can_view_full_bank_details,
              COALESCE(admin_otp_enabled, 1) as admin_otp_enabled,
              COALESCE(mobile_verified, 0) as mobile_verified
       FROM users WHERE id = ? AND role = 'admin' AND is_active = 1`
    )
    .get(challenge.user_id) as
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
        can_view_full_bank_details: number;
        admin_otp_enabled: number;
        mobile_verified: number;
      }
    | undefined;

  if (!mfaCfg || !mfaCfg.is_enabled || !userRow) {
    res.status(401).json({ error: 'MFA verification unavailable. Please sign in again.' });
    return;
  }

  const secret = decryptMfaSecret(mfaCfg.totp_secret_enc);
  let verified = verifyTotpCode(secret, rawCode);
  let recoveryUsed = false;
  let remainingRecoveryCodes: string[] = [];

  try {
    const parsed = JSON.parse(mfaCfg.recovery_codes_json || '[]');
    if (Array.isArray(parsed)) remainingRecoveryCodes = parsed.map(String);
  } catch {
    remainingRecoveryCodes = [];
  }

  if (!verified && rawCode.replace(/\s+/g, '').length >= 8) {
    const rec = verifyAndConsumeRecoveryCode(rawCode, remainingRecoveryCodes);
    if (rec.valid) {
      verified = true;
      recoveryUsed = true;
      remainingRecoveryCodes = rec.remaining;
    }
  }

  if (!verified) {
    db.prepare(`UPDATE admin_mfa_challenges SET attempts = attempts + 1 WHERE id = ?`).run(challenge.id);
    logActivity(
      null,
      'ADMIN_MFA_LOGIN_FAILED',
      'Auth',
      userRow.id,
      `Invalid MFA code entered (attempt ${challenge.attempts + 1}/5, ip=${clientIp})`
    );
    res.status(401).json({ error: 'Invalid authenticator code or recovery code' });
    return;
  }

  db.transaction(() => {
    db.prepare(`UPDATE admin_mfa_challenges SET consumed = 1 WHERE id = ?`).run(challenge.id);
    db.prepare(
      `UPDATE admin_mfa_configs
       SET recovery_codes_json = ?,
           last_verified_at = datetime('now'),
           failed_attempts = 0,
           locked_until = NULL,
           updated_at = datetime('now')
       WHERE user_id = ?`
    ).run(JSON.stringify(remainingRecoveryCodes), userRow.id);
  })();

  const user = buildEnrichedAuthUser(userRow);
  const { token, expiresAt, ttlHours } = rotateSession(user, null);
  setSessionCookie(req, res, token, ttlHours);
  logActivity(
    user,
    'ADMIN_MFA_LOGIN_SUCCESS',
    'Auth',
    user.id,
    `Admin signed in with ${recoveryUsed ? 'single-use recovery code' : 'TOTP authenticator'} (ip=${clientIp})`
  );
  res.json({
    token,
    expiresAt,
    user,
    recovery_code_used: recoveryUsed,
    recovery_codes_remaining: remainingRecoveryCodes.length,
  });
});

authUsersRouter.get('/auth/mfa/status', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const row = db
    .prepare(
      `SELECT is_enabled, enrolled_at, last_verified_at, recovery_codes_json,
              CASE WHEN pending_secret_enc != '' THEN 1 ELSE 0 END as has_pending
       FROM admin_mfa_configs WHERE user_id = ?`
    )
    .get(req.user!.id) as
    | {
        is_enabled: number;
        enrolled_at: string | null;
        last_verified_at: string | null;
        recovery_codes_json: string;
        has_pending: number;
      }
    | undefined;

  let remaining = 0;
  try {
    const parsed = JSON.parse(row?.recovery_codes_json || '[]');
    if (Array.isArray(parsed)) remaining = parsed.length;
  } catch {
    remaining = 0;
  }

  res.json({
    enabled: Number(row?.is_enabled || 0) === 1,
    has_pending: Number(row?.has_pending || 0) === 1,
    enrolled_at: row?.enrolled_at || null,
    last_verified_at: row?.last_verified_at || null,
    recovery_codes_remaining: remaining,
  });
});

authUsersRouter.post('/auth/mfa/setup', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const secret = generateTotpSecret();
  const encrypted = encryptMfaSecret(secret);
  const otpauthUri = buildOtpAuthUri(req.user!.email, secret, 'GK CMS');

  db.prepare(
    `INSERT INTO admin_mfa_configs (user_id, pending_secret_enc, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(user_id) DO UPDATE SET
       pending_secret_enc = excluded.pending_secret_enc,
       updated_at = datetime('now')`
  ).run(req.user!.id, encrypted);

  logActivity(req.user, 'ADMIN_MFA_SETUP_STARTED', 'Auth', req.user!.id, 'Initiated TOTP authenticator enrollment');
  res.json({
    ok: true,
    secret,
    otpauth_uri: otpauthUri,
    issuer: 'GK CMS',
    account: req.user!.email,
  });
});

authUsersRouter.post('/auth/mfa/verify-setup', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const code = String(req.body?.code || '').trim();
  const row = db
    .prepare(`SELECT pending_secret_enc FROM admin_mfa_configs WHERE user_id = ?`)
    .get(req.user!.id) as { pending_secret_enc?: string } | undefined;

  if (!row?.pending_secret_enc) {
    res.status(400).json({ error: 'No pending MFA setup found. Start setup first.' });
    return;
  }

  const secret = decryptMfaSecret(row.pending_secret_enc);
  if (!verifyTotpCode(secret, code)) {
    res.status(400).json({ error: 'Invalid 6-digit authenticator code. Check your device clock and try again.' });
    return;
  }

  const { plainCodes, hashedCodes } = generateRecoveryCodes(8);
  db.prepare(
    `UPDATE admin_mfa_configs
     SET totp_secret_enc = pending_secret_enc,
         pending_secret_enc = '',
         is_enabled = 1,
         recovery_codes_json = ?,
         enrolled_at = datetime('now'),
         last_verified_at = datetime('now'),
         updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(JSON.stringify(hashedCodes), req.user!.id);

  logActivity(req.user, 'ADMIN_MFA_ENABLED', 'Auth', req.user!.id, 'Enabled TOTP Authenticator 2FA with 8 recovery codes');
  res.json({
    ok: true,
    enabled: true,
    recovery_codes: plainCodes,
  });
});

authUsersRouter.post('/auth/mfa/disable', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const code = String(req.body?.code || '').trim();

  const userRow = db
    .prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .get(req.user!.id) as { password_hash: string } | undefined;

  if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect' });
    return;
  }

  const mfaRow = db
    .prepare(`SELECT totp_secret_enc, is_enabled, recovery_codes_json FROM admin_mfa_configs WHERE user_id = ?`)
    .get(req.user!.id) as { totp_secret_enc: string; is_enabled: number; recovery_codes_json: string } | undefined;

  if (!mfaRow || !mfaRow.is_enabled) {
    res.json({ ok: true, enabled: false });
    return;
  }

  const secret = decryptMfaSecret(mfaRow.totp_secret_enc);
  let hashedCodes: string[] = [];
  try {
    const parsed = JSON.parse(mfaRow.recovery_codes_json || '[]');
    if (Array.isArray(parsed)) hashedCodes = parsed.map(String);
  } catch {
    hashedCodes = [];
  }

  const validTotp = verifyTotpCode(secret, code);
  const validRec = !validTotp && verifyAndConsumeRecoveryCode(code, hashedCodes).valid;
  if (!validTotp && !validRec) {
    res.status(400).json({ error: 'Enter a valid 6-digit authenticator code or recovery code to disable 2FA' });
    return;
  }

  db.prepare(
    `UPDATE admin_mfa_configs
     SET totp_secret_enc = '',
         pending_secret_enc = '',
         is_enabled = 0,
         recovery_codes_json = '[]',
         updated_at = datetime('now')
     WHERE user_id = ?`
  ).run(req.user!.id);

  logActivity(req.user, 'ADMIN_MFA_DISABLED', 'Auth', req.user!.id, 'Disabled TOTP Authenticator 2FA');
  res.json({ ok: true, enabled: false });
});

authUsersRouter.post('/auth/mfa/regenerate-recovery-codes', requireAuth, requireRole('admin'), (req: AuthedRequest, res) => {
  const currentPassword = String(req.body?.currentPassword || '');
  const code = String(req.body?.code || '').trim();

  const userRow = db
    .prepare(`SELECT password_hash FROM users WHERE id = ?`)
    .get(req.user!.id) as { password_hash: string } | undefined;

  if (!userRow || !verifyPassword(currentPassword, userRow.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect' });
    return;
  }

  const mfaRow = db
    .prepare(`SELECT totp_secret_enc, is_enabled FROM admin_mfa_configs WHERE user_id = ?`)
    .get(req.user!.id) as { totp_secret_enc: string; is_enabled: number } | undefined;

  if (!mfaRow || !mfaRow.is_enabled) {
    res.status(400).json({ error: 'Authenticator 2FA is not currently enabled' });
    return;
  }

  const secret = decryptMfaSecret(mfaRow.totp_secret_enc);
  if (!verifyTotpCode(secret, code)) {
    res.status(400).json({ error: 'Invalid 6-digit authenticator code' });
    return;
  }

  const { plainCodes, hashedCodes } = generateRecoveryCodes(8);
  db.prepare(
    `UPDATE admin_mfa_configs SET recovery_codes_json = ?, updated_at = datetime('now') WHERE user_id = ?`
  ).run(JSON.stringify(hashedCodes), req.user!.id);

  logActivity(req.user, 'ADMIN_MFA_RECOVERY_REGENERATED', 'Auth', req.user!.id, 'Regenerated 8 single-use recovery codes');
  res.json({ ok: true, recovery_codes: plainCodes });
});

authUsersRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user });
});

authUsersRouter.post('/auth/logout', (req: AuthedRequest, res) => {
  const user = resolveUserFromAuthHeader(req);
  if (req.sessionTokenHash) {
    revokeSession(req.sessionTokenHash);
  }
  clearSessionCookie(req, res);
  if (user) {
    logActivity(user, 'LOGOUT', 'Auth', user.id, 'Signed out');
  }
  res.json({ ok: true });
});

authUsersRouter.post('/auth/logout-all', requireAuth, (req: AuthedRequest, res) => {
  revokeAllUserSessions(req.user!.id);
  clearSessionCookie(req, res);
  logActivity(req.user, 'LOGOUT_ALL_SESSIONS', 'Auth', req.user!.id, 'Invalidated all active sessions');
  res.json({ ok: true });
});

authUsersRouter.post('/auth/change-password', requireAuth, (req: AuthedRequest, res) => {
  const { currentPassword, newPassword } = req.body ?? {};
  const isAdmin = req.user!.role === 'admin';
  if (!currentPassword || !newPassword || typeof newPassword !== 'string') {
    res.status(400).json({ error: 'Current password and new password are required' });
    return;
  }
  const pwdCheck = validateStrongPassword(newPassword, isAdmin);
  if (!pwdCheck.valid) {
    res.status(400).json({ error: pwdCheck.error });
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
  // Invalidate all existing sessions and rotate current session token
  revokeAllUserSessions(req.user!.id);
  const { token, expiresAt, ttlHours } = createSession(req.user!);
  setSessionCookie(req, res, token, ttlHours);
  logActivity(req.user, 'PASSWORD_CHANGED', 'Auth', req.user!.id, 'User updated account password and rotated sessions');
  res.json({ ok: true, token, expiresAt });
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
    .all(...params) as Array<Record<string, unknown>>;

  const enriched = registrations.map((r) => {
    if (String(r.status || '') === 'Approved') {
      return { ...r, duplicate_check: { status: 'NONE', warning_label: null, matches: [] } };
    }
    const dup = evaluateWorkerDuplicateAgainstDb({
      name: String(r.full_name || ''),
      date_of_birth: String(r.date_of_birth || ''),
      mobile: String(r.mobile || ''),
    });
    return { ...r, duplicate_check: dup };
  });

  res.json({ registrations: enriched });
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
      confirm_duplicate_review = false,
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

    // Smart duplicate manpower check (Name + DOB + Mobile) before approving registration into Manpower
    const regDupEval = evaluateWorkerDuplicateAgainstDb({
      name: reg.full_name,
      date_of_birth: reg.date_of_birth || '',
      mobile: reg.mobile || '',
    });
    if (regDupEval.status !== 'NONE' && confirm_duplicate_review !== true) {
      const top = regDupEval.matches[0];
      res.status(409).json({
        error: `${regDupEval.warning_label}: ${top?.reason || 'Matching worker record found'} (${top?.name} ${top?.staff_code || `#${top?.worker_id}`}). Verify worker details before approving.`,
        duplicate_status: regDupEval.status,
        warning_label: regDupEval.warning_label,
        duplicate_matches: regDupEval.matches,
        requires_confirmation: true,
      });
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

        if (regDupEval.status !== 'NONE' && regDupEval.matches.length > 0) {
          for (const m of regDupEval.matches) {
            upsertWorkerDuplicateReview({
              worker_a_id: workerId,
              worker_b_id: m.worker_id,
              match_type: m.match_type,
              match_reason: m.reason,
              review_status: 'Pending',
              review_notes: `Approved from worker registration #${id} after review confirmation (${m.reason})`,
              reviewer: req.user,
            });
          }
        }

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
