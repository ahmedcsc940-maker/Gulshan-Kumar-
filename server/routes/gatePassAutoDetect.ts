import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { Type } from '@google/genai';
import { extractText } from 'unpdf';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessWorkerRow,
  logActivity,
  requireAuth,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { savePrivateFile } from '../fileStorage.ts';
import { DEFAULT_GEMINI_MODEL, extractGeminiErrorDetails, getGeminiClient } from '../geminiClient.ts';
import { normalizeEntityName, normalizeEntityPhone } from '../duplicateGuard.ts';

function workOrderScopeSql(req: AuthedRequest, contractCol: string): { clause: string; params: unknown[] } {
  const params: unknown[] = [];
  const clause = buildWorkOrderScopeSql(req.user!, contractCol, params);
  return { clause, params };
}

export const gatePassAutoDetectRouter = Router();

const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const ALLOWED_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024, files: 20 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (ALLOWED_MIMES.has(mime) || ALLOWED_EXTS.has(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only PDF, JPG, JPEG, PNG, or WEBP Gate Pass files are supported.'));
    }
  },
});

interface StagedGatePassUpload {
  token: string;
  userId: number;
  file: Express.Multer.File;
  createdAtMs: number;
}

const STAGED_TTL_MS = 15 * 60 * 1000;
const MAX_STAGED_FILES = 40;
const stagedGatePassFiles = new Map<string, StagedGatePassUpload>();

function pruneStagedFiles(): void {
  const now = Date.now();
  for (const [k, v] of stagedGatePassFiles.entries()) {
    if (now - v.createdAtMs > STAGED_TTL_MS) {
      stagedGatePassFiles.delete(k);
    }
  }
  if (stagedGatePassFiles.size > MAX_STAGED_FILES) {
    const entries = Array.from(stagedGatePassFiles.entries()).sort((a, b) => a[1].createdAtMs - b[1].createdAtMs);
    for (const [k] of entries.slice(0, stagedGatePassFiles.size - MAX_STAGED_FILES)) {
      stagedGatePassFiles.delete(k);
    }
  }
}

function stageUploadedFile(userId: number, file: Express.Multer.File): string {
  pruneStagedFiles();
  const token = crypto.randomBytes(18).toString('hex');
  stagedGatePassFiles.set(token, {
    token,
    userId,
    file,
    createdAtMs: Date.now(),
  });
  return token;
}

