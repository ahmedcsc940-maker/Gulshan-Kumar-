import path from 'path';
import ExcelJS from 'exceljs';
import { extractText } from 'unpdf';
import { Type } from '@google/genai';
import { checkpointDatabase, db } from './db.ts';
import {
  buildWorkOrderScopeSql,
  canViewFullBankDetails,
  isSupervisorUser,
  logActivity,
  type AuthUser,
} from './auth.ts';
import {
  decryptBankSecret,
  encryptBankSecret,
  extractAccountLast4,
  hashBankAccountNumber,
  isValidAccountNumber,
  isValidIfscCode,
  maskAccountNumber,
  normalizeAccountNumber,
} from './bankCrypto.ts';
import { lookupIfscBatch, normalizeAndFixIfsc, type IfscLookupResult } from './ifscLookup.ts';
import { DEFAULT_GEMINI_MODEL, extractGeminiErrorDetails, getGeminiClient } from './geminiClient.ts';

export type SmartBankMatchStatus =
  | 'NEW_MATCHED'
  | 'EXISTING_DIFFERENT'
  | 'ALREADY_SAVED_IDENTICAL'
  | 'ACCOUNT_CONFLICT'
  | 'AMBIGUOUS_NAME'
  | 'INVALID_DATA';

export interface SmartBankRawDetectedRow {
  row_id: string;
  source_row_no: number;
  detected_worker_name: string;
  detected_account_holder_name: string;
  account_number: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  confidence?: 'high' | 'medium' | 'low';
  extraction_note?: string;
}

export interface SmartBankExistingSnapshot {
  bank_account_id: number;
  record_code: string;
  bank_name: string;
  account_holder_name: string;
  account_number_masked: string;
  account_number_full?: string;
  ifsc_code: string;
  branch_name: string;
  verification_status: string;
}

export interface SmartBankCandidateWorker {
  worker_id: number;
  staff_code: string;
  worker_name: string;
  location_name: string;
  mobile: string;
  has_bank_account: boolean;
}

export interface SmartBankMatchedRow {
  row_id: string;
  source_row_no: number;
  worker_id: number | null;
  staff_code: string;
  website_worker_name: string;
  location_name: string;
  detected_worker_name: string;
  detected_account_holder_name: string;
  account_number: string;
  account_number_masked: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  branch_auto_detected: boolean;
  bank_auto_detected: boolean;
  match_status: SmartBankMatchStatus;
  match_status_label: string;
  match_note: string;
  can_select: boolean;
  requires_update_approval: boolean;
  approve_update: boolean;
  selected: boolean;
  issues: string[];
  missing_fields: string[];
  invalid_ifsc: boolean;
  invalid_account: boolean;
  name_mismatch_warning: string;
  existing_bank: SmartBankExistingSnapshot | null;
  conflict_info: {
    worker_id: number | null;
    worker_name: string;
    staff_code: string;
    record_code?: string;
    source: 'database' | 'uploaded_file';
    detail: string;
  } | null;
  candidate_workers?: SmartBankCandidateWorker[];
}

export interface SmartBankUnmatchedRow {
  row_id: string;
  source_row_no: number;
  detected_worker_name: string;
  detected_account_holder_name: string;
  account_number_masked: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  reason: string;
}

export interface SmartBankDetectResponse {
  ok: true;
  source_filename: string;
  source_format: string;
  detection_method: string;
  summary: {
    total_detected: number;
    matched_count: number;
    eligible_new_count: number;
    existing_update_candidates: number;
    already_saved_identical: number;
    conflict_count: number;
    invalid_or_incomplete_count: number;
    ambiguous_count: number;
    unmatched_count: number;
  };
  matched_records: SmartBankMatchedRow[];
  unmatched_records: SmartBankUnmatchedRow[];
  warnings: string[];
}

export interface SmartBankCommitRowInput {
  row_id?: string;
  source_row_no?: number;
  worker_id: number;
  detected_worker_name?: string;
  detected_account_holder_name?: string;
  account_number: string;
  bank_name: string;
  ifsc_code: string;
  branch_name?: string;
  approve_update?: boolean;
  edited_by_admin?: boolean;
}

export interface SmartBankCommitOutcomeItem {
  row_id: string;
  source_row_no: number;
  worker_id: number | null;
  staff_code: string;
  website_worker_name: string;
  account_holder_name: string;
  account_number_masked: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  record_code?: string;
  outcome: 'SAVED_NEW' | 'UPDATED_EXISTING' | 'SKIPPED' | 'FAILED';
  reason: string;
}

export interface SmartBankCommitResponse {
  ok: true;
  batch_id: number;
  summary: {
    total_selected: number;
    saved_new: number;
    updated_existing: number;
    skipped: number;
    unmatched: number;
    failed: number;
  };
  items: SmartBankCommitOutcomeItem[];
}

interface ScopedWebsiteWorker {
  id: number;
  name: string;
  staff_code: string;
  location_id: number;
  location_name: string;
  mobile: string;
  designation: string;
  bank_account_id: number | null;
  record_code: string | null;
  bank_name: string | null;
  account_holder_name: string | null;
  account_number_enc: string | null;
  account_number_masked: string | null;
  account_number_hash: string | null;
  ifsc_code: string | null;
  branch_name: string | null;
  verification_status: string | null;
  bank_is_deleted: number | null;
}

const ALLOWED_SMART_EXTS = new Set(['.xlsx', '.xls', '.pdf', '.jpg', '.jpeg', '.png']);

function cleanStr(val: unknown, maxLen = 160): string {
  return String(val ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * Normalizes worker names strictly for website worker name matching:
 * ignores case, leading/trailing spaces, repeated internal spaces, and stray punctuation.
 */
export function normalizeWorkerNameExact(raw: string): string {
  return cleanStr(raw, 200)
    .toLowerCase()
    .replace(/[.,_'"`()\-/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Same normalization but also strips common Indian honorific prefixes (Mr., Shri, Smt., Md., etc.)
 * only as a secondary exact-name fallback when bank passbooks/sheets prepend titles.
 */
function normalizeWorkerNameNoTitle(raw: string): string {
  return normalizeWorkerNameExact(raw)
    .replace(/^(mr|mrs|ms|miss|shri|sri|smt|kumari|dr|md|mohd|mohammad|sk|shaikh|late)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function namesLookDifferent(websiteName: string, holderName: string): boolean {
  const a = normalizeWorkerNameNoTitle(websiteName);
  const b = normalizeWorkerNameNoTitle(holderName);
  if (!a || !b) return false;
  if (a === b) return false;
  const aTokens = a.split(' ').filter((t) => t.length >= 2);
  const bTokens = b.split(' ').filter((t) => t.length >= 2);
  if (aTokens.length === 0 || bTokens.length === 0) return a !== b;
  const aSet = new Set(aTokens);
  const bSet = new Set(bTokens);
  let shared = 0;
  for (const t of aSet) {
    if (bSet.has(t)) shared += 1;
  }
  const unionSize = new Set([...aTokens, ...bTokens]).size;
  return shared / Math.max(1, unionSize) < 0.75;
}

export function validateSmartBankUploadFile(
  buffer: Buffer | undefined,
  originalName: string
): { valid: boolean; ext: string; error?: string } {
  const ext = path.extname(originalName || '').toLowerCase();
  if (!ALLOWED_SMART_EXTS.has(ext)) {
    return {
      valid: false,
      ext,
      error: 'Unsupported file format. Please upload Excel (.xlsx, .xls), PDF (.pdf), or Image (.jpg, .jpeg, .png).',
    };
  }
  if (!buffer || buffer.length < 4) {
    return { valid: false, ext, error: 'Uploaded file is empty or corrupted.' };
  }
  if (ext === '.pdf') {
    if (buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      return { valid: false, ext, error: 'Invalid PDF file header.' };
    }
  } else if (ext === '.jpg' || ext === '.jpeg') {
    if (!(buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)) {
      return { valid: false, ext, error: 'Invalid JPEG image header.' };
    }
  } else if (ext === '.png') {
    if (!(buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47)) {
      return { valid: false, ext, error: 'Invalid PNG image header.' };
    }
  } else if (ext === '.xlsx') {
    if (!(buffer[0] === 0x50 && buffer[1] === 0x4b)) {
      return { valid: false, ext, error: 'Invalid XLSX spreadsheet file.' };
    }
  } else if (ext === '.xls') {
    const isOle2 = buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
    const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
    const headText = buffer.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
    const isTextTable =
      headText.startsWith('<html') ||
      headText.startsWith('<!doctype') ||
      headText.startsWith('<table') ||
      headText.startsWith('<?xml') ||
      headText.includes('<workbook') ||
      /^[\x09\x0a\x0d\x20-\x7e]+/.test(headText.slice(0, 64));
    if (!isOle2 && !isZip && !isTextTable) {
      return { valid: false, ext, error: 'Invalid XLS spreadsheet file.' };
    }
  }
  return { valid: true, ext };
}

function excelCellToCleanString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    // Avoid scientific notation for long bank account numbers stored as Excel numbers
    if (Math.abs(val) >= 1e9 && Math.floor(val) === val) {
      return val.toLocaleString('en-US', { useGrouping: false, maximumFractionDigits: 0 });
    }
    return String(val);
  }
  if (typeof val === 'string') return cleanStr(val, 220);
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return cleanStr(
        obj.richText.map((part) => String((part as { text?: string })?.text || '')).join(''),
        220
      );
    }
    if ('result' in obj && obj.result !== undefined && obj.result !== null) {
      return excelCellToCleanString(obj.result);
    }
    if (typeof obj.text === 'string') return cleanStr(obj.text, 220);
    if (typeof obj.hyperlink === 'string') return cleanStr(obj.text || obj.hyperlink, 220);
  }
  return cleanStr(val, 220);
}

interface DetectedColumns {
  headerRowIdx: number;
  workerNameIdx: number;
  holderNameIdx: number;
  accountNoIdx: number;
  bankNameIdx: number;
  ifscIdx: number;
  branchNameIdx: number;
}

function classifyHeaderCell(rawHeader: string): keyof Omit<DetectedColumns, 'headerRowIdx'> | null {
  const h = rawHeader
    .toLowerCase()
    .replace(/[^a-z0-9\s/&#]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!h) return null;

  if (/\bifsc\b|\bifs\s*code\b|\brtgs\b|\bneft\s*code\b/.test(h)) return 'ifscIdx';
  if (/\bbranch\b/.test(h)) return 'branchNameIdx';
  if (
    /\b(account|a\/c|ac|acc|acct)\s*(no|num|number|#)\b/.test(h) ||
    /^(bank\s*)?(account|a\/c|ac|acc|acct)\s*(no|number)?$/.test(h)
  ) {
    return 'accountNoIdx';
  }
  if (
    /\b(account|a\/c|ac|acc|bank)\s*holder\b/.test(h) ||
    /\bholder\s*name\b/.test(h) ||
    /\bbeneficiary\s*(name)?\b/.test(h) ||
    /\bpayee\s*(name)?\b/.test(h) ||
    /\bname\s*(as\s*per\s*bank|on\s*passbook|in\s*bank)\b/.test(h)
  ) {
    return 'holderNameIdx';
  }
  if (
    /\bbank\s*name\b/.test(h) ||
    /\bname\s*of\s*bank\b/.test(h) ||
    h === 'bank'
  ) {
    return 'bankNameIdx';
  }
  if (
    /\b(worker|employee|emp|staff|manpower|labour|labor|person|candidate|full)\s*name\b/.test(h) ||
    /\bname\s*of\s*(worker|employee|staff|manpower|labour)\b/.test(h) ||
    h === 'name' ||
    h === 'worker' ||
    h === 'employee'
  ) {
    return 'workerNameIdx';
  }
  return null;
}

function detectColumnMapping(matrix: string[][]): DetectedColumns | null {
  let best: (DetectedColumns & { score: number }) | null = null;
  const maxScan = Math.min(matrix.length, 20);

  for (let r = 0; r < maxScan; r++) {
    const row = matrix[r] || [];
    const mapping: DetectedColumns = {
      headerRowIdx: r,
      workerNameIdx: -1,
      holderNameIdx: -1,
      accountNoIdx: -1,
      bankNameIdx: -1,
      ifscIdx: -1,
      branchNameIdx: -1,
    };
    let score = 0;

    for (let c = 0; c < row.length; c++) {
      const role = classifyHeaderCell(row[c] || '');
      if (!role) continue;
      if (mapping[role] === -1) {
        mapping[role] = c;
        if (role === 'accountNoIdx' || role === 'ifscIdx') score += 3;
        else if (role === 'workerNameIdx' || role === 'holderNameIdx') score += 3;
        else score += 2;
      }
    }

    if (score >= 4 && (!best || score > best.score)) {
      best = { ...mapping, score };
    }
  }

  return best;
}

function looksLikeHeaderOrTotalRow(name: string, acct: string, ifsc: string): boolean {
  const n = name.toLowerCase();
  if (/^(total|grand total|sub total|subtotal|s\.?\s*no\.?|sr\.?\s*no\.?|sl\.?\s*no\.?)$/.test(n)) {
    return true;
  }
  if (/^(worker\s*name|employee\s*name|account\s*holder|name)$/i.test(n) && !acct && !ifsc) {
    return true;
  }
  return false;
}

function extractRowsFromMatrix(matrix: string[][]): SmartBankRawDetectedRow[] {
  const detected: SmartBankRawDetectedRow[] = [];
  const cols = detectColumnMapping(matrix);

  if (cols) {
    for (let r = cols.headerRowIdx + 1; r < matrix.length; r++) {
      const cells = matrix[r] || [];
      if (cells.every((c) => !c)) continue;

      const workerName = cols.workerNameIdx >= 0 ? cleanStr(cells[cols.workerNameIdx], 140) : '';
      const holderName = cols.holderNameIdx >= 0 ? cleanStr(cells[cols.holderNameIdx], 140) : '';
      const rawAccount = cols.accountNoIdx >= 0 ? cleanStr(cells[cols.accountNoIdx], 60) : '';
      const bankName = cols.bankNameIdx >= 0 ? cleanStr(cells[cols.bankNameIdx], 120) : '';
      const rawIfsc = cols.ifscIdx >= 0 ? cleanStr(cells[cols.ifscIdx], 30) : '';
      const branchName = cols.branchNameIdx >= 0 ? cleanStr(cells[cols.branchNameIdx], 120) : '';

      const accountNumber = normalizeAccountNumber(rawAccount);
      const ifscCode = normalizeAndFixIfsc(rawIfsc);
      const primaryName = workerName || holderName;

      if (!primaryName && !accountNumber && !ifscCode) continue;
      if (looksLikeHeaderOrTotalRow(primaryName, accountNumber, ifscCode)) continue;

      detected.push({
        row_id: `row_${detected.length + 1}`,
        source_row_no: r + 1,
        detected_worker_name: primaryName,
        detected_account_holder_name: holderName || workerName,
        account_number: accountNumber,
        bank_name: bankName,
        ifsc_code: ifscCode,
        branch_name: branchName,
        confidence: 'high',
      });
    }
    return detected;
  }

  // Fallback: Headerless rows containing an IFSC code or 9-18 digit bank account number
  for (let r = 0; r < matrix.length; r++) {
    const cells = (matrix[r] || []).map((c) => cleanStr(c, 160)).filter(Boolean);
    if (cells.length === 0) continue;

    let ifscCode = '';
    let accountNumber = '';
    const textCandidates: string[] = [];

    for (const cell of cells) {
      const maybeIfsc = normalizeAndFixIfsc(cell);
      if (!ifscCode && isValidIfscCode(maybeIfsc)) {
        ifscCode = maybeIfsc;
        continue;
      }
      const digits = normalizeAccountNumber(cell);
      if (!accountNumber && digits.length >= 9 && digits.length <= 18 && digits.length >= cell.replace(/[\s-]/g, '').length - 1) {
        accountNumber = digits;
        continue;
      }
      if (/[a-zA-Z]{2,}/.test(cell) && !/^\d+$/.test(cell)) {
        textCandidates.push(cell);
      }
    }

    if (!ifscCode && !accountNumber) continue;

    let bankName = '';
    let branchName = '';
    const nameParts: string[] = [];
    for (const txt of textCandidates) {
      if (!bankName && /\b(bank|sbi|hdfc|icici|pnb|bob|axis|canara|union|ubi|uco|idbi|indusind|kotak|bandhan|gramin|iob)\b/i.test(txt)) {
        bankName = txt;
      } else if (nameParts.length === 0) {
        nameParts.push(txt);
      } else if (!branchName) {
        branchName = txt;
      }
    }

    const name = nameParts[0] || '';
    if (!name && !accountNumber && !ifscCode) continue;

    detected.push({
      row_id: `row_${detected.length + 1}`,
      source_row_no: r + 1,
      detected_worker_name: name,
      detected_account_holder_name: name,
      account_number: accountNumber,
      bank_name: bankName,
      ifsc_code: ifscCode,
      branch_name: branchName,
      confidence: 'medium',
      extraction_note: 'Detected without standard header row — verify columns.',
    });
  }

  return detected;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ');
}

function parseHtmlOrXmlTableToMatrix(rawText: string): string[][] {
  const matrix: string[][] = [];
  // HTML table rows <tr><td>...</td></tr>
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trMatch: RegExpExecArray | null;
  while ((trMatch = trRegex.exec(rawText)) !== null) {
    const rowHtml = trMatch[1] || '';
    const cells: string[] = [];
    const tdRegex = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let tdMatch: RegExpExecArray | null;
    while ((tdMatch = tdRegex.exec(rowHtml)) !== null) {
      const stripped = decodeHtmlEntities((tdMatch[1] || '').replace(/<[^>]+>/g, ' '));
      cells.push(cleanStr(stripped, 220));
    }
    if (cells.some(Boolean)) matrix.push(cells);
  }
  if (matrix.length > 0) return matrix;

  // SpreadsheetML XML <Row><Cell><Data>...</Data></Cell></Row>
  const rowRegex = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRegex.exec(rawText)) !== null) {
    const rowXml = rowMatch[1] || '';
    const cells: string[] = [];
    const cellRegex = /<Cell\b[^>]*>([\s\S]*?)<\/Cell>/gi;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRegex.exec(rowXml)) !== null) {
      const stripped = decodeHtmlEntities((cellMatch[1] || '').replace(/<[^>]+>/g, ' '));
      cells.push(cleanStr(stripped, 220));
    }
    if (cells.some(Boolean)) matrix.push(cells);
  }
  return matrix;
}

function parseDelimitedTextToMatrix(rawText: string): string[][] {
  const lines = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];

  const tabCount = lines.slice(0, 10).reduce((s, l) => s + (l.match(/\t/g) || []).length, 0);
  const commaCount = lines.slice(0, 10).reduce((s, l) => s + (l.match(/,/g) || []).length, 0);
  const delimiter = tabCount >= commaCount && tabCount > 0 ? '\t' : ',';

  return lines.map((line) => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        out.push(cleanStr(cur, 220));
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cleanStr(cur, 220));
    return out;
  });
}

function extractReadableTokensFromBinaryXls(buffer: Buffer): string[] {
  const tokens: string[] = [];
  // Extract printable ASCII runs >= 3 chars
  const ascii = buffer.toString('latin1');
  const asciiMatches = ascii.match(/[A-Za-z0-9][A-Za-z0-9 ._\-/&()]{2,80}/g) || [];
  for (const m of asciiMatches) {
    const cleaned = cleanStr(m, 120);
    if (cleaned.length >= 3 && !/^(Root Entry|Workbook|SummaryInformation|DocumentSummaryInformation|Microsoft|Calibri|Arial|Times New Roman|Sheet\d+)$/i.test(cleaned)) {
      tokens.push(cleaned);
    }
  }
  // Extract UTF-16LE runs (common in BIFF8 SST strings)
  const utf16 = buffer.toString('utf16le');
  const uMatches = utf16.match(/[A-Za-z0-9][A-Za-z0-9 ._\-/&()]{2,80}/g) || [];
  for (const m of uMatches) {
    const cleaned = cleanStr(m, 120);
    if (cleaned.length >= 3 && !/^(Root Entry|Workbook|SummaryInformation|DocumentSummaryInformation|Microsoft|Calibri|Arial|Times New Roman|Sheet\d+)$/i.test(cleaned)) {
      tokens.push(cleaned);
    }
  }
  return tokens;
}