function normalizeIsoDate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';

  const isoMatch = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const dmyMatch = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    let y = Number(dmyMatch[3]);
    if (y < 100) y += y >= 70 ? 1900 : 2000;
    if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  const monthNames: Record<string, number> = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };
  const namedMatch = s.match(/(\d{1,2})[\s/-]+([A-Za-z]{3,9})[\s,/-]+(\d{2,4})/);
  if (namedMatch) {
    const d = Number(namedMatch[1]);
    const m = monthNames[namedMatch[2].toLowerCase()];
    let y = Number(namedMatch[3]);
    if (y < 100) y += 2000;
    if (m && y >= 1990 && y <= 2100 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  return '';
}

function computeGatePassStatus(expiryDate: string): 'Active' | 'Expiring Soon' | 'Expired' {
  if (!expiryDate) return 'Active';
  const today = new Date().toISOString().slice(0, 10);
  if (expiryDate < today) return 'Expired';
  const in30Days = new Date(Date.now() + 30 * 86400 * 1000).toISOString().slice(0, 10);
  if (expiryDate <= in30Days) return 'Expiring Soon';
  return 'Active';
}

function daysUntilIsoDate(isoDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const todayStr = new Date().toISOString().slice(0, 10);
  const t0 = Date.parse(`${todayStr}T00:00:00Z`);
  const t1 = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return Math.round((t1 - t0) / 86400000);
}

interface ExtractedGatePassFields {
  worker_name: string;
  father_name: string;
  gate_pass_number: string;
  gate_pass_company: string;
  issue_date: string;
  renewal_date: string;
  mobile: string;
  aadhaar_last4: string;
  confidence: 'high' | 'medium' | 'low';
  extraction_source: 'gemini_vision' | 'pdf_text_parser';
}

function parseGatePassFromPlainText(rawText: string, filename: string): ExtractedGatePassFields {
  const text = String(rawText || '').replace(/\r/g, '\n');

  const pickRegex = (patterns: RegExp[]): string => {
    for (const re of patterns) {
      const m = text.match(re);
      if (m && m[1] && m[1].trim()) return m[1].trim();
    }
    return '';
  };

  let workerName = pickRegex([
    /(?:worker\s*name|employee\s*name|holder\s*name|pass\s*holder|name\s*of\s*(?:worker|applicant|person|employee))\s*[:\-]\s*([A-Za-z][A-Za-z.\s]{1,60})/i,
    /\bname\s*[:\-]\s*([A-Za-z][A-Za-z.\s]{1,60})/i,
  ]);
  workerName = workerName.split(/\n|father|s\/o|d\/o|w\/o|dob|date|gate\s*pass|pass\s*no|mobile|aadhaar/i)[0].trim();

  if (!workerName) {
    const baseName = path.basename(filename || '', path.extname(filename || ''))
      .replace(/gate[\s_-]*pass|renewal|gp|pass|iocl|bpcl|hpcl|\d+/gi, ' ')
      .replace(/[_-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (baseName.length >= 3 && /^[A-Za-z.\s]+$/.test(baseName)) {
      workerName = baseName;
    }
  }

  const fatherName = pickRegex([
    /(?:father(?:'s)?\s*name|s\/o|c\/o)\s*[:\-]\s*([A-Za-z][A-Za-z.\s]{1,50})/i,
  ])
    .split(/\n|dob|date|mobile|address/i)[0]
    .trim();

  const passNo = pickRegex([
    /(?:gate\s*pass\s*(?:no|number|#)|pass\s*(?:no|number|#)|token\s*(?:no|number)|card\s*(?:no|number))\s*[:\-]?\s*([A-Z0-9][A-Z0-9/-]{2,32})/i,
  ]);

  const company = pickRegex([
    /(?:company|refinery|plant|issued\s*by|contractor|organization)\s*[:\-]\s*([^\n]{2,60})/i,
  ]);

  const issueRaw = pickRegex([
    /(?:issue\s*date|issued\s*on|valid\s*from|date\s*of\s*issue|from\s*date)\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})/i,
  ]);

  const expiryRaw = pickRegex([
    /(?:valid\s*(?:upto|up\s*to|till|thru|through|until)|expiry\s*date|expires\s*on|renewal\s*date|validity|to\s*date)\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})/i,
  ]);

  const mobile = pickRegex([/(?:mobile|phone|contact)\s*(?:no\.?)?\s*[:\-]?\s*(?:\+?91[\s-]?)?([6-9]\d{9})/i]);
  const aadhaarMatch = text.match(/\b\d{4}[\s-]?\d{4}[\s-]?(\d{4})\b/);

  const issueDate = normalizeIsoDate(issueRaw);
  const renewalDate = normalizeIsoDate(expiryRaw);

  const score = [workerName, passNo, renewalDate].filter(Boolean).length;
  return {
    worker_name: workerName.slice(0, 120),
    father_name: fatherName.slice(0, 120),
    gate_pass_number: passNo.slice(0, 60),
    gate_pass_company: company.slice(0, 120),
    issue_date: issueDate,
    renewal_date: renewalDate,
    mobile: normalizeEntityPhone(mobile),
    aadhaar_last4: aadhaarMatch ? aadhaarMatch[1] : '',
    confidence: score >= 3 ? 'high' : score >= 2 ? 'medium' : 'low',
    extraction_source: 'pdf_text_parser',
  };
}

async function extractGatePassWithGemini(
  file: Express.Multer.File,
  extractedPdfText: string
): Promise<ExtractedGatePassFields> {
  const ai = getGeminiClient();
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mimeType =
    file.mimetype && ALLOWED_MIMES.has(file.mimetype.toLowerCase())
      ? file.mimetype.toLowerCase()
      : ext === '.pdf'
      ? 'application/pdf'
      : ext === '.png'
      ? 'image/png'
      : ext === '.webp'
      ? 'image/webp'
      : 'image/jpeg';

  const prompt = [
    'You are reading an Indian industrial/refinery/contractor Gate Pass document (IOCL, BPCL, HPCL, factory, plant, or site entry pass).',
    'Extract the exact printed fields accurately. Never invent missing values; leave unknown fields as empty string "".',
    'Rules:',
    '1. worker_name: Full name of the worker / pass holder (without title like Mr./Shri).',
    '2. father_name: Father or husband name if printed.',
    '3. gate_pass_number: Gate Pass No / Entry Pass No / Token No / Card No.',
    '4. gate_pass_company: Issuing refinery, plant, client, or site name (e.g., IOCL Haldia Refinery).',
    '5. issue_date: Issue date or Valid From date in YYYY-MM-DD format.',
    '6. renewal_date: Valid Upto / Valid Till / Expiry Date / Renewal Due Date in YYYY-MM-DD format. If printed as DD/MM/YYYY or DD-MMM-YYYY, convert carefully to YYYY-MM-DD.',
    '7. mobile: 10-digit mobile number if printed.',
    '8. aadhaar_last4: Last 4 digits of Aadhaar number if printed.',
    extractedPdfText ? `\nExtracted PDF text hint:\n${extractedPdfText.slice(0, 3500)}` : '',
  ].join('\n');

  const response = await ai.models.generateContent({
    model: DEFAULT_GEMINI_MODEL,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: file.buffer.toString('base64'),
          },
        },
        { text: prompt },
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          worker_name: { type: Type.STRING },
          father_name: { type: Type.STRING },
          gate_pass_number: { type: Type.STRING },
          gate_pass_company: { type: Type.STRING },
          issue_date: { type: Type.STRING },
          renewal_date: { type: Type.STRING },
          mobile: { type: Type.STRING },
          aadhaar_last4: { type: Type.STRING },
          confidence: { type: Type.STRING },
        },
      },
    },
  });

  const rawJson = (response.text || '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(rawJson || '{}') as Record<string, unknown>;
  const confRaw = String(parsed.confidence || '').toLowerCase();
  const confidence: 'high' | 'medium' | 'low' =
    confRaw === 'high' || confRaw === 'medium' || confRaw === 'low' ? confRaw : 'medium';

  return {
    worker_name: String(parsed.worker_name || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    father_name: String(parsed.father_name || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    gate_pass_number: String(parsed.gate_pass_number || '').trim().slice(0, 60),
    gate_pass_company: String(parsed.gate_pass_company || '').trim().slice(0, 120),
    issue_date: normalizeIsoDate(parsed.issue_date),
    renewal_date: normalizeIsoDate(parsed.renewal_date),
    mobile: normalizeEntityPhone(parsed.mobile),
    aadhaar_last4: String(parsed.aadhaar_last4 || '').replace(/\D/g, '').slice(-4),
    confidence,
    extraction_source: 'gemini_vision',
  };
}

interface ExistingWorkerCandidate {
  worker_id: number;
  staff_code: string;
  name: string;
  father_name: string;
  mobile: string;
  location_id: number;
  location_name: string;
  contract_id: number | null;
  work_order_number: string;
  current_gate_pass_number: string;
  current_gate_pass_expiry: string;
}

function matchWorkerCandidates(
  extracted: ExtractedGatePassFields,
  workers: ExistingWorkerCandidate[]
): {
  match_status: 'exact' | 'fuzzy' | 'unmatched';
  matched_worker: ExistingWorkerCandidate | null;
  candidate_matches: Array<ExistingWorkerCandidate & { match_score: number; match_reason: string }>;
} {
  const normName = normalizeEntityName(extracted.worker_name);
  const normFather = normalizeEntityName(extracted.father_name);
  const normPhone = normalizeEntityPhone(extracted.mobile);
  const normPassNo = String(extracted.gate_pass_number || '').trim().toLowerCase();

  const scored: Array<ExistingWorkerCandidate & { match_score: number; match_reason: string }> = [];

  for (const w of workers) {
    const wName = normalizeEntityName(w.name);
    const wFather = normalizeEntityName(w.father_name);
    const wPhone = normalizeEntityPhone(w.mobile);
    const wPassNo = String(w.current_gate_pass_number || '').trim().toLowerCase();

    let score = 0;
    const reasons: string[] = [];

    if (normPassNo && wPassNo && normPassNo === wPassNo) {
      score += 110;
      reasons.push('Exact Gate Pass #');
    }

    if (normName && wName) {
      if (normName === wName) {
        score += 100;
        reasons.push('Exact Name');
      } else {
        const aTokens = normName.split(' ').filter((t) => t.length >= 2);
        const bTokens = wName.split(' ').filter((t) => t.length >= 2);
        if (aTokens.length > 0 && bTokens.length > 0) {
          const common = aTokens.filter((t) => bTokens.includes(t));
          const ratio = common.length / Math.max(aTokens.length, bTokens.length);
          if (ratio >= 0.65 || (common.length >= 2 && ratio >= 0.5)) {
            score += Math.round(ratio * 82);
            reasons.push('Similar Name');
          } else if (wName.includes(normName) || normName.includes(wName)) {
            score += 65;
            reasons.push('Partial Name');
          }
        }
      }
    }

    if (normPhone && wPhone && normPhone === wPhone) {
      score += 45;
      reasons.push('Mobile Match');
    }

    if (normFather && wFather && (normFather === wFather || wFather.includes(normFather) || normFather.includes(wFather))) {
      score += 20;
      reasons.push('Father Name');
    }

    if (score >= 60) {
      scored.push({
        ...w,
        match_score: score,
        match_reason: reasons.join(' + '),
      });
    }
  }

  scored.sort((a, b) => b.match_score - a.match_score || a.worker_id - b.worker_id);
  const top = scored[0] || null;
  const matchStatus: 'exact' | 'fuzzy' | 'unmatched' =
    top && top.match_score >= 100 ? 'exact' : top ? 'fuzzy' : 'unmatched';

  return {
    match_status: matchStatus,
    matched_worker: top,
    candidate_matches: scored.slice(0, 6),
  };
}

// ============================================================================
// 1. POST /api/gate-pass-auto/scan — Upload 1..20 Gate Pass PDFs/Images & Auto-Detect
// ============================================================================
gatePassAutoDetectRouter.post(
  '/gate-pass-auto/scan',
  requireAuth,
  requireRole('admin', 'manager'),
  upload.array('files', 20),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const files = Array.isArray(req.files) ? (req.files as Express.Multer.File[]) : [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Please upload at least one Gate Pass PDF or image file.' });
      return;
    }

    const wScope = workOrderScopeSql(req, 'w.contract_id');
    const existingWorkers = db
      .prepare(
        `SELECT
           w.id as worker_id,
           COALESCE(w.staff_code, '') as staff_code,
           w.name,
           COALESCE(w.father_name, '') as father_name,
           COALESCE(w.mobile, '') as mobile,
           w.location_id,
           COALESCE(l.name, '') as location_name,
           w.contract_id,
           COALESCE(c.work_order_number, '') as work_order_number,
           COALESCE(w.gate_pass_number, '') as current_gate_pass_number,
           COALESCE(w.gate_pass_expiry, '') as current_gate_pass_expiry
         FROM workers w
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE ${wScope.clause} AND w.is_deleted = 0
         ORDER BY w.name ASC, w.id ASC`
      )
      .all(...wScope.params) as ExistingWorkerCandidate[];

    const results: Array<{
      stage_token: string;
      filename: string;
      size_bytes: number;
      mime_type: string;
      extracted: ExtractedGatePassFields;
      match_status: 'exact' | 'fuzzy' | 'unmatched';
      matched_worker: ExistingWorkerCandidate | null;
      candidate_matches: Array<ExistingWorkerCandidate & { match_score: number; match_reason: string }>;
      warning?: string;
    }> = [];

    for (const file of files) {
      const stageToken = stageUploadedFile(user.id, file);
      const isPdf =
        String(file.mimetype || '').toLowerCase() === 'application/pdf' ||
        path.extname(file.originalname || '').toLowerCase() === '.pdf';

      let pdfText = '';
      if (isPdf) {
        try {
          const parsed = await extractText(new Uint8Array(file.buffer), { mergePages: true });
          pdfText = Array.isArray(parsed.text) ? parsed.text.join('\n') : String(parsed.text || '');
        } catch {
          pdfText = '';
        }
      }

      let extracted: ExtractedGatePassFields;
      let warning: string | undefined;

      try {
        extracted = await extractGatePassWithGemini(file, pdfText);
        // Merge any regex-parsed fields that Gemini left empty on text PDFs
        if (pdfText) {
          const fallback = parseGatePassFromPlainText(pdfText, file.originalname);
          if (!extracted.worker_name && fallback.worker_name) extracted.worker_name = fallback.worker_name;
          if (!extracted.gate_pass_number && fallback.gate_pass_number) extracted.gate_pass_number = fallback.gate_pass_number;
          if (!extracted.renewal_date && fallback.renewal_date) extracted.renewal_date = fallback.renewal_date;
          if (!extracted.issue_date && fallback.issue_date) extracted.issue_date = fallback.issue_date;
        }
      } catch (err: unknown) {
        const aiErr = extractGeminiErrorDetails(err);
        extracted = parseGatePassFromPlainText(pdfText, file.originalname);
        warning = isPdf && pdfText
          ? `Used PDF text extraction (${aiErr.message})`
          : `AI scan notice: ${aiErr.message}. You can manually select the worker and renewal date below.`;
      }

      const matchRes = matchWorkerCandidates(extracted, existingWorkers);
      results.push({
        stage_token: stageToken,
        filename: file.originalname,
        size_bytes: file.size,
        mime_type: file.mimetype,
        extracted,
        match_status: matchRes.match_status,
        matched_worker: matchRes.matched_worker,
        candidate_matches: matchRes.candidate_matches,
        ...(warning ? { warning } : {}),
      });
    }

    res.json({
      ok: true,
      scanned_count: results.length,
      exact_matches: results.filter((r) => r.match_status === 'exact').length,
      fuzzy_matches: results.filter((r) => r.match_status === 'fuzzy').length,
      unmatched_count: results.filter((r) => r.match_status === 'unmatched').length,
      items: results,
      existing_workers: existingWorkers,
    });
  }
);

// ============================================================================
// 2. POST /api/gate-pass-auto/apply — Save Scanned Gate Pass(es) & Auto-Set Renewal Dates
// ============================================================================
gatePassAutoDetectRouter.post(
  '/gate-pass-auto/apply',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const rawItems = Array.isArray(req.body?.items) ? (req.body.items as Array<Record<string, unknown>>) : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Select at least one detected Gate Pass record to apply.' });
      return;
    }
    if (rawItems.length > 50) {
      res.status(400).json({ error: 'Cannot apply more than 50 Gate Pass records at once.' });
      return;
    }

    const applied: Array<{
      worker_id: number;
      worker_name: string;
      staff_code: string;
      gate_pass_number: string;
      renewal_date: string;
      gate_pass_status: string;
      document_id: number | null;
      file_id: string | null;
    }> = [];
    const failed: Array<{ filename: string; worker_id: number | null; reason: string }> = [];

    const today = new Date().toISOString().slice(0, 10);

    for (const item of rawItems) {
      const workerId = Number(item.worker_id);
      const filename = String(item.filename || 'Gate Pass').trim();
      const stageToken = String(item.stage_token || '').trim();
      const passNumber = String(item.gate_pass_number || '').trim().slice(0, 60);
      const passCompany = String(item.gate_pass_company || '').trim().slice(0, 120);
      const issueDate = normalizeIsoDate(item.issue_date) || today;
      const renewalDate = normalizeIsoDate(item.renewal_date);
      const remarks = String(item.remarks || '').trim().slice(0, 240);

      if (!Number.isInteger(workerId) || workerId <= 0) {
        failed.push({ filename, worker_id: null, reason: 'No existing Manpower worker selected.' });
        continue;
      }

      const worker = db
        .prepare(
          `SELECT id, staff_code, name, location_id, contract_id, gate_pass_number, gate_pass_company, gate_pass_expiry
           FROM workers WHERE id = ? AND is_deleted = 0`
        )
        .get(workerId) as
        | {
            id: number;
            staff_code: string;
            name: string;
            location_id: number;
            contract_id: number | null;
            gate_pass_number: string;
            gate_pass_company: string;
            gate_pass_expiry: string;
          }
        | undefined;

      if (!worker) {
        failed.push({ filename, worker_id: workerId, reason: 'Selected Manpower worker not found.' });
        continue;
      }
      if (user.role === 'manager' && !canAccessWorkerRow(user, worker)) {
        failed.push({ filename, worker_id: workerId, reason: 'Access denied: worker is outside your assigned Work Orders.' });
        continue;
      }

      const staged = stageToken ? stagedGatePassFiles.get(stageToken) : undefined;
      if (stageToken && !staged) {
        failed.push({
          filename,
          worker_id: workerId,
          reason: 'Uploaded Gate Pass preview expired (15 min limit). Please re-upload and scan again.',
        });
        continue;
      }
      if (staged && staged.userId !== user.id) {
        failed.push({ filename, worker_id: workerId, reason: 'Uploaded file session mismatch. Please re-scan the Gate Pass.' });
        continue;
      }

      const nextPassNumber = passNumber || worker.gate_pass_number || '';
      const nextPassCompany = passCompany || worker.gate_pass_company || '';
      const nextRenewalDate = renewalDate || worker.gate_pass_expiry || '';
      const nextStatus = computeGatePassStatus(nextRenewalDate);

      try {
        let savedFileId: string | null = null;
        if (staged) {
          const saved = savePrivateFile({
            file: staged.file,
            module: 'worker_document',
            uploadedBy: user.id,
            locationId: worker.location_id,
            contractId: worker.contract_id,
            workerId: worker.id,
          });
          savedFileId = saved.id;
        }

        const docId = db.transaction(() => {
          let insertedDocId: number | null = null;
          if (savedFileId) {
            const docRes = db
              .prepare(
                `INSERT INTO worker_documents
                 (worker_id, document_type, document_number, file_id, upload_date, expiry_date, verification_status, remarks, uploaded_by)
                 VALUES (?, 'Gate Pass', ?, ?, ?, ?, ?, ?, ?)`
              )
              .run(
                worker.id,
                nextPassNumber,
                savedFileId,
                issueDate,
                nextRenewalDate,
                user.role === 'admin' ? 'Verified' : 'Pending',
                remarks || 'Auto-detected from uploaded Gate Pass',
                user.id
              );
            insertedDocId = Number(docRes.lastInsertRowid);
          }

          db.prepare(
            `UPDATE workers
             SET gate_pass_number = ?,
                 gate_pass_company = ?,
                 gate_pass_expiry = ?,
                 gate_pass_status = ?,
                 updated_by = ?,
                 updated_at = datetime('now')
             WHERE id = ? AND is_deleted = 0`
          ).run(nextPassNumber, nextPassCompany, nextRenewalDate, nextStatus, user.id, worker.id);

          return insertedDocId;
        })();

        if (stageToken && staged) {
          stagedGatePassFiles.delete(stageToken);
        }

        logActivity(
          user,
          'GATE_PASS_AUTO_DETECTED_APPLIED',
          'Worker Documents',
          worker.id,
          `Applied Gate Pass (${nextPassNumber || 'No #'}) for ${worker.name} (${worker.staff_code || `#${worker.id}`}) — Renewal Date set to ${nextRenewalDate || 'Not specified'} (${nextStatus})`
        );

        applied.push({
          worker_id: worker.id,
          worker_name: worker.name,
          staff_code: worker.staff_code || '',
          gate_pass_number: nextPassNumber,
          renewal_date: nextRenewalDate,
          gate_pass_status: nextStatus,
          document_id: docId,
          file_id: savedFileId,
        });
      } catch (err: unknown) {
        failed.push({
          filename,
          worker_id: workerId,
          reason: err instanceof Error ? err.message : 'Failed to save Gate Pass record',
        });
      }
    }

    if (applied.length > 0) {
      checkpointDatabase();
    }

    res.json({
      ok: true,
      applied_count: applied.length,
      failed_count: failed.length,
      applied,
      failed,
    });
  }
);