async function extractFromExcelBuffer(
  buffer: Buffer,
  ext: string
): Promise<{ rows: SmartBankRawDetectedRow[]; method: string; warnings: string[] }> {
  const warnings: string[] = [];

  // Try ExcelJS for .xlsx and OOXML-based .xls
  const isZip = buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (ext === '.xlsx' || isZip) {
    const wb = new ExcelJS.Workbook();
    const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
    await wb.xlsx.load(ab);

    const allRows: SmartBankRawDetectedRow[] = [];
    wb.eachSheet((ws) => {
      const matrix: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
        const strRow = vals.map((cell) => excelCellToCleanString(cell));
        if (strRow.some(Boolean)) matrix.push(strRow);
      });
      const sheetRows = extractRowsFromMatrix(matrix);
      for (const r of sheetRows) {
        allRows.push({ ...r, row_id: `row_${allRows.length + 1}` });
      }
    });

    return { rows: allRows, method: 'Excel Parser (XLSX)', warnings };
  }

  // Legacy .xls handling: HTML table, SpreadsheetML XML, delimited text, or binary BIFF8
  const textUtf8 = buffer.toString('utf8');
  const htmlOrXmlMatrix = parseHtmlOrXmlTableToMatrix(textUtf8);
  if (htmlOrXmlMatrix.length > 0) {
    return {
      rows: extractRowsFromMatrix(htmlOrXmlMatrix),
      method: 'Excel Parser (XLS Table)',
      warnings,
    };
  }

  const isOle2 = buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
  if (!isOle2) {
    const delimMatrix = parseDelimitedTextToMatrix(textUtf8);
    if (delimMatrix.length > 0) {
      return {
        rows: extractRowsFromMatrix(delimMatrix),
        method: 'Excel Parser (XLS Delimited)',
        warnings,
      };
    }
  }

  // Binary BIFF8 .xls: extract readable string tokens and reconstruct records
  const tokens = extractReadableTokensFromBinaryXls(buffer);
  const rawLines = tokens.join('\n');
  const deterministic = extractRowsFromUnstructuredText(rawLines);
  if (deterministic.length > 0) {
    warnings.push('Legacy binary .xls file parsed via structured text extraction — please verify extracted columns.');
    return {
      rows: deterministic,
      method: 'Excel Parser (Legacy XLS)',
      warnings,
    };
  }

  // If Gemini is available, structure the extracted BIFF8 tokens cleanly
  if (tokens.length > 0 && process.env.GEMINI_API_KEY) {
    try {
      const aiRows = await extractBankRowsWithGeminiText(tokens.slice(0, 600).join('\n'));
      return {
        rows: aiRows,
        method: 'Hybrid Legacy XLS + Intelligent Parser',
        warnings,
      };
    } catch {
      // Non-fatal fallback
    }
  }

  warnings.push('Could not extract rows from legacy binary .xls file. Please re-save as .xlsx if rows are missing.');
  return { rows: [], method: 'Excel Parser (Legacy XLS)', warnings };
}

/**
 * Deterministic bank record extractor for text-based PDFs / unstructured text.
 * Supports:
 * - Tabular / pipe / multi-space delimited lines (e.g. "1  Ramesh Kumar  State Bank of India  123456789012  SBIN0001234  Guwahati")
 * - Multi-line label:value blocks (e.g. "Worker Name: ...\nAccount Number: ...\nIFSC: ...")
 */
function extractRowsFromUnstructuredText(text: string): SmartBankRawDetectedRow[] {
  const lines = text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return [];

  // Strategy A: Tabular multi-space / pipe / tab matrix
  const matrix: string[][] = lines.map((line) => {
    if (line.includes('|')) {
      return line.split('|').map((s) => cleanStr(s, 180)).filter(Boolean);
    }
    if (line.includes('\t')) {
      return line.split('\t').map((s) => cleanStr(s, 180));
    }
    return line.split(/\s{2,}/).map((s) => cleanStr(s, 180)).filter(Boolean);
  });

  const mappedCols = detectColumnMapping(matrix);
  if (mappedCols) {
    const tabularRows = extractRowsFromMatrix(matrix);
    if (tabularRows.length > 0) return tabularRows;
  }

  // Strategy B: Key-value block parsing (e.g. Passbook text / Worker bank form)
  const kvBlocks: SmartBankRawDetectedRow[] = [];
  let current: Partial<SmartBankRawDetectedRow> = {};
  let blockStartLine = 1;

  const flushBlock = () => {
    const name = cleanStr(current.detected_worker_name || current.detected_account_holder_name || '', 140);
    const acct = normalizeAccountNumber(current.account_number || '');
    const ifsc = normalizeAndFixIfsc(current.ifsc_code || '');
    if (name || acct || ifsc) {
      if (acct || ifsc) {
        kvBlocks.push({
          row_id: `row_${kvBlocks.length + 1}`,
          source_row_no: blockStartLine,
          detected_worker_name: name,
          detected_account_holder_name: cleanStr(current.detected_account_holder_name || name, 140),
          account_number: acct,
          bank_name: cleanStr(current.bank_name || '', 120),
          ifsc_code: ifsc,
          branch_name: cleanStr(current.branch_name || '', 120),
          confidence: 'medium',
        });
      }
    }
    current = {};
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z][A-Za-z0-9 /().#&'-]{1,40})\s*[:\-]\s*(.+)$/);
    if (kv) {
      const key = kv[1].toLowerCase().trim();
      const val = cleanStr(kv[2], 140);
      if (/\b(worker|employee|staff|manpower)\s*name\b|^name$/i.test(key)) {
        if (current.account_number || current.ifsc_code) flushBlock();
        if (!current.detected_worker_name) blockStartLine = i + 1;
        current.detected_worker_name = val;
      } else if (/\b(account|a\/c|ac)\s*holder\b|\bholder\s*name\b|\bbeneficiary\b/i.test(key)) {
        if (current.account_number && current.detected_account_holder_name) flushBlock();
        if (!current.detected_worker_name && !current.detected_account_holder_name) blockStartLine = i + 1;
        current.detected_account_holder_name = val;
      } else if (/\b(account|a\/c|ac|acc)\s*(no|num|number|#)?\b/i.test(key) && !/holder|type|status/i.test(key)) {
        current.account_number = val;
      } else if (/\bifsc\b|\bifs\s*code\b/i.test(key)) {
        current.ifsc_code = val;
      } else if (/\bbank\s*name\b|^bank$/i.test(key)) {
        current.bank_name = val;
      } else if (/\bbranch\b/i.test(key)) {
        current.branch_name = val;
      }
      continue;
    }

    // Strategy C: Single-line record containing IFSC + account digits
    const ifscMatch = line.match(/\b([A-Za-z]{4}[0Oo][A-Za-z0-9]{6})\b/);
    const acctMatch = line.match(/\b(\d{9,18})\b/);
    if (ifscMatch || acctMatch) {
      if (current.account_number || current.ifsc_code) flushBlock();
      const ifsc = ifscMatch ? normalizeAndFixIfsc(ifscMatch[1]) : '';
      const acct = acctMatch ? normalizeAccountNumber(acctMatch[1]) : '';
      let remainder = line
        .replace(ifscMatch?.[0] || '', ' ')
        .replace(acctMatch?.[0] || '', ' ')
        .replace(/^\s*\d{1,4}[.)\-\s]+/, '')
        .replace(/\s+/g, ' ')
        .trim();

      // Split out recognizable bank name from remainder if present
      let bankName = '';
      let branchName = '';
      const bankRegex = /\b(State Bank of India|Punjab National Bank|Bank of Baroda|Canara Bank|Union Bank of India|Bank of India|Indian Bank|Indian Overseas Bank|UCO Bank|Central Bank of India|HDFC Bank|ICICI Bank|Axis Bank|Kotak Mahindra Bank|IndusInd Bank|IDBI Bank|Bandhan Bank|Yes Bank|Federal Bank|Assam Gramin Vikash Bank|SBI|PNB|BOB|HDFC|ICICI|UBI|UCO|AGVB)\b/i;
      const bMatch = remainder.match(bankRegex);
      if (bMatch) {
        bankName = cleanStr(bMatch[1], 120);
        const parts = remainder.split(bMatch[0]);
        remainder = cleanStr(parts[0] || '', 140);
        branchName = cleanStr(parts[1] || '', 120);
      }

      if (remainder || acct || ifsc) {
        kvBlocks.push({
          row_id: `row_${kvBlocks.length + 1}`,
          source_row_no: i + 1,
          detected_worker_name: remainder,
          detected_account_holder_name: remainder,
          account_number: acct,
          bank_name: bankName,
          ifsc_code: ifsc,
          branch_name: branchName,
          confidence: 'medium',
        });
      }
    }
  }
  flushBlock();

  return kvBlocks;
}

const GEMINI_BANK_RECORDS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    records: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          worker_name: { type: Type.STRING },
          account_holder_name: { type: Type.STRING },
          account_number: { type: Type.STRING },
          bank_name: { type: Type.STRING },
          ifsc_code: { type: Type.STRING },
          branch_name: { type: Type.STRING },
          confidence: { type: Type.STRING },
        },
        required: ['worker_name', 'account_holder_name', 'account_number', 'bank_name', 'ifsc_code', 'branch_name'],
      },
    },
    warnings: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ['records'],
};

const BANK_EXTRACTION_PROMPT = `You are an expert Indian Banking & HR Payroll document OCR and table extraction specialist for M/s Gulshan Kumar Contract Management System (GK CMS).
Extract EVERY bank account record visible in this uploaded document (whether it is a single Bank Passbook / Cancelled Cheque or a multi-row table / scanned worker bank register).

STRICT RULES:
1. NEVER invent, guess, or fabricate missing digits, IFSC characters, names, or branches. If a field is missing or unreadable, return "".
2. worker_name: The worker / employee name printed on the document or table row (if only an account holder name is printed, copy it here too).
3. account_holder_name: Exact account holder / beneficiary name printed on the document.
4. account_number: Digits ONLY (9 to 18 digits). Pick the Bank Account Number (A/c No), NEVER CIF Number, MICR code, Mobile Number, Aadhaar, or Serial Number.
5. bank_name: Official bank name printed (e.g. "State Bank of India", "HDFC Bank", "Punjab National Bank").
6. ifsc_code: Exact 11-character uppercase RBI IFSC code (4 letters + digit 0 + 6 alphanumeric characters).
7. branch_name: Branch name printed on the passbook/cheque/sheet.
8. Return ALL rows found in the document in order. Do not skip rows.`;

function mapGeminiParsedToRawRows(parsed: Record<string, unknown>): {
  rows: SmartBankRawDetectedRow[];
  warnings: string[];
} {
  const warnings: string[] = Array.isArray(parsed.warnings)
    ? parsed.warnings.map((w) => cleanStr(w, 240)).filter(Boolean)
    : [];
  const rawList = Array.isArray(parsed.records) ? parsed.records : [];
  const rows: SmartBankRawDetectedRow[] = [];

  for (let i = 0; i < rawList.length; i++) {
    const item = (rawList[i] || {}) as Record<string, unknown>;
    const workerName = cleanStr(item.worker_name, 140);
    const holderName = cleanStr(item.account_holder_name, 140);
    const accountNumber = normalizeAccountNumber(String(item.account_number || ''));
    const bankName = cleanStr(item.bank_name, 120);
    const ifscCode = normalizeAndFixIfsc(String(item.ifsc_code || ''));
    const branchName = cleanStr(item.branch_name, 120);
    const confRaw = String(item.confidence || 'medium').toLowerCase();
    const confidence: 'high' | 'medium' | 'low' =
      confRaw === 'high' || confRaw === 'low' ? confRaw : 'medium';

    if (!workerName && !holderName && !accountNumber && !ifscCode) continue;

    rows.push({
      row_id: `row_${rows.length + 1}`,
      source_row_no: i + 1,
      detected_worker_name: workerName || holderName,
      detected_account_holder_name: holderName || workerName,
      account_number: accountNumber,
      bank_name: bankName,
      ifsc_code: ifscCode,
      branch_name: branchName,
      confidence,
    });
  }

  return { rows, warnings };
}

async function extractBankRowsWithGeminiText(rawText: string): Promise<SmartBankRawDetectedRow[]> {
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: DEFAULT_GEMINI_MODEL,
    contents: `${BANK_EXTRACTION_PROMPT}\n\nDOCUMENT TEXT:\n${rawText.slice(0, 40000)}`,
    config: {
      responseMimeType: 'application/json',
      responseSchema: GEMINI_BANK_RECORDS_SCHEMA,
    },
  });
  const parsed = JSON.parse((response.text || '{}').trim()) as Record<string, unknown>;
  return mapGeminiParsedToRawRows(parsed).rows;
}

async function extractBankRowsWithGeminiBinary(
  buffer: Buffer,
  mimeType: string
): Promise<{ rows: SmartBankRawDetectedRow[]; warnings: string[] }> {
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: DEFAULT_GEMINI_MODEL,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType,
            data: buffer.toString('base64'),
          },
        },
        { text: BANK_EXTRACTION_PROMPT },
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: GEMINI_BANK_RECORDS_SCHEMA,
    },
  });
  const parsed = JSON.parse((response.text || '{}').trim()) as Record<string, unknown>;
  return mapGeminiParsedToRawRows(parsed);
}

async function extractFromPdfBuffer(
  buffer: Buffer
): Promise<{ rows: SmartBankRawDetectedRow[]; format: string; method: string; warnings: string[] }> {
  const warnings: string[] = [];
  let extractedText = '';

  try {
    const res = await extractText(new Uint8Array(buffer), { mergePages: true });
    extractedText = String(res?.text || '').trim();
  } catch {
    extractedText = '';
  }

  const nonWsLen = extractedText.replace(/\s+/g, '').length;

  // Text-based PDF: deterministic parse first
  if (nonWsLen >= 30) {
    const deterministicRows = extractRowsFromUnstructuredText(extractedText);
    if (deterministicRows.length > 0) {
      return {
        rows: deterministicRows,
        format: 'PDF',
        method: 'PDF Text Extraction',
        warnings,
      };
    }

    // Complex layout text PDF — use Gemini structured parser if configured
    if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY') {
      try {
        const aiRows = await extractBankRowsWithGeminiText(extractedText);
        if (aiRows.length > 0) {
          return {
            rows: aiRows,
            format: 'PDF',
            method: 'PDF Text + Intelligent Detection',
            warnings,
          };
        }
      } catch (err: unknown) {
        const details = extractGeminiErrorDetails(err);
        warnings.push(`Intelligent PDF parsing fallback warning: ${details.message}`);
      }
    }
  }

  // Scanned PDF (image-only PDF or text extraction yielded no bank records) -> Vision OCR
  try {
    const ocrRes = await extractBankRowsWithGeminiBinary(buffer, 'application/pdf');
    return {
      rows: ocrRes.rows,
      format: nonWsLen < 30 ? 'PDF_SCANNED' : 'PDF',
      method: nonWsLen < 30 ? 'Scanned PDF OCR (AI Vision)' : 'PDF Vision OCR',
      warnings: [...warnings, ...ocrRes.warnings],
    };
  } catch (err: unknown) {
    const details = extractGeminiErrorDetails(err);
    throw new Error(details.message);
  }
}

async function extractFromImageBuffer(
  buffer: Buffer,
  ext: string
): Promise<{ rows: SmartBankRawDetectedRow[]; format: string; method: string; warnings: string[] }> {
  const mimeType = ext === '.png' ? 'image/png' : 'image/jpeg';
  const format = ext === '.png' ? 'PNG' : 'JPG';
  try {
    const ocrRes = await extractBankRowsWithGeminiBinary(buffer, mimeType);
    return {
      rows: ocrRes.rows,
      format,
      method: 'Image OCR (AI Vision)',
      warnings: ocrRes.warnings,
    };
  } catch (err: unknown) {
    const details = extractGeminiErrorDetails(err);
    throw new Error(details.message);
  }
}

function loadScopedWebsiteWorkers(user: AuthUser): ScopedWebsiteWorker[] {
  const scopeParams: unknown[] = [];
  const scopeClause =
    user.role === 'admin' ? '1=1' : buildWorkOrderScopeSql(user, 'w.contract_id', scopeParams);

  return db
    .prepare(
      `SELECT w.id,
              w.name,
              COALESCE(NULLIF(w.staff_code, ''), 'W-' || w.id) as staff_code,
              w.location_id,
              COALESCE(l.name, '') as location_name,
              COALESCE(w.mobile, '') as mobile,
              COALESCE(NULLIF(w.designation, ''), 'Worker') as designation,
              wba.id as bank_account_id,
              COALESCE(NULLIF(wba.record_code, ''), CASE WHEN wba.id IS NOT NULL THEN 'BNK-' || printf('%04d', wba.id) ELSE NULL END) as record_code,
              wba.bank_name,
              wba.account_holder_name,
              wba.account_number_enc,
              wba.account_number_masked,
              wba.account_number_hash,
              wba.ifsc_code,
              wba.branch_name,
              wba.verification_status,
              wba.is_deleted as bank_is_deleted
       FROM workers w
       LEFT JOIN locations l ON l.id = w.location_id
       LEFT JOIN worker_bank_accounts wba ON wba.worker_id = w.id
       WHERE COALESCE(w.is_deleted, 0) = 0
         AND (${scopeClause})
       ORDER BY w.id ASC`
    )
    .all(...scopeParams) as ScopedWebsiteWorker[];
}

function findGlobalAccountOwner(accountHash: string): {
  worker_id: number;
  worker_name: string;
  staff_code: string;
  record_code: string;
} | null {
  if (!accountHash) return null;
  const row = db
    .prepare(
      `SELECT wba.worker_id,
              COALESCE(w.name, wba.account_holder_name, 'Existing Worker') as worker_name,
              COALESCE(NULLIF(w.staff_code, ''), 'W-' || wba.worker_id) as staff_code,
              COALESCE(NULLIF(wba.record_code, ''), 'BNK-' || printf('%04d', wba.id)) as record_code
       FROM worker_bank_accounts wba
       LEFT JOIN workers w ON w.id = wba.worker_id
       WHERE wba.account_number_hash = ?
         AND COALESCE(wba.is_deleted, 0) = 0
       LIMIT 1`
    )
    .get(accountHash) as
    | { worker_id: number; worker_name: string; staff_code: string; record_code: string }
    | undefined;
  return row || null;
}

function buildExistingSnapshot(
  w: ScopedWebsiteWorker,
  includeFullAccount: boolean
): SmartBankExistingSnapshot | null {
  if (!w.bank_account_id || Number(w.bank_is_deleted || 0) !== 0) return null;
  const full =
    includeFullAccount && w.account_number_enc
      ? decryptBankSecret(w.account_number_enc)
      : undefined;
  return {
    bank_account_id: w.bank_account_id,
    record_code: w.record_code || `BNK-${String(w.bank_account_id).padStart(4, '0')}`,
    bank_name: w.bank_name || '',
    account_holder_name: w.account_holder_name || '',
    account_number_masked: w.account_number_masked || '',
    ...(full ? { account_number_full: full } : {}),
    ifsc_code: w.ifsc_code || '',
    branch_name: w.branch_name || '',
    verification_status: w.verification_status || 'Pending',
  };
}

function matchStatusLabel(status: SmartBankMatchStatus): string {
  switch (status) {
    case 'NEW_MATCHED':
      return 'Matched · New';
    case 'EXISTING_DIFFERENT':
      return 'Existing Bank (Review)';
    case 'ALREADY_SAVED_IDENTICAL':
      return 'Already Saved (Duplicate)';
    case 'ACCOUNT_CONFLICT':
      return 'Account Conflict (Review)';
    case 'AMBIGUOUS_NAME':
      return 'Same Name · Pick Worker';
    case 'INVALID_DATA':
      return 'Needs Correction';
  }
}

export interface SmartBankRecheckInputRow {
  row_id: string;
  source_row_no: number;
  worker_id?: number | null;
  detected_worker_name: string;
  detected_account_holder_name: string;
  account_number: string;
  bank_name: string;
  ifsc_code: string;
  branch_name: string;
  approve_update?: boolean;
  selected?: boolean;
}

/**
 * Matches detected bank rows STRICTLY against existing website workers,
 * auto-detects Branch/Bank from IFSC, validates account numbers & IFSC codes,
 * flags duplicate/conflicting account numbers, and separates unmatched names.
 */