// ============================================================================
// 3. GET /api/gate-pass-auto/renewals — Live Gate Pass Renewal Schedule & Notifications
// ============================================================================
gatePassAutoDetectRouter.get(
  '/gate-pass-auto/renewals',
  requireAuth,
  requireRole('admin', 'manager'),
  (req: AuthedRequest, res: Response) => {
    const wScope = workOrderScopeSql(req, 'w.contract_id');
    const rows = db
      .prepare(
        `SELECT
           w.id as worker_id,
           COALESCE(w.staff_code, '') as staff_code,
           w.name as worker_name,
           COALESCE(w.mobile, '') as mobile,
           w.location_id,
           COALESCE(l.name, '') as location_name,
           w.contract_id,
           COALESCE(c.work_order_number, '') as work_order_number,
           COALESCE(w.gate_pass_number, '') as worker_gp_number,
           COALESCE(w.gate_pass_company, '') as gate_pass_company,
           COALESCE(w.gate_pass_expiry, '') as worker_gp_expiry,
           COALESCE((
             SELECT wd.expiry_date FROM worker_documents wd
             WHERE wd.worker_id = w.id AND wd.document_type = 'Gate Pass' AND wd.is_deleted = 0 AND COALESCE(wd.expiry_date, '') != ''
             ORDER BY wd.expiry_date DESC, wd.id DESC LIMIT 1
           ), '') as doc_gp_expiry,
           COALESCE((
             SELECT wd.document_number FROM worker_documents wd
             WHERE wd.worker_id = w.id AND wd.document_type = 'Gate Pass' AND wd.is_deleted = 0
             ORDER BY wd.id DESC LIMIT 1
           ), '') as doc_gp_number,
           COALESCE((
             SELECT wd.file_id FROM worker_documents wd
             WHERE wd.worker_id = w.id AND wd.document_type = 'Gate Pass' AND wd.is_deleted = 0
             ORDER BY wd.id DESC LIMIT 1
           ), '') as latest_file_id
         FROM workers w
         LEFT JOIN locations l ON l.id = w.location_id
         LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE ${wScope.clause} AND w.is_deleted = 0 AND w.is_active = 1
         ORDER BY w.name ASC`
      )
      .all(...wScope.params) as Array<{
      worker_id: number;
      staff_code: string;
      worker_name: string;
      mobile: string;
      location_id: number;
      location_name: string;
      contract_id: number | null;
      work_order_number: string;
      worker_gp_number: string;
      gate_pass_company: string;
      worker_gp_expiry: string;
      doc_gp_expiry: string;
      doc_gp_number: string;
      latest_file_id: string;
    }>;

    const renewals = rows
      .map((r) => {
        const renewalDate = r.worker_gp_expiry || r.doc_gp_expiry || '';
        const passNumber = r.worker_gp_number || r.doc_gp_number || '';
        const daysRemaining = renewalDate ? daysUntilIsoDate(renewalDate) : null;
        let urgency: 'expired' | 'due_7_days' | 'due_30_days' | 'active' | 'missing' = 'missing';
        if (daysRemaining !== null) {
          if (daysRemaining < 0) urgency = 'expired';
          else if (daysRemaining <= 7) urgency = 'due_7_days';
          else if (daysRemaining <= 30) urgency = 'due_30_days';
          else urgency = 'active';
        }
        return {
          worker_id: r.worker_id,
          staff_code: r.staff_code,
          worker_name: r.worker_name,
          mobile: r.mobile,
          location_name: r.location_name,
          work_order_number: r.work_order_number,
          gate_pass_number: passNumber,
          gate_pass_company: r.gate_pass_company,
          renewal_date: renewalDate,
          days_remaining: daysRemaining,
          urgency,
          latest_file_id: r.latest_file_id || null,
        };
      })
      .filter((r) => r.renewal_date !== '' || r.gate_pass_number !== '');

    const urgencyOrder: Record<string, number> = {
      expired: 0,
      due_7_days: 1,
      due_30_days: 2,
      active: 3,
      missing: 4,
    };
    renewals.sort(
      (a, b) =>
        urgencyOrder[a.urgency] - urgencyOrder[b.urgency] ||
        (a.days_remaining ?? 99999) - (b.days_remaining ?? 99999) ||
        a.worker_name.localeCompare(b.worker_name)
    );

    const summary = {
      total_tracked: renewals.length,
      expired: renewals.filter((r) => r.urgency === 'expired').length,
      due_7_days: renewals.filter((r) => r.urgency === 'due_7_days').length,
      due_30_days: renewals.filter((r) => r.urgency === 'due_30_days').length,
      active: renewals.filter((r) => r.urgency === 'active').length,
    };

    res.json({ ok: true, summary, renewals });
  }
);