export async function matchAndValidateSmartBankRows(
  user: AuthUser,
  rawRows: SmartBankRecheckInputRow[],
  options?: { preserveExplicitWorkerIds?: boolean }
): Promise<{
  matched_records: SmartBankMatchedRow[];
  unmatched_records: SmartBankUnmatchedRow[];
  summary: SmartBankDetectResponse['summary'];
  warnings: string[];
}> {
  const workers = loadScopedWebsiteWorkers(user);
  const workersById = new Map<number, ScopedWebsiteWorker>();
  const workersByExactName = new Map<string, ScopedWebsiteWorker[]>();
  const workersByNoTitleName = new Map<string, ScopedWebsiteWorker[]>();

  for (const w of workers) {
    workersById.set(w.id, w);
    const exactKey = normalizeWorkerNameExact(w.name);
    if (exactKey) {
      const list = workersByExactName.get(exactKey) || [];
      list.push(w);
      workersByExactName.set(exactKey, list);
    }
    const noTitleKey = normalizeWorkerNameNoTitle(w.name);
    if (noTitleKey) {
      const list = workersByNoTitleName.get(noTitleKey) || [];
      list.push(w);
      workersByNoTitleName.set(noTitleKey, list);
    }
  }

  // Batch IFSC lookup for valid IFSC codes missing branch or bank name
  const ifscToLookup: string[] = [];
  for (const r of rawRows) {
    const cleanIfsc = normalizeAndFixIfsc(r.ifsc_code || '');
    if (isValidIfscCode(cleanIfsc) && (!cleanStr(r.branch_name) || !cleanStr(r.bank_name))) {
      ifscToLookup.push(cleanIfsc);
    }
  }
  const ifscMap: Map<string, IfscLookupResult> =
    ifscToLookup.length > 0 ? await lookupIfscBatch(ifscToLookup, 60) : new Map();

  const includeFull = canViewFullBankDetails(user);
  const canApproveUpdates = user.role === 'admin';

  // Pass 1: Match each row strictly to existing website workers & collect account-hash usage inside this upload
  interface ResolvedDraft {
    raw: SmartBankRecheckInputRow;
    worker: ScopedWebsiteWorker | null;
    candidates: ScopedWebsiteWorker[];
    accountNumber: string;
    accountMasked: string;
    accountHash: string;
    ifscCode: string;
    bankName: string;
    branchName: string;
    bankAutoDetected: boolean;
    branchAutoDetected: boolean;
    detectedWorkerName: string;
    detectedHolderName: string;
  }

  const matchedDrafts: ResolvedDraft[] = [];
  const unmatchedRecords: SmartBankUnmatchedRow[] = [];
  const fileAccountHashToWorkers = new Map<
    string,
    Array<{ row_no: number; worker_id: number | null; worker_name: string; staff_code: string }>
  >();

  let autoDetectedBranches = 0;

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    const rowId = cleanStr(r.row_id, 64) || `row_${i + 1}`;
    const sourceRowNo = Number(r.source_row_no) > 0 ? Number(r.source_row_no) : i + 1;

    const detectedWorkerName = cleanStr(r.detected_worker_name, 140);
    const detectedHolderName = cleanStr(r.detected_account_holder_name || detectedWorkerName, 140);
    const accountNumber = normalizeAccountNumber(r.account_number || '');
    const accountMasked = accountNumber ? maskAccountNumber(accountNumber) : '';
    const accountHash = isValidAccountNumber(accountNumber) ? hashBankAccountNumber(accountNumber) : '';
    const ifscCode = normalizeAndFixIfsc(r.ifsc_code || '');
    let bankName = cleanStr(r.bank_name, 120);
    let branchName = cleanStr(r.branch_name, 120);
    let bankAutoDetected = false;
    let branchAutoDetected = false;

    if (isValidIfscCode(ifscCode)) {
      const hit = ifscMap.get(ifscCode);
      if (hit) {
        if (!branchName && hit.branch_name) {
          branchName = hit.branch_name.slice(0, 120);
          branchAutoDetected = true;
          autoDetectedBranches += 1;
        }
        if (!bankName && hit.bank_name) {
          bankName = hit.bank_name.slice(0, 120);
          bankAutoDetected = true;
        }
      }
    }

    // Resolve strictly against existing website workers
    let matchedWorker: ScopedWebsiteWorker | null = null;
    let candidates: ScopedWebsiteWorker[] = [];

    if (options?.preserveExplicitWorkerIds && r.worker_id && workersById.has(Number(r.worker_id))) {
      matchedWorker = workersById.get(Number(r.worker_id))!;
    } else {
      const lookupNames = [detectedWorkerName, detectedHolderName].filter(Boolean);
      for (const candidateName of lookupNames) {
        const exactKey = normalizeWorkerNameExact(candidateName);
        if (exactKey && workersByExactName.has(exactKey)) {
          const list = workersByExactName.get(exactKey)!;
          if (list.length === 1) {
            matchedWorker = list[0];
          } else {
            candidates = list;
          }
          break;
        }
        const noTitleKey = normalizeWorkerNameNoTitle(candidateName);
        if (noTitleKey && workersByNoTitleName.has(noTitleKey)) {
          const list = workersByNoTitleName.get(noTitleKey)!;
          if (list.length === 1) {
            matchedWorker = list[0];
          } else {
            candidates = list;
          }
          break;
        }
      }
    }

    if (!matchedWorker && candidates.length === 0) {
      unmatchedRecords.push({
        row_id: rowId,
        source_row_no: sourceRowNo,
        detected_worker_name: detectedWorkerName || '—',
        detected_account_holder_name: detectedHolderName || '—',
        account_number_masked: accountMasked || '—',
        bank_name: bankName || '—',
        ifsc_code: ifscCode || '—',
        branch_name: branchName || '—',
        reason: detectedWorkerName || detectedHolderName
          ? `No existing website worker named "${detectedWorkerName || detectedHolderName}" found in Manpower records.`
          : 'No worker name detected in this row.',
      });
      continue;
    }

    if (accountHash) {
      const list = fileAccountHashToWorkers.get(accountHash) || [];
      list.push({
        row_no: sourceRowNo,
        worker_id: matchedWorker?.id ?? null,
        worker_name: matchedWorker?.name || detectedWorkerName,
        staff_code: matchedWorker?.staff_code || '',
      });
      fileAccountHashToWorkers.set(accountHash, list);
    }

    matchedDrafts.push({
      raw: { ...r, row_id: rowId, source_row_no: sourceRowNo },
      worker: matchedWorker,
      candidates,
      accountNumber,
      accountMasked,
      accountHash,
      ifscCode,
      bankName,
      branchName,
      bankAutoDetected,
      branchAutoDetected,
      detectedWorkerName,
      detectedHolderName,
    });
  }

  // Pass 2: Classify every matched row cleanly
  const matchedRecords: SmartBankMatchedRow[] = [];
  const summary: SmartBankDetectResponse['summary'] = {
    total_detected: rawRows.length,
    matched_count: matchedDrafts.length,
    eligible_new_count: 0,
    existing_update_candidates: 0,
    already_saved_identical: 0,
    conflict_count: 0,
    invalid_or_incomplete_count: 0,
    ambiguous_count: 0,
    unmatched_count: unmatchedRecords.length,
  };

  for (const d of matchedDrafts) {
    const missingFields: string[] = [];
    const issues: string[] = [];

    if (!d.accountNumber) missingFields.push('Account Number');
    const invalidAccount = Boolean(d.accountNumber && !isValidAccountNumber(d.accountNumber));
    if (invalidAccount) {
      issues.push(`Account number has ${d.accountNumber.length} digits (expected 9–18 numeric digits)`);
    }

    if (!d.ifscCode) missingFields.push('IFSC Code');
    const invalidIfsc = Boolean(d.ifscCode && !isValidIfscCode(d.ifscCode));
    if (invalidIfsc) {
      issues.push(`Invalid IFSC "${d.ifscCode}" (must be 11-char RBI format, e.g. SBIN0001234)`);
    }

    if (!d.bankName) missingFields.push('Bank Name');
    if (missingFields.length > 0) {
      issues.push(`Missing: ${missingFields.join(', ')}`);
    }

    // Ambiguous same-name workers
    if (!d.worker && d.candidates.length > 1) {
      summary.ambiguous_count += 1;
      matchedRecords.push({
        row_id: d.raw.row_id,
        source_row_no: d.raw.source_row_no,
        worker_id: null,
        staff_code: '',
        website_worker_name: d.candidates[0].name,
        location_name: `${d.candidates.length} matching workers`,
        detected_worker_name: d.detectedWorkerName,
        detected_account_holder_name: d.detectedHolderName,
        account_number: d.accountNumber,
        account_number_masked: d.accountMasked,
        bank_name: d.bankName,
        ifsc_code: d.ifscCode,
        branch_name: d.branchName,
        branch_auto_detected: d.branchAutoDetected,
        bank_auto_detected: d.bankAutoDetected,
        match_status: 'AMBIGUOUS_NAME',
        match_status_label: matchStatusLabel('AMBIGUOUS_NAME'),
        match_note: `${d.candidates.length} existing website workers share the name "${d.candidates[0].name}". Click Edit to choose the exact Worker ID.`,
        can_select: false,
        requires_update_approval: false,
        approve_update: false,
        selected: false,
        issues: [...issues, 'Multiple workers share this name — select exact Worker ID before importing.'],
        missing_fields: missingFields,
        invalid_ifsc: invalidIfsc,
        invalid_account: invalidAccount,
        name_mismatch_warning: '',
        existing_bank: null,
        conflict_info: null,
        candidate_workers: d.candidates.map((c) => ({
          worker_id: c.id,
          staff_code: c.staff_code,
          worker_name: c.name,
          location_name: c.location_name,
          mobile: c.mobile,
          has_bank_account: Boolean(c.bank_account_id && Number(c.bank_is_deleted || 0) === 0),
        })),
      });
      continue;
    }

    const w = d.worker!;
    const existingBank = buildExistingSnapshot(w, includeFull);
    const nameMismatchWarning =
      d.detectedHolderName && namesLookDifferent(w.name, d.detectedHolderName)
        ? `Account Holder Name ("${d.detectedHolderName}") differs from Website Worker Name ("${w.name}") — verify before saving.`
        : '';

    // Check account conflict against DB (another worker owns this account number)
    let conflictInfo: SmartBankMatchedRow['conflict_info'] = null;
    if (d.accountHash) {
      const dbOwner = findGlobalAccountOwner(d.accountHash);
      if (dbOwner && dbOwner.worker_id !== w.id) {
        conflictInfo = {
          worker_id: dbOwner.worker_id,
          worker_name: dbOwner.worker_name,
          staff_code: dbOwner.staff_code,
          record_code: dbOwner.record_code,
          source: 'database',
          detail: `Account ${d.accountMasked} is already saved for another worker: ${dbOwner.worker_name} (${dbOwner.staff_code}, ${dbOwner.record_code}). Flagged for manual review — cannot auto-link.`,
        };
      }
    }

    // Check account conflict inside the SAME uploaded file (same account number on 2+ different workers)
    if (!conflictInfo && d.accountHash) {
      const fileOwners = (fileAccountHashToWorkers.get(d.accountHash) || []).filter(
        (x) => x.worker_id !== null && x.worker_id !== w.id
      );
      if (fileOwners.length > 0) {
        const other = fileOwners[0];
        conflictInfo = {
          worker_id: other.worker_id,
          worker_name: other.worker_name,
          staff_code: other.staff_code,
          source: 'uploaded_file',
          detail: `Account ${d.accountMasked} appears against multiple workers in this file (also row #${other.row_no}: ${other.worker_name}${other.staff_code ? ` / ${other.staff_code}` : ''}). Flagged for manual review.`,
        };
      }
    }

    let status: SmartBankMatchStatus;
    let note: string;
    let canSelect = false;
    let requiresUpdateApproval = false;
    let approveUpdate = false;
    let selected = false;

    if (conflictInfo) {
      status = 'ACCOUNT_CONFLICT';
      note = conflictInfo.detail;
      issues.push(conflictInfo.detail);
      summary.conflict_count += 1;
    } else if (missingFields.length > 0 || invalidAccount || invalidIfsc) {
      status = 'INVALID_DATA';
      note = issues.join('; ');
      summary.invalid_or_incomplete_count += 1;
    } else if (existingBank) {
      const sameAccountHash = w.account_number_hash === d.accountHash;
      const sameIfsc = normalizeAndFixIfsc(existingBank.ifsc_code) === d.ifscCode;
      const sameBank = cleanStr(existingBank.bank_name).toLowerCase() === d.bankName.toLowerCase();
      const sameBranch =
        !d.branchName || cleanStr(existingBank.branch_name).toLowerCase() === d.branchName.toLowerCase();
      const sameHolder =
        !d.detectedHolderName ||
        normalizeWorkerNameExact(existingBank.account_holder_name) === normalizeWorkerNameExact(d.detectedHolderName);

      if (sameAccountHash && sameIfsc && sameBank && sameBranch && sameHolder) {
        status = 'ALREADY_SAVED_IDENTICAL';
        note = `Exact same bank details are already saved (${existingBank.record_code}). Skipped safely to prevent duplicates.`;
        summary.already_saved_identical += 1;
      } else {
        status = 'EXISTING_DIFFERENT';
        requiresUpdateApproval = true;
        approveUpdate = Boolean(canApproveUpdates && d.raw.approve_update);
        canSelect = canApproveUpdates;
        selected = Boolean(approveUpdate && d.raw.selected);
        note = canApproveUpdates
          ? `${w.name} (${w.staff_code}) already has ${existingBank.record_code} (${existingBank.account_number_masked} / ${existingBank.ifsc_code}). Compare side by side and choose Skip or Approve Update.`
          : `${w.name} (${w.staff_code}) already has ${existingBank.record_code}. Only Admin can approve updating existing bank details.`;
        summary.existing_update_candidates += 1;
      }
    } else {
      status = 'NEW_MATCHED';
      canSelect = true;
      // Admin-controlled selection: default unchecked on initial upload OR preserve explicit selection on re-check
      selected = Boolean(d.raw.selected);
      const extras: string[] = [];
      if (d.bankAutoDetected) extras.push(`Bank auto-detected (${d.bankName})`);
      if (d.branchAutoDetected) extras.push(`Branch auto-detected from IFSC (${d.branchName})`);
      note = `Matched to ${w.name} (${w.staff_code})${extras.length ? ` · ${extras.join('; ')}` : ''}. Select checkbox to include in import.`;
      summary.eligible_new_count += 1;
    }

    matchedRecords.push({
      row_id: d.raw.row_id,
      source_row_no: d.raw.source_row_no,
      worker_id: w.id,
      staff_code: w.staff_code,
      website_worker_name: w.name,
      location_name: w.location_name,
      detected_worker_name: d.detectedWorkerName,
      detected_account_holder_name: d.detectedHolderName || w.name,
      account_number: d.accountNumber,
      account_number_masked: d.accountMasked,
      bank_name: d.bankName,
      ifsc_code: d.ifscCode,
      branch_name: d.branchName,
      branch_auto_detected: d.branchAutoDetected,
      bank_auto_detected: d.bankAutoDetected,
      match_status: status,
      match_status_label: matchStatusLabel(status),
      match_note: note,
      can_select: canSelect,
      requires_update_approval: requiresUpdateApproval,
      approve_update: approveUpdate,
      selected,
      issues,
      missing_fields: missingFields,
      invalid_ifsc: invalidIfsc,
      invalid_account: invalidAccount,
      name_mismatch_warning: nameMismatchWarning,
      existing_bank: existingBank,
      conflict_info: conflictInfo,
    });
  }

  const warnings: string[] = [];
  if (autoDetectedBranches > 0) {
    warnings.push(`Auto-detected Branch Name from RBI IFSC directory for ${autoDetectedBranches} record(s).`);
  }
  if (unmatchedRecords.length > 0) {
    warnings.push(
      `${unmatchedRecords.length} detected name(s) do not exist in GK CMS Manpower records and were placed in "Unmatched Records". They will NOT be imported or created automatically.`
    );
  }
  if (summary.existing_update_candidates > 0) {
    warnings.push(
      `${summary.existing_update_candidates} matched worker(s) already have saved bank details. Existing details are protected and will NOT be overwritten unless Admin explicitly approves an update.`
    );
  }
  if (summary.conflict_count > 0) {
    warnings.push(
      `${summary.conflict_count} record(s) have duplicate/conflicting bank account numbers across multiple workers and are locked for manual review.`
    );
  }

  return {
    matched_records: matchedRecords,
    unmatched_records: unmatchedRecords,
    summary,
    warnings,
  };
}

/**
 * Full detection pipeline: validates upload -> extracts records from Excel/PDF/Image ->
 * matches strictly against existing GK CMS website workers -> returns preview payload.
 */
export async function detectSmartBankAccountsFromFile(
  user: AuthUser,
  file: { buffer: Buffer; originalname: string }
): Promise<SmartBankDetectResponse> {
  if ((user.role !== 'admin' && user.role !== 'manager') || isSupervisorUser(user)) {
    throw new Error('Access denied: Only authorized Admin or Manager accounts can run Smart Bank Details detection.');
  }

  const check = validateSmartBankUploadFile(file.buffer, file.originalname);
  if (!check.valid) {
    throw new Error(check.error || 'Unsupported file.');
  }

  let rawRows: SmartBankRawDetectedRow[] = [];
  let sourceFormat = check.ext.replace('.', '').toUpperCase();
  let detectionMethod = '';
  let extractWarnings: string[] = [];

  if (check.ext === '.xlsx' || check.ext === '.xls') {
    const res = await extractFromExcelBuffer(file.buffer, check.ext);
    rawRows = res.rows;
    detectionMethod = res.method;
    extractWarnings = res.warnings;
  } else if (check.ext === '.pdf') {
    const res = await extractFromPdfBuffer(file.buffer);
    rawRows = res.rows;
    sourceFormat = res.format;
    detectionMethod = res.method;
    extractWarnings = res.warnings;
  } else {
    const res = await extractFromImageBuffer(file.buffer, check.ext);
    rawRows = res.rows;
    sourceFormat = res.format;
    detectionMethod = res.method;
    extractWarnings = res.warnings;
  }

  const matched = await matchAndValidateSmartBankRows(
    user,
    rawRows.map((r) => ({
      row_id: r.row_id,
      source_row_no: r.source_row_no,
      detected_worker_name: r.detected_worker_name,
      detected_account_holder_name: r.detected_account_holder_name,
      account_number: r.account_number,
      bank_name: r.bank_name,
      ifsc_code: r.ifsc_code,
      branch_name: r.branch_name,
      selected: false, // Admin must explicitly select before importing
      approve_update: false,
    }))
  );

  logActivity(
    user,
    'BANK_SMART_IMPORT_DETECTED',
    'Worker Bank Accounts',
    undefined,
    `Detected ${rawRows.length} bank row(s) from ${cleanStr(file.originalname, 120)} (${sourceFormat} / ${detectionMethod}): ${matched.summary.matched_count} matched existing website workers, ${matched.summary.unmatched_count} unmatched.`
  );

  return {
    ok: true,
    source_filename: cleanStr(file.originalname, 160),
    source_format: sourceFormat,
    detection_method: detectionMethod,
    summary: matched.summary,
    matched_records: matched.matched_records,
    unmatched_records: matched.unmatched_records,
    warnings: [...extractWarnings, ...matched.warnings],
  };
}

function allocateRecordCode(reserved: Set<string>): string {
  const maxRow = db
    .prepare(`SELECT COALESCE(MAX(id), 0) as max_id FROM worker_bank_accounts`)
    .get() as { max_id: number };
  let seq = Number(maxRow?.max_id || 0) + 1;
  while (seq < 1000000) {
    const candidate = `BNK-${String(seq).padStart(4, '0')}`;
    if (!reserved.has(candidate)) {
      const exists = db
        .prepare(`SELECT 1 FROM worker_bank_accounts WHERE record_code = ? LIMIT 1`)
        .get(candidate);
      if (!exists) {
        reserved.add(candidate);
        return candidate;
      }
    }
    seq += 1;
  }
  const fb = `BNK-${Date.now()}`;
  reserved.add(fb);
  return fb;
}

/**
 * Admin-controlled transactional commit for explicitly selected matched worker bank records.
 * - NEVER creates new workers.
 * - NEVER overwrites an existing bank account unless user.role === 'admin' AND row.approve_update === true.
 * - Uses per-row SAVEPOINT inside a SQLite transaction so a single failure never corrupts other rows or existing data.
 * - Persists masked batch audit history in worker_bank_import_batches and row-level audit in worker_bank_account_audit.
 */
export async function commitSmartBankSelectedRows(
  user: AuthUser,
  selectedRows: SmartBankCommitRowInput[],
  meta: {
    source_filename: string;
    source_format: string;
    detection_method: string;
    total_detected: number;
    matched_count: number;
    unmatched_count: number;
    unmatched_names?: string[];
  }
): Promise<SmartBankCommitResponse> {
  if ((user.role !== 'admin' && user.role !== 'manager') || isSupervisorUser(user)) {
    throw new Error('Access denied: Only authorized Admin or Manager accounts can import bank details.');
  }

  if (!Array.isArray(selectedRows) || selectedRows.length === 0) {
    throw new Error('Please select at least one matched worker record to import.');
  }

  // Pre-resolve IFSC branch/bank details outside SQLite transaction
  const ifscList: string[] = [];
  for (const r of selectedRows) {
    const cleanIfsc = normalizeAndFixIfsc(r.ifsc_code || '');
    if (isValidIfscCode(cleanIfsc) && (!cleanStr(r.branch_name) || !cleanStr(r.bank_name))) {
      ifscList.push(cleanIfsc);
    }
  }
  const ifscMap = ifscList.length > 0 ? await lookupIfscBatch(ifscList, 60) : new Map<string, IfscLookupResult>();

  const scopedWorkers = loadScopedWebsiteWorkers(user);
  const workerMap = new Map<number, ScopedWebsiteWorker>(scopedWorkers.map((w) => [w.id, w]));

  const summary = {
    total_selected: selectedRows.length,
    saved_new: 0,
    updated_existing: 0,
    skipped: 0,
    unmatched: Math.max(0, Number(meta.unmatched_count) || 0),
    failed: 0,
  };
  const items: SmartBankCommitOutcomeItem[] = [];

  const insertAccountStmt = db.prepare(
    `INSERT INTO worker_bank_accounts (
      record_code, worker_id, location_id, designation, account_status,
      bank_name, account_holder_name,
      account_number_enc, account_number_masked, account_last4, account_number_hash,
      ifsc_code, branch_name, upi_id_enc, upi_id_masked,
      verification_status, verification_remarks,
      created_by, updated_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?, ?, ?, ?, '', '', 'Pending', ?, ?, ?, datetime('now'), datetime('now'))`
  );

  const updateAccountStmt = db.prepare(
    `UPDATE worker_bank_accounts
     SET bank_name = ?,
         account_holder_name = ?,
         account_number_enc = ?,
         account_number_masked = ?,
         account_last4 = ?,
         account_number_hash = ?,
         ifsc_code = ?,
         branch_name = ?,
         account_status = 'Active',
         is_deleted = 0,
         deleted_by = NULL,
         deleted_at = NULL,
         delete_reason = '',
         verification_status = 'Pending',
         verification_remarks = ?,
         updated_by = ?,
         updated_at = datetime('now'),
         row_version = COALESCE(row_version, 1) + 1
     WHERE id = ?`
  );

  const insertAuditStmt = db.prepare(
    `INSERT INTO worker_bank_account_audit (
      bank_account_id, worker_id, location_id, action,
      previous_snapshot_json, new_snapshot_json, changed_fields, remarks,
      actor_id, actor_name, actor_role
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const insertBatchStmt = db.prepare(
    `INSERT INTO worker_bank_import_batches (
      source_filename, source_format, detection_method,
      total_detected, matched_count, unmatched_count, selected_count,
      saved_new_count, updated_count, skipped_count, failed_count,
      summary_json, actor_id, actor_name, actor_role, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  );

  let batchId = 0;

  const runCommit = db.transaction(() => {
    const reservedCodes = new Set<string>();
    const seenCommitHashes = new Map<string, number>();
    const seenCommitWorkers = new Set<number>();

    for (let i = 0; i < selectedRows.length; i++) {
      const row = selectedRows[i];
      const rowId = cleanStr(row.row_id, 64) || `row_${i + 1}`;
      const sourceRowNo = Number(row.source_row_no) > 0 ? Number(row.source_row_no) : i + 1;
      const workerId = Number(row.worker_id);
      const worker = workerMap.get(workerId);

      const accountNumber = normalizeAccountNumber(row.account_number || '');
      const accountMasked = accountNumber ? maskAccountNumber(accountNumber) : '';
      const ifscCode = normalizeAndFixIfsc(row.ifsc_code || '');
      let bankName = cleanStr(row.bank_name, 120);
      let branchName = cleanStr(row.branch_name, 120);
      if (isValidIfscCode(ifscCode)) {
        const hit = ifscMap.get(ifscCode);
        if (hit) {
          if (!branchName && hit.branch_name) branchName = hit.branch_name.slice(0, 120);
          if (!bankName && hit.bank_name) bankName = hit.bank_name.slice(0, 120);
        }
      }

      const holderName = cleanStr(row.detected_account_holder_name || worker?.name || '', 120);

      const baseItem = {
        row_id: rowId,
        source_row_no: sourceRowNo,
        worker_id: worker?.id ?? null,
        staff_code: worker?.staff_code || '',
        website_worker_name: worker?.name || cleanStr(row.detected_worker_name, 140),
        account_holder_name: holderName,
        account_number_masked: accountMasked,
        bank_name: bankName,
        ifsc_code: ifscCode,
        branch_name: branchName,
      };

      // Strict Rule 3: Worker MUST exist in website Manpower records
      if (!worker) {
        summary.skipped += 1;
        items.push({
          ...baseItem,
          outcome: 'SKIPPED',
          reason: 'Rejected: Worker does not exist in authorized GK CMS Manpower records (never auto-created).',
        });
        continue;
      }

      if (seenCommitWorkers.has(worker.id)) {
        summary.skipped += 1;
        items.push({
          ...baseItem,
          outcome: 'SKIPPED',
          reason: 'Skipped: Worker already processed earlier in this import batch.',
        });
        continue;
      }

      if (!isValidAccountNumber(accountNumber)) {
        summary.failed += 1;
        items.push({
          ...baseItem,
          outcome: 'FAILED',
          reason: 'Invalid account number (must be 9–18 numeric digits).',
        });
        continue;
      }

      if (!isValidIfscCode(ifscCode)) {
        summary.failed += 1;
        items.push({
          ...baseItem,
          outcome: 'FAILED',
          reason: 'Invalid IFSC code (must be 11-character RBI format).',
        });
        continue;
      }

      if (!bankName) {
        summary.failed += 1;
        items.push({
          ...baseItem,
          outcome: 'FAILED',
          reason: 'Bank name is required.',
        });
        continue;
      }

      const accountHash = hashBankAccountNumber(accountNumber);

      // Check duplicate account number within this batch across different workers
      const priorWorkerForHash = seenCommitHashes.get(accountHash);
      if (priorWorkerForHash !== undefined && priorWorkerForHash !== worker.id) {
        summary.skipped += 1;
        items.push({
          ...baseItem,
          outcome: 'SKIPPED',
          reason: 'Skipped: Same bank account number appears for multiple workers in this batch (manual review required).',
        });
        continue;
      }

      // Check live DB uniqueness: never link an account number that belongs to another worker
      const globalOwner = findGlobalAccountOwner(accountHash);
      if (globalOwner && globalOwner.worker_id !== worker.id) {
        summary.skipped += 1;
        items.push({
          ...baseItem,
          outcome: 'SKIPPED',
          reason: `Skipped: Account ${accountMasked} already belongs to ${globalOwner.worker_name} (${globalOwner.staff_code}).`,
        });
        continue;
      }

      // Check existing bank row for this worker
      const existingRow = db
        .prepare(
          `SELECT id, COALESCE(NULLIF(record_code, ''), 'BNK-' || printf('%04d', id)) as record_code,
                  designation, bank_name, account_holder_name, account_number_masked, account_number_hash,
                  ifsc_code, branch_name, upi_id_masked, proof_file_id, account_status,
                  verification_status, verification_remarks, COALESCE(is_deleted, 0) as is_deleted
           FROM worker_bank_accounts
           WHERE worker_id = ?
           LIMIT 1`
        )
        .get(worker.id) as
        | {
            id: number;
            record_code: string;
            designation: string;
            bank_name: string;
            account_holder_name: string;
            account_number_masked: string;
            account_number_hash: string;
            ifsc_code: string;
            branch_name: string;
            upi_id_masked: string;
            proof_file_id: string | null;
            account_status: string;
            verification_status: string;
            verification_remarks: string;
            is_deleted: number;
          }
        | undefined;

      const savepoint = `smart_bank_r_${i}`;
      const accountEnc = encryptBankSecret(accountNumber);
      const last4 = extractAccountLast4(accountNumber);
      const sourceNote = `Smart Bank Import (${cleanStr(meta.source_filename, 90)} · ${cleanStr(meta.source_format, 20)})${
        row.edited_by_admin ? ' · Reviewed/Edited by Admin' : ''
      }`;

      try {
        db.exec(`SAVEPOINT ${savepoint}`);

        if (existingRow && existingRow.is_deleted === 0) {
          // Strict Rule 5: NEVER overwrite existing bank details without explicit Admin approval!
          if (!row.approve_update || user.role !== 'admin') {
            db.exec(`RELEASE SAVEPOINT ${savepoint}`);
            summary.skipped += 1;
            items.push({
              ...baseItem,
              record_code: existingRow.record_code,
              outcome: 'SKIPPED',
              reason: `Existing bank record (${existingRow.record_code}) preserved untouched — Admin update approval was not granted.`,
            });
            continue;
          }

          // Check if identical
          if (
            existingRow.account_number_hash === accountHash &&
            normalizeAndFixIfsc(existingRow.ifsc_code) === ifscCode &&
            cleanStr(existingRow.bank_name).toLowerCase() === bankName.toLowerCase() &&
            (!branchName || cleanStr(existingRow.branch_name).toLowerCase() === branchName.toLowerCase()) &&
            normalizeWorkerNameExact(existingRow.account_holder_name) === normalizeWorkerNameExact(holderName)
          ) {
            db.exec(`RELEASE SAVEPOINT ${savepoint}`);
            summary.skipped += 1;
            items.push({
              ...baseItem,
              record_code: existingRow.record_code,
              outcome: 'SKIPPED',
              reason: `Skipped: Existing record (${existingRow.record_code}) already has identical bank details.`,
            });
            continue;
          }

          const prevSnapshot = {
            record_code: existingRow.record_code,
            designation: existingRow.designation || worker.designation,
            bank_name: existingRow.bank_name,
            account_holder_name: existingRow.account_holder_name,
            account_number_masked: existingRow.account_number_masked,
            ifsc_code: existingRow.ifsc_code,
            branch_name: existingRow.branch_name,
            upi_id_masked: existingRow.upi_id_masked || '',
            proof_file_id: existingRow.proof_file_id,
            account_status: existingRow.account_status || 'Active',
            verification_status: existingRow.verification_status,
            verification_remarks: existingRow.verification_remarks,
          };

          const updateRemarks = `Admin-approved update via ${sourceNote}`.slice(0, 400);
          updateAccountStmt.run(
            bankName,
            holderName,
            accountEnc,
            accountMasked,
            last4,
            accountHash,
            ifscCode,
            branchName,
            updateRemarks,
            user.id,
            existingRow.id
          );

          const newSnapshot = {
            ...prevSnapshot,
            bank_name: bankName,
            account_holder_name: holderName,
            account_number_masked: accountMasked,
            ifsc_code: ifscCode,
            branch_name: branchName,
            account_status: 'Active',
            verification_status: 'Pending',
            verification_remarks: updateRemarks,
          };

          const changed: string[] = [];
          if (existingRow.bank_name !== bankName) changed.push('bank_name');
          if (existingRow.account_holder_name !== holderName) changed.push('account_holder_name');
          if (existingRow.account_number_hash !== accountHash) changed.push('account_number');
          if (existingRow.ifsc_code !== ifscCode) changed.push('ifsc_code');
          if (existingRow.branch_name !== branchName) changed.push('branch_name');

          insertAuditStmt.run(
            existingRow.id,
            worker.id,
            worker.location_id,
            'UPDATED',
            JSON.stringify(prevSnapshot),
            JSON.stringify(newSnapshot),
            changed.join(', ') || 'smart_import_update',
            updateRemarks,
            user.id,
            user.full_name,
            user.role
          );

          db.exec(`RELEASE SAVEPOINT ${savepoint}`);
          seenCommitHashes.set(accountHash, worker.id);
          seenCommitWorkers.add(worker.id);
          summary.updated_existing += 1;
          items.push({
            ...baseItem,
            record_code: existingRow.record_code,
            outcome: 'UPDATED_EXISTING',
            reason: `Updated existing record (${existingRow.record_code}) with explicit Admin approval.`,
          });
        } else if (existingRow && existingRow.is_deleted === 1) {
          // Soft-deleted legacy record exists for unique worker_id -> reactivate with Admin selection
          if (user.role !== 'admin') {
            db.exec(`RELEASE SAVEPOINT ${savepoint}`);
            summary.skipped += 1;
            items.push({
              ...baseItem,
              record_code: existingRow.record_code,
              outcome: 'SKIPPED',
              reason: `Worker has archived bank record (${existingRow.record_code}); Admin approval required to restore.`,
            });
            continue;
          }
          const restoreRemarks = `Saved via ${sourceNote}`.slice(0, 400);
          updateAccountStmt.run(
            bankName,
            holderName,
            accountEnc,
            accountMasked,
            last4,
            accountHash,
            ifscCode,
            branchName,
            restoreRemarks,
            user.id,
            existingRow.id
          );
          const newSnapshot = {
            record_code: existingRow.record_code,
            designation: worker.designation,
            bank_name: bankName,
            account_holder_name: holderName,
            account_number_masked: accountMasked,
            ifsc_code: ifscCode,
            branch_name: branchName,
            upi_id_masked: '',
            proof_file_id: null,
            account_status: 'Active',
            verification_status: 'Pending',
            verification_remarks: restoreRemarks,
          };
          insertAuditStmt.run(
            existingRow.id,
            worker.id,
            worker.location_id,
            'CREATED',
            '{}',
            JSON.stringify(newSnapshot),
            'bank_name, account_holder_name, account_number, ifsc_code, branch_name',
            restoreRemarks,
            user.id,
            user.full_name,
            user.role
          );
          db.exec(`RELEASE SAVEPOINT ${savepoint}`);
          seenCommitHashes.set(accountHash, worker.id);
          seenCommitWorkers.add(worker.id);
          summary.saved_new += 1;
          items.push({
            ...baseItem,
            record_code: existingRow.record_code,
            outcome: 'SAVED_NEW',
            reason: `Saved bank account (${existingRow.record_code}).`,
          });
        } else {
          // Brand new bank account row — strict INSERT
          const recordCode = allocateRecordCode(reservedCodes);
          const createRemarks = `Added via ${sourceNote}`.slice(0, 400);

          const info = insertAccountStmt.run(
            recordCode,
            worker.id,
            worker.location_id,
            worker.designation || 'Worker',
            bankName,
            holderName,
            accountEnc,
            accountMasked,
            last4,
            accountHash,
            ifscCode,
            branchName,
            createRemarks,
            user.id,
            user.id
          );
          const newId = Number(info.lastInsertRowid);

          const newSnapshot = {
            record_code: recordCode,
            designation: worker.designation || 'Worker',
            bank_name: bankName,
            account_holder_name: holderName,
            account_number_masked: accountMasked,
            ifsc_code: ifscCode,
            branch_name: branchName,
            upi_id_masked: '',
            proof_file_id: null,
            account_status: 'Active',
            verification_status: 'Pending',
            verification_remarks: createRemarks,
          };

          insertAuditStmt.run(
            newId,
            worker.id,
            worker.location_id,
            'CREATED',
            '{}',
            JSON.stringify(newSnapshot),
            'bank_name, account_holder_name, account_number, ifsc_code, branch_name',
            createRemarks,
            user.id,
            user.full_name,
            user.role
          );

          db.exec(`RELEASE SAVEPOINT ${savepoint}`);
          seenCommitHashes.set(accountHash, worker.id);
          seenCommitWorkers.add(worker.id);
          summary.saved_new += 1;
          items.push({
            ...baseItem,
            record_code: recordCode,
            outcome: 'SAVED_NEW',
            reason: `Saved new bank account (${recordCode}).`,
          });
        }
      } catch (err: unknown) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } catch {
          // ignore
        }
        const msg = err instanceof Error ? err.message : 'Database error';
        summary.failed += 1;
        items.push({
          ...baseItem,
          outcome: 'FAILED',
          reason: /UNIQUE constraint/i.test(msg)
            ? 'Blocked by database uniqueness constraint (duplicate account number or worker bank record).'
            : `Database save failed (isolated to this row): ${msg}`,
        });
      }
    }

    // Store immutable masked batch history
    const batchPayload = {
      items: items.slice(0, 200),
      unmatched_names: (meta.unmatched_names || []).slice(0, 200),
    };
    const batchInfo = insertBatchStmt.run(
      cleanStr(meta.source_filename, 160),
      cleanStr(meta.source_format, 32),
      cleanStr(meta.detection_method, 80),
      Math.max(0, Number(meta.total_detected) || selectedRows.length),
      Math.max(0, Number(meta.matched_count) || selectedRows.length),
      summary.unmatched,
      summary.total_selected,
      summary.saved_new,
      summary.updated_existing,
      summary.skipped,
      summary.failed,
      JSON.stringify(batchPayload),
      user.id,
      user.full_name,
      user.role
    );
    batchId = Number(batchInfo.lastInsertRowid);
  });

  runCommit();
  checkpointDatabase();

  logActivity(
    user,
    'BANK_SMART_IMPORT_COMMITTED',
    'Worker Bank Accounts',
    batchId,
    `Smart Bank Import #${batchId} (${cleanStr(meta.source_filename, 100)}): ${summary.saved_new} new saved, ${summary.updated_existing} Admin-approved updates, ${summary.skipped} skipped, ${summary.unmatched} unmatched, ${summary.failed} failed.`
  );

  return {
    ok: true,
    batch_id: batchId,
    summary,
    items,
  };
}

export interface SmartBankImportBatchRow {
  id: number;
  source_filename: string;
  source_format: string;
  detection_method: string;
  total_detected: number;
  matched_count: number;
  unmatched_count: number;
  selected_count: number;
  saved_new_count: number;
  updated_count: number;
  skipped_count: number;
  failed_count: number;
  actor_name: string;
  actor_role: string;
  created_at: string;
  items: SmartBankCommitOutcomeItem[];
  unmatched_names: string[];
}

export function listSmartBankImportHistory(limit = 50): SmartBankImportBatchRow[] {
  const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 200);
  const rows = db
    .prepare(
      `SELECT id, source_filename, source_format, detection_method,
              total_detected, matched_count, unmatched_count, selected_count,
              saved_new_count, updated_count, skipped_count, failed_count,
              summary_json, actor_name, actor_role, created_at
       FROM worker_bank_import_batches
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(safeLimit) as Array<{
    id: number;
    source_filename: string;
    source_format: string;
    detection_method: string;
    total_detected: number;
    matched_count: number;
    unmatched_count: number;
    selected_count: number;
    saved_new_count: number;
    updated_count: number;
    skipped_count: number;
    failed_count: number;
    summary_json: string;
    actor_name: string;
    actor_role: string;
    created_at: string;
  }>;

  return rows.map((r) => {
    let parsed: { items?: SmartBankCommitOutcomeItem[]; unmatched_names?: string[] } = {};
    try {
      parsed = JSON.parse(r.summary_json || '{}');
    } catch {
      parsed = {};
    }
    return {
      id: r.id,
      source_filename: r.source_filename,
      source_format: r.source_format,
      detection_method: r.detection_method,
      total_detected: r.total_detected,
      matched_count: r.matched_count,
      unmatched_count: r.unmatched_count,
      selected_count: r.selected_count,
      saved_new_count: r.saved_new_count,
      updated_count: r.updated_count,
      skipped_count: r.skipped_count,
      failed_count: r.failed_count,
      actor_name: r.actor_name,
      actor_role: r.actor_role,
      created_at: r.created_at,
      items: Array.isArray(parsed.items) ? parsed.items : [],
      unmatched_names: Array.isArray(parsed.unmatched_names) ? parsed.unmatched_names : [],
    };
  });
}
