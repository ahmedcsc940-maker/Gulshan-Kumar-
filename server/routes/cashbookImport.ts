import crypto from 'crypto';
import path from 'path';
import multer from 'multer';
import { GoogleGenAI, Type } from '@google/genai';
import { PDFDocument } from '@cantoo/pdf-lib';
import { extractText } from 'unpdf';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  canAccessContract,
  hasGranularPermission,
  logActivity,
  requireAuth,
  requirePermission,
  requireRole,
  type AuthedRequest,
} from '../auth.ts';
import { savePrivateFile } from '../fileStorage.ts';
import { buildExpenseFingerprint } from '../expenseExtractor.ts';
import { rememberExpenseOption } from './financeDocs.ts';

export const cashbookImportRouter = Router();

const EXPENSE_CATEGORIES = [
  'Site Expenses',
  'Fuel',
  'Transport',
  'Food',
  'Ration',
  'Room Rent',
  'Materials',
  'Labour',
  'Scaffolding',
  'Painting',
  'Other',
];

const CREDIT_CATEGORIES = [
  'Client Payment',
  'RA Bill Payment',
  'Advance Received',
  'Refund',
  'Transfer',
  'Other',
];

const PAYMENT_MODES = ['Cash', 'Bank Transfer', 'UPI', 'Cheque', 'Other'];

const cashbookUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 25 * 1024 * 1024, // 25 MB max PDF
    files: 1,
  },
});

function isPdfMagicBytes(buf: Buffer | undefined): boolean {
  if (!buf || buf.length < 5) return false;
  return buf.subarray(0, 5).toString('ascii') === '%PDF-';
}

function normalizeIsoDate(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YY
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

  // e.g. "05 Mar 2026" or "5-Mar-26"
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

  return '';
}

function normalizePaymentMode(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'Cash';
  if (s.includes('upi') || s.includes('gpay') || s.includes('phonepe') || s.includes('paytm') || s.includes('bhim')) {
    return 'UPI';
  }
  if (s.includes('cheque') || s.includes('chq') || s.includes('check')) return 'Cheque';
  if (
    s.includes('bank') ||
    s.includes('neft') ||
    s.includes('rtgs') ||
    s.includes('imps') ||
    s.includes('online') ||
    s.includes('transfer') ||
    s.includes('account')
  ) {
    return 'Bank Transfer';
  }
  if (s.includes('cash')) return 'Cash';
  const exact = PAYMENT_MODES.find((m) => m.toLowerCase() === s);
  return exact || 'Other';
}

function classifyDebitCategory(rawCategory: unknown, combinedText: string): string {
  const cleaned = String(rawCategory || '').trim();
  const exact = EXPENSE_CATEGORIES.find((c) => c.toLowerCase() === cleaned.toLowerCase());
  if (exact) return exact;

  const lower = `${cleaned} ${combinedText}`.toLowerCase();
  if (/\b(diesel|petrol|fuel|hpcl|bpcl|pump|cng)\b/.test(lower)) return 'Fuel';
  if (/\b(transport|freight|tempo|truck|auto|cab|toll|travel|bus|train|bhada|kiraya)\b/.test(lower)) return 'Transport';
  if (/\b(ration|kirana|grocery|rice|atta|dal|oil|sabzi|vegetables|milk)\b/.test(lower)) return 'Ration';
  if (/\b(room\s*rent|quarters|accommodation|lodging|hostel|rent|electricity|bijli)\b/.test(lower)) return 'Room Rent';
  if (/\b(food|tea|chai|snacks|canteen|lunch|dinner|breakfast|meal|khana)\b/.test(lower)) return 'Food';
  if (/\b(paint|primer|thinner|brush|roller|enamel|epoxy|putty)\b/.test(lower)) return 'Painting';
  if (/\b(scaffold|pipe|clamp|coupler|plank|ledger|jack|jalli)\b/.test(lower)) return 'Scaffolding';
  if (/\b(cement|sand|steel|hardware|bolt|nut|wire|ppe|helmet|gloves|safety|material|store|tools)\b/.test(lower)) return 'Materials';
  if (/\b(wage|labour|labor|helper|fitter|muster|salary|advance\s*to\s*worker|staff|majdoori|kharchi)\b/.test(lower)) return 'Labour';
  if (/\b(site\s*exp|site\s*misc|petty\s*cash|site\s*office|site\s*maint)\b/.test(lower)) return 'Site Expenses';
  return cleaned ? cleaned.slice(0, 60) : 'Site Expenses';
}

function classifyCreditCategory(rawCategory: unknown, combinedText: string): string {
  const cleaned = String(rawCategory || '').trim();
  const exact = CREDIT_CATEGORIES.find((c) => c.toLowerCase() === cleaned.toLowerCase());
  if (exact) return exact;

  const lower = `${cleaned} ${combinedText}`.toLowerCase();
  if (/\b(ra\s*bill|running\s*bill|bill\s*payment|invoice)\b/.test(lower)) return 'RA Bill Payment';
  if (/\b(advance|adv\.?|imprest|site\s*cash|fund\s*received)\b/.test(lower)) return 'Advance Received';
  if (/\b(refund|return|reversal|cashback)\b/.test(lower)) return 'Refund';
  if (/\b(transfer|self|ho\s*transfer|head\s*office|bank\s*withdraw)\b/.test(lower)) return 'Transfer';
  if (/\b(client|party|iocl|payment\s*received|receipt)\b/.test(lower)) return 'Client Payment';
  return cleaned ? cleaned.slice(0, 60) : 'Client Payment';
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

function buildCashbookBatchKey(entry: {
  entry_type: 'Credit' | 'Debit';
  entry_date: string;
  amount: number;
  party_name: string;
  description: string;
  reference_number: string;
}): string {
  return [
    entry.entry_type,
    entry.entry_date,
    entry.amount.toFixed(2),
    entry.party_name.toLowerCase().replace(/\s+/g, ' ').trim(),
    entry.description.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80),
    entry.reference_number.toLowerCase().trim(),
  ].join('|');
}

function generateNextVoucherNumber(): string {
  const year = new Date().getFullYear();
  const prefix = `EXP-${year}-`;
  const row = db
    .prepare(`SELECT COUNT(*) as c FROM expenses WHERE voucher_number LIKE ?`)
    .get(`${prefix}%`) as { c: number };
  let seq = Number(row?.c || 0) + 1;
  while (true) {
    const candidate = `${prefix}${String(seq).padStart(4, '0')}`;
    const exists = db.prepare(`SELECT 1 FROM expenses WHERE voucher_number = ?`).get(candidate);
    if (!exists) return candidate;
    seq += 1;
  }
}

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

function checkExistingDuplicate(params: {
  entry_type: 'Credit' | 'Debit';
  entry_date: string;
  amount: number;
  location_id: number;
  contract_id: number;
  party_name: string;
  description: string;
  category: string;
  reference_number: string;
}): { isDuplicate: boolean; reason: string } {
  const normParty = params.party_name.toLowerCase().replace(/\s+/g, ' ').trim();
  const normDesc = params.description.toLowerCase().replace(/\s+/g, ' ').trim();
  const normRef = params.reference_number.toLowerCase().trim();

  if (params.entry_type === 'Debit') {
    const fp = buildExpenseFingerprint({
      locationId: params.location_id,
      expenseDate: params.entry_date,
      amount: params.amount,
      vendorName: params.party_name,
      description: params.description,
    });

    const exactFp = db
      .prepare(
        `SELECT voucher_number FROM expenses
         WHERE is_deleted = 0 AND status != 'Reversed' AND fingerprint = ? AND fingerprint != ''
         LIMIT 1`
      )
      .get(fp) as { voucher_number: string } | undefined;
    if (exactFp) {
      return {
        isDuplicate: true,
        reason: `Already saved in Daily Expenses (${exactFp.voucher_number})`,
      };
    }

    const candidates = db
      .prepare(
        `SELECT voucher_number, vendor_name, description, reference_number
         FROM expenses
         WHERE is_deleted = 0 AND status != 'Reversed'
           AND contract_id = ? AND expense_date = ? AND ABS(amount - ?) < 0.01`
      )
      .all(params.contract_id, params.entry_date, params.amount) as Array<{
      voucher_number: string;
      vendor_name: string;
      description: string;
      reference_number: string;
    }>;

    for (const c of candidates) {
      const cParty = String(c.vendor_name || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const cDesc = String(c.description || '').toLowerCase().replace(/\s+/g, ' ').trim();
      const cRef = String(c.reference_number || '').toLowerCase().trim();
      if (
        (normRef && cRef && normRef === cRef) ||
        (normDesc && cDesc && (normDesc === cDesc || normDesc.slice(0, 40) === cDesc.slice(0, 40))) ||
        (normParty && cParty && normParty === cParty && (!normDesc || !cDesc))
      ) {
        return {
          isDuplicate: true,
          reason: `Matches existing Expense ${c.voucher_number} on this Work Order`,
        };
      }
    }
    return { isDuplicate: false, reason: '' };
  }

  // Credit duplicate check
  const fp = buildCreditFingerprint(
    params.entry_date,
    params.amount,
    params.location_id,
    params.party_name || params.description,
    params.category,
    params.reference_number
  );

  const exactFp = db
    .prepare(
      `SELECT receipt_number FROM daily_credits
       WHERE is_deleted = 0 AND status != 'Reversed' AND fingerprint = ? AND fingerprint != ''
       LIMIT 1`
    )
    .get(fp) as { receipt_number: string } | undefined;
  if (exactFp) {
    return {
      isDuplicate: true,
      reason: `Already saved in Daily Credits (${exactFp.receipt_number})`,
    };
  }

  const candidates = db
    .prepare(
      `SELECT receipt_number, received_from, description, reference_number
       FROM daily_credits
       WHERE is_deleted = 0 AND status != 'Reversed'
         AND contract_id = ? AND credit_date = ? AND ABS(amount - ?) < 0.01`
    )
    .all(params.contract_id, params.entry_date, params.amount) as Array<{
    receipt_number: string;
    received_from: string;
    description: string;
    reference_number: string;
  }>;

  for (const c of candidates) {
    const cParty = String(c.received_from || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const cDesc = String(c.description || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const cRef = String(c.reference_number || '').toLowerCase().trim();
    if (
      (normRef && cRef && normRef === cRef) ||
      (normParty && cParty && normParty === cParty && (!normDesc || !cDesc || normDesc.slice(0, 35) === cDesc.slice(0, 35))) ||
      (normDesc && cDesc && normDesc.slice(0, 40) === cDesc.slice(0, 40))
    ) {
      return {
        isDuplicate: true,
        reason: `Matches existing Credit ${c.receipt_number} on this Work Order`,
      };
    }
  }

  return { isDuplicate: false, reason: '' };
}

interface RawExtractedEntry {
  page_number?: number;
  date?: string;
  entry_type?: string;
  amount?: number;
  party_name?: string;
  description?: string;
  category?: string;
  payment_mode?: string;
  reference_number?: string;
  confidence?: string;
}

async function extractChunkWithGemini(
  ai: GoogleGenAI,
  pdfBuffer: Buffer,
  pageStart: number,
  pageEnd: number,
  totalPages: number,
  originalName: string
): Promise<{ entries: RawExtractedEntry[]; warnings: string[] }> {
  const prompt = `You are an expert Indian contractor cashbook & accounting PDF extractor for M/s Gulshan Kumar.
Read ALL transaction rows across pages ${pageStart} to ${pageEnd} (out of ${totalPages} total pages) of "${originalName}".

Strict Extraction Rules:
1. Extract EVERY individual Cash In (Credit) and Cash Out (Debit) transaction entry on every page in this chunk. Do NOT skip rows or summarize multiple rows into one.
2. Separate Credit vs Debit accurately:
   - "Credit": Cash In / Money Received / Cr / Receipt / Deposit / Paise Aaye / "+" column.
   - "Debit": Cash Out / Money Spent / Dr / Expense / Payment / Paid / Kharch / "-" column.
3. SKIP summary/total/footer/header lines such as "Total Cash In", "Total Cash Out", "Net Balance", "Final Balance", "Closing Balance", "Page Total", or "Opening Balance" (unless it is clearly an actual received advance transaction).
4. Format date strictly as YYYY-MM-DD (e.g. 2026-03-14). If a date is printed once as a section header for several entries below it, carry that date forward to each entry under it.
5. Extract:
   - page_number: actual page number (${pageStart}..${pageEnd})
   - entry_type: strictly "Credit" or "Debit"
   - amount: positive number in INR (strip commas, Rs, INR, ₹, +, -)
   - party_name: party/vendor/person/client name (who money was paid to or received from; "" if not mentioned)
   - description: full remark / narration / purpose of the entry
   - category:
       - If Debit: one of Site Expenses, Fuel, Transport, Food, Ration, Room Rent, Materials, Labour, Scaffolding, Painting, Other
       - If Credit: one of Client Payment, RA Bill Payment, Advance Received, Refund, Transfer, Other
   - payment_mode: one of Cash, Bank Transfer, UPI, Cheque, Other (default Cash if cashbook says Cash or does not specify)
   - reference_number: voucher/bill/UTR/cheque/ref number if visible, else ""
   - confidence: "high", "medium", or "low".`;

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: [
      {
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType: 'application/pdf',
              data: pdfBuffer.toString('base64'),
            },
          },
          { text: prompt },
        ],
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          entries: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                page_number: { type: Type.INTEGER },
                date: { type: Type.STRING },
                entry_type: { type: Type.STRING },
                amount: { type: Type.NUMBER },
                party_name: { type: Type.STRING },
                description: { type: Type.STRING },
                category: { type: Type.STRING },
                payment_mode: { type: Type.STRING },
                reference_number: { type: Type.STRING },
                confidence: { type: Type.STRING },
              },
              required: ['date', 'entry_type', 'amount'],
            },
          },
          warnings: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
        required: ['entries'],
      },
    },
  });

  const rawText = response.text || '{}';
  const parsed = JSON.parse(rawText) as {
    entries?: RawExtractedEntry[];
    warnings?: string[];
  };
  return {
    entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String).filter(Boolean) : [],
  };
}

/**
 * Deterministic multi-page text-PDF parser used ONLY when GEMINI_API_KEY is not configured
 * and the uploaded PDF contains selectable embedded text. Never fabricates entries.
 */
async function extractTextPdfDeterministically(buffer: Buffer): Promise<{
  entries: RawExtractedEntry[];
  pageCount: number;
  warnings: string[];
}> {
  const result = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pages: string[] = Array.isArray(result.text) ? result.text.map(String) : [String(result.text || '')];
  const entries: RawExtractedEntry[] = [];
  const warnings: string[] = [];

  const dateRegex = /\b(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\s+\d{2,4})\b/i;

  for (let pIdx = 0; pIdx < pages.length; pIdx++) {
    const lines = pages[pIdx].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let currentDate = '';

    for (const line of lines) {
      if (/\b(total\s+cash\s+in|total\s+cash\s+out|final\s+balance|closing\s+balance|opening\s+balance|net\s+balance|grand\s+total|page\s+\d+)\b/i.test(line)) {
        continue;
      }
      const dMatch = line.match(dateRegex);
      if (dMatch) {
        const parsed = normalizeIsoDate(dMatch[1]);
        if (parsed) currentDate = parsed;
      }
      const amounts = Array.from(line.matchAll(/(?:₹|Rs\.?|INR)?\s*([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.\d{1,2})?|[0-9]+(?:\.\d{1,2})?)/gi))
        .map((m) => Number(String(m[1]).replace(/,/g, '')))
        .filter((n) => Number.isFinite(n) && n > 0 && n < 100000000);

      if (!dMatch || amounts.length === 0) continue;
      // Avoid picking date year/day numbers: take amount after date
      const afterDate = line.slice((dMatch.index || 0) + dMatch[0].length);
      const afterAmounts = Array.from(afterDate.matchAll(/([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.\d{1,2})?)/g))
        .map((m) => Number(m[1].replace(/,/g, '')))
        .filter((n) => Number.isFinite(n) && n > 0);
      if (afterAmounts.length === 0) continue;

      const amount = afterAmounts[0];
      const lower = line.toLowerCase();
      const isCredit = /\b(cash\s*in|credit|cr\b|received|receipt|deposit|inward|\+\s*₹?)\b/i.test(lower);
      const cleanDesc = afterDate
        .replace(/([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.\d{1,2})?)/g, ' ')
        .replace(/\b(cash\s*in|cash\s*out|credit|debit|cr|dr|upi|cash|bank\s*transfer|cheque|online)\b/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      entries.push({
        page_number: pIdx + 1,
        date: currentDate,
        entry_type: isCredit ? 'Credit' : 'Debit',
        amount,
        party_name: '',
        description: cleanDesc || (isCredit ? 'Cashbook Credit Entry' : 'Cashbook Expense Entry'),
        category: '',
        payment_mode: normalizePaymentMode(line),
        reference_number: '',
        confidence: 'medium',
      });
    }
  }

  return { entries, pageCount: pages.length, warnings };
}

// ================= 1. EXTRACT ALL PAGES OF CASHBOOK PDF =================

cashbookImportRouter.post(
  '/daily-finance/cashbook-extract',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_add', 'credits_add'),
  cashbookUpload.single('file'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (!req.file) {
      res.status(400).json({ error: 'Please upload a Cashbook PDF file.' });
      return;
    }

    const ext = path.extname(req.file.originalname || '').toLowerCase();
    if (ext !== '.pdf' || !isPdfMagicBytes(req.file.buffer)) {
      res.status(400).json({ error: 'Invalid file. Please upload a genuine Cashbook PDF document (.pdf).' });
      return;
    }

    const contractId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    if (!contractId || !Number.isInteger(contractId) || contractId <= 0) {
      res.status(400).json({ error: 'Please select a Work Order first. All imported entries will be added to the selected Work Order.' });
      return;
    }

    const contract = db
      .prepare(
        `SELECT c.id, c.work_order_number, c.client_name, c.location_id, l.name as location_name
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE c.id = ? AND c.is_deleted = 0`
      )
      .get(contractId) as
      | { id: number; work_order_number: string; client_name: string; location_id: number; location_name: string }
      | undefined;

    if (!contract) {
      res.status(404).json({ error: 'Selected Work Order not found.' });
      return;
    }
    if (user.role !== 'admin' && !canAccessContract(user, contract.id)) {
      res.status(403).json({ error: 'Access denied: you can only import cashbooks into your assigned Work Orders.' });
      return;
    }

    // Determine exact PDF page count
    let pdfDoc: PDFDocument;
    let totalPages = 1;
    try {
      pdfDoc = await PDFDocument.load(req.file.buffer, { ignoreEncryption: true });
      totalPages = Math.max(1, pdfDoc.getPageCount());
    } catch {
      res.status(400).json({ error: 'Could not open this PDF file. Please ensure it is not corrupted or password-locked.' });
      return;
    }

    // Save uploaded Cashbook PDF privately linked to the selected Work Order
    let savedFileId = '';
    try {
      const saved = savePrivateFile({
        file: req.file,
        module: 'expense_pdf',
        uploadedBy: user.id,
        locationId: contract.location_id,
        contractId: contract.id,
        workOrderNumber: contract.work_order_number,
        locationLabel: contract.location_name,
      });
      savedFileId = saved.id;
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to store uploaded Cashbook PDF.' });
      return;
    }

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    const rawEntries: RawExtractedEntry[] = [];
    const warnings: string[] = [];
    let engine: 'gemini-ai' | 'pdf-text-parser' = 'gemini-ai';

    try {
      if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });

        const PAGES_PER_CHUNK = 3;
        if (totalPages <= 4) {
          const chunkRes = await extractChunkWithGemini(
            ai,
            req.file.buffer,
            1,
            totalPages,
            totalPages,
            req.file.originalname
          );
          rawEntries.push(...chunkRes.entries);
          warnings.push(...chunkRes.warnings);
        } else {
          // Process EVERY page in clean 3-page chunks so long multi-page cashbooks never truncate
          for (let startIdx = 0; startIdx < totalPages; startIdx += PAGES_PER_CHUNK) {
            const endIdx = Math.min(totalPages, startIdx + PAGES_PER_CHUNK);
            const subPdf = await PDFDocument.create();
            const indices = Array.from({ length: endIdx - startIdx }, (_, k) => startIdx + k);
            const copied = await subPdf.copyPages(pdfDoc, indices);
            for (const p of copied) subPdf.addPage(p);
            const chunkBytes = Buffer.from(await subPdf.save());

            const chunkRes = await extractChunkWithGemini(
              ai,
              chunkBytes,
              startIdx + 1,
              endIdx,
              totalPages,
              req.file.originalname
            );
            for (const entry of chunkRes.entries) {
              const pNum = Number(entry.page_number);
              const normalizedPage =
                Number.isInteger(pNum) && pNum >= startIdx + 1 && pNum <= endIdx
                  ? pNum
                  : Number.isInteger(pNum) && pNum >= 1 && pNum <= indices.length
                  ? startIdx + pNum
                  : startIdx + 1;
              rawEntries.push({ ...entry, page_number: normalizedPage });
            }
            warnings.push(...chunkRes.warnings);
          }
        }
      } else {
        engine = 'pdf-text-parser';
        const fallback = await extractTextPdfDeterministically(req.file.buffer);
        rawEntries.push(...fallback.entries);
        warnings.push(...fallback.warnings);
        if (fallback.entries.length === 0) {
          res.status(503).json({
            error:
              'This Cashbook PDF appears scanned/image-based and requires server GEMINI_API_KEY configuration to read automatically.',
          });
          return;
        }
        warnings.push('Parsed using built-in text PDF reader. Please review every Credit/Debit entry carefully before importing.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Cashbook PDF extraction failed';
      const status = msg.includes('429') || msg.toLowerCase().includes('quota') ? 429 : 502;
      res.status(status).json({
        error: `Could not read Cashbook PDF automatically (${msg.slice(0, 180)}). Please retry.`,
      });
      return;
    }

    // Normalize every extracted row, separate Credit vs Debit, and detect duplicates & errors
    const seenBatchKeys = new Set<string>();
    const rows = rawEntries.map((r, idx) => {
      const entryDate = normalizeIsoDate(r.date);
      const rawType = String(r.entry_type || '').trim().toLowerCase();
      const entryType: 'Credit' | 'Debit' =
        rawType === 'credit' || rawType === 'cr' || rawType === 'in' || rawType === 'cash in'
          ? 'Credit'
          : 'Debit';
      const amount = Math.round((Number(r.amount) || 0) * 100) / 100;
      const partyName = String(r.party_name || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      const description = String(r.description || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      const referenceNumber = String(r.reference_number || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      const paymentMode = normalizePaymentMode(r.payment_mode);
      const category =
        entryType === 'Credit'
          ? classifyCreditCategory(r.category, `${partyName} ${description}`)
          : classifyDebitCategory(r.category, `${partyName} ${description}`);
      const pageNumber = Math.max(1, Math.min(totalPages, Number(r.page_number) || 1));
      const confidence: 'high' | 'medium' | 'low' =
        r.confidence === 'high' || r.confidence === 'medium' || r.confidence === 'low'
          ? r.confidence
          : 'medium';

      const errors: string[] = [];
      if (!entryDate) errors.push('Missing/invalid date');
      if (!Number.isFinite(amount) || amount <= 0) errors.push('Amount must be > 0');
      if (!description && !partyName) errors.push('Description or Party name required');

      let isDuplicate = false;
      let duplicateReason = '';

      if (errors.length === 0) {
        const dbDup = checkExistingDuplicate({
          entry_type: entryType,
          entry_date: entryDate,
          amount,
          location_id: contract.location_id,
          contract_id: contract.id,
          party_name: partyName,
          description: description || partyName,
          category,
          reference_number: referenceNumber,
        });
        if (dbDup.isDuplicate) {
          isDuplicate = true;
          duplicateReason = dbDup.reason;
        } else {
          const batchKey = buildCashbookBatchKey({
            entry_type: entryType,
            entry_date: entryDate,
            amount,
            party_name: partyName,
            description: description || partyName,
            reference_number: referenceNumber,
          });
          if (seenBatchKeys.has(batchKey)) {
            isDuplicate = true;
            duplicateReason = 'Duplicate entry inside the same PDF';
          } else {
            seenBatchKeys.add(batchKey);
          }
        }
      }

      return {
        temp_id: `cb-${idx + 1}-${crypto.randomBytes(3).toString('hex')}`,
        page_number: pageNumber,
        entry_date: entryDate,
        entry_type: entryType,
        amount,
        party_name: partyName,
        description: description || partyName,
        category,
        payment_mode: paymentMode,
        reference_number: referenceNumber,
        confidence,
        is_duplicate: isDuplicate,
        duplicate_reason: duplicateReason,
        has_error: errors.length > 0,
        error_reason: errors.join('; '),
        selected: !isDuplicate && errors.length === 0,
      };
    });

    if (rows.length === 0) {
      warnings.push('No Cash In or Cash Out entries were detected in this PDF. You can add rows manually in the preview table or upload a clearer Cashbook PDF.');
    }

    const creditRows = rows.filter((r) => r.entry_type === 'Credit' && !r.has_error);
    const debitRows = rows.filter((r) => r.entry_type === 'Debit' && !r.has_error);
    const totalCredit = Math.round(creditRows.reduce((s, r) => s + r.amount, 0) * 100) / 100;
    const totalDebit = Math.round(debitRows.reduce((s, r) => s + r.amount, 0) * 100) / 100;

    logActivity(
      user,
      'CASHBOOK_PDF_EXTRACTED',
      'Daily Finance',
      contract.id,
      `Extracted ${rows.length} entry(s) (${creditRows.length} Credit, ${debitRows.length} Debit) from ${totalPages}-page Cashbook PDF for WO ${contract.work_order_number}`
    );

    res.json({
      ok: true,
      engine,
      file_id: savedFileId,
      original_filename: req.file.originalname,
      page_count: totalPages,
      contract_id: contract.id,
      work_order_number: contract.work_order_number,
      client_name: contract.client_name,
      location_id: contract.location_id,
      location_name: contract.location_name,
      rows,
      warnings: Array.from(new Set(warnings)),
      summary: {
        total_rows: rows.length,
        credit_count: creditRows.length,
        debit_count: debitRows.length,
        total_credit: totalCredit,
        total_debit: totalDebit,
        net_balance: Math.round((totalCredit - totalDebit) * 100) / 100,
        duplicate_count: rows.filter((r) => r.is_duplicate).length,
        error_count: rows.filter((r) => r.has_error).length,
      },
    });
  }
);

// ================= 2. COMMIT VERIFIED CASHBOOK ENTRIES TO SELECTED WORK ORDER =================

cashbookImportRouter.post(
  '/daily-finance/cashbook-commit',
  requireAuth,
  requireRole('admin', 'manager'),
  requirePermission('expenses_add', 'credits_add'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const contractId = body.contract_id ? Number(body.contract_id) : null;
    const fileId = body.file_id ? String(body.file_id).trim() : null;
    const incomingRows = Array.isArray(body.rows) ? (body.rows as Array<Record<string, unknown>>) : [];

    if (!contractId || !Number.isInteger(contractId) || contractId <= 0) {
      res.status(400).json({ error: 'Work Order selection is required for importing cashbook entries.' });
      return;
    }
    if (incomingRows.length === 0) {
      res.status(400).json({ error: 'Please select at least one entry to import.' });
      return;
    }

    const contract = db
      .prepare(
        `SELECT c.id, c.work_order_number, c.client_name, c.location_id, l.name as location_name
         FROM contracts c
         JOIN locations l ON l.id = c.location_id
         WHERE c.id = ? AND c.is_deleted = 0`
      )
      .get(contractId) as
      | { id: number; work_order_number: string; client_name: string; location_id: number; location_name: string }
      | undefined;

    if (!contract) {
      res.status(404).json({ error: 'Selected Work Order not found.' });
      return;
    }
    if (user.role !== 'admin' && !canAccessContract(user, contract.id)) {
      res.status(403).json({ error: 'Access denied: you are not assigned to this Work Order.' });
      return;
    }

    // Verify optional attached PDF file belongs to this user or Admin (IDOR protection)
    let verifiedFileId: string | null = null;
    if (fileId) {
      const fRow = db
        .prepare(`SELECT id, uploaded_by, is_deleted FROM files WHERE id = ?`)
        .get(fileId) as { id: string; uploaded_by: number; is_deleted: number } | undefined;
      if (!fRow || fRow.is_deleted !== 0) {
        res.status(400).json({ error: 'Uploaded Cashbook PDF reference is invalid.' });
        return;
      }
      if (user.role !== 'admin' && fRow.uploaded_by !== user.id) {
        res.status(403).json({ error: 'Access denied: cannot attach another user’s uploaded file.' });
        return;
      }
      verifiedFileId = fRow.id;
    }

    const canAddExpenses = user.role === 'admin' || hasGranularPermission(user, 'expenses_add');
    const canAddCredits = user.role === 'admin' || hasGranularPermission(user, 'credits_add');
    const canApproveExpenses =
      user.role === 'admin' ||
      (hasGranularPermission(user, 'expenses_approve') && hasGranularPermission(user, 'can_self_approve'));
    const canApproveCredits =
      user.role === 'admin' ||
      (hasGranularPermission(user, 'credits_approve') && hasGranularPermission(user, 'can_self_approve'));

    const expenseStatus = canApproveExpenses ? 'Approved' : 'Pending';
    const creditStatus = canApproveCredits ? 'Approved' : 'Pending';
    const nowIso = new Date().toISOString();

    let importedCredits = 0;
    let importedDebits = 0;
    let importedCreditAmount = 0;
    let importedDebitAmount = 0;
    let duplicateSkipped = 0;
    const errors: Array<{ row_index: number; date: string; description: string; reason: string }> = [];
    const duplicates: Array<{
      row_index: number;
      date: string;
      entry_type: 'Credit' | 'Debit';
      amount: number;
      description: string;
      reason: string;
    }> = [];

    const seenInCommit = new Set<string>();

    db.transaction(() => {
      for (let i = 0; i < incomingRows.length; i++) {
        const r = incomingRows[i] || {};
        const entryType: 'Credit' | 'Debit' =
          String(r.entry_type || '').trim().toLowerCase() === 'credit' ? 'Credit' : 'Debit';
        const entryDate = normalizeIsoDate(r.entry_date || r.date);
        const amount = Math.round((Number(r.amount) || 0) * 100) / 100;
        const partyName = String(r.party_name || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const description = String(r.description || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        const referenceNumber = String(r.reference_number || '').replace(/\s+/g, ' ').trim().slice(0, 100);
        const paymentMode = normalizePaymentMode(r.payment_mode);
        const allowDupOverride = user.role === 'admin' && Boolean(r.allow_duplicate);

        if (!entryDate) {
          errors.push({ row_index: i + 1, date: '', description: description || partyName, reason: 'Invalid or missing date (YYYY-MM-DD required)' });
          continue;
        }
        if (!Number.isFinite(amount) || amount <= 0) {
          errors.push({ row_index: i + 1, date: entryDate, description: description || partyName, reason: 'Amount must be greater than 0' });
          continue;
        }
        if (!description && !partyName) {
          errors.push({ row_index: i + 1, date: entryDate, description: '', reason: 'Party Name or Description is required' });
          continue;
        }

        if (entryType === 'Debit' && !canAddExpenses) {
          errors.push({ row_index: i + 1, date: entryDate, description: description || partyName, reason: 'No permission to add Daily Expenses (Debit)' });
          continue;
        }
        if (entryType === 'Credit' && !canAddCredits) {
          errors.push({ row_index: i + 1, date: entryDate, description: description || partyName, reason: 'No permission to add Daily Credits (Cash In)' });
          continue;
        }

        const category =
          entryType === 'Credit'
            ? classifyCreditCategory(r.category, `${partyName} ${description}`)
            : classifyDebitCategory(r.category, `${partyName} ${description}`);

        const finalDesc = description || partyName;
        const batchKey = buildCashbookBatchKey({
          entry_type: entryType,
          entry_date: entryDate,
          amount,
          party_name: partyName,
          description: finalDesc,
          reference_number: referenceNumber,
        });

        if (!allowDupOverride) {
          if (seenInCommit.has(batchKey)) {
            duplicateSkipped++;
            duplicates.push({
              row_index: i + 1,
              date: entryDate,
              entry_type: entryType,
              amount,
              description: finalDesc,
              reason: 'Duplicate entry in this import batch',
            });
            continue;
          }
          const dbDup = checkExistingDuplicate({
            entry_type: entryType,
            entry_date: entryDate,
            amount,
            location_id: contract.location_id,
            contract_id: contract.id,
            party_name: partyName,
            description: finalDesc,
            category,
            reference_number: referenceNumber,
          });
          if (dbDup.isDuplicate) {
            duplicateSkipped++;
            duplicates.push({
              row_index: i + 1,
              date: entryDate,
              entry_type: entryType,
              amount,
              description: finalDesc,
              reason: dbDup.reason,
            });
            continue;
          }
        }
        seenInCommit.add(batchKey);

        if (entryType === 'Credit') {
          const receivedFrom = partyName || finalDesc.slice(0, 120);
          const accountName = paymentMode === 'Cash' ? 'Cash in Hand' : 'Main Bank Account';
          const receiptNumber = generateNextCreditReceiptNumber();
          const fp = buildCreditFingerprint(
            entryDate,
            amount,
            contract.location_id,
            receivedFrom,
            category,
            referenceNumber
          );

          db.prepare(
            `INSERT INTO daily_credits (
              receipt_number, credit_date, location_id, contract_id, received_from, category, description,
              amount, payment_mode, account_name, reference_number, receipt_file_id, status, fingerprint,
              entered_by, verified_by, verified_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            receiptNumber,
            entryDate,
            contract.location_id,
            contract.id,
            receivedFrom,
            category,
            finalDesc,
            amount,
            paymentMode,
            accountName,
            referenceNumber,
            verifiedFileId,
            creditStatus,
            fp,
            user.id,
            creditStatus === 'Approved' ? user.id : null,
            creditStatus === 'Approved' ? nowIso : null
          );

          rememberExpenseOption('received_from', receivedFrom, user.id);
          rememberExpenseOption('credit_category', category, user.id);
          rememberExpenseOption('account_name', accountName, user.id);

          importedCredits++;
          importedCreditAmount = Math.round((importedCreditAmount + amount) * 100) / 100;
        } else {
          const voucherNumber = generateNextVoucherNumber();
          const fp = buildExpenseFingerprint({
            locationId: contract.location_id,
            expenseDate: entryDate,
            amount,
            vendorName: partyName,
            description: finalDesc,
          });

          db.prepare(
            `INSERT INTO expenses (
              voucher_number, location_id, contract_id, expense_date, category, vendor_name, spent_by, description,
              amount, payment_mode, reference_number, deduct_from_salary, receipt_file_id, status, source,
              fingerprint, approved_by, approved_at, created_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'PdfOcr', ?, ?, ?, ?)`
          ).run(
            voucherNumber,
            contract.location_id,
            contract.id,
            entryDate,
            category,
            partyName,
            user.full_name || '',
            finalDesc,
            amount,
            paymentMode,
            referenceNumber,
            verifiedFileId,
            expenseStatus,
            fp,
            expenseStatus === 'Approved' ? user.id : null,
            expenseStatus === 'Approved' ? nowIso : null,
            user.id
          );

          if (partyName) rememberExpenseOption('vendor_name', partyName, user.id);
          rememberExpenseOption('category', category, user.id);

          importedDebits++;
          importedDebitAmount = Math.round((importedDebitAmount + amount) * 100) / 100;
        }
      }
    })();

    checkpointDatabase();

    // Compute updated live Work Order totals directly from database
    const woCreditRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total
         FROM daily_credits
         WHERE is_deleted = 0 AND status != 'Reversed' AND status != 'Rejected' AND contract_id = ?`
      )
      .get(contract.id) as { total: number };
    const woDebitRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) as total
         FROM expenses
         WHERE is_deleted = 0 AND status != 'Reversed' AND status != 'Rejected' AND contract_id = ?`
      )
      .get(contract.id) as { total: number };

    const woTotalCredit = Math.round(Number(woCreditRow?.total || 0) * 100) / 100;
    const woTotalDebit = Math.round(Number(woDebitRow?.total || 0) * 100) / 100;
    const importedTotal = importedCredits + importedDebits;

    logActivity(
      user,
      'CASHBOOK_PDF_IMPORTED',
      'Daily Finance',
      contract.id,
      `Imported Cashbook PDF to WO ${contract.work_order_number}: ${importedCredits} Credit (INR ${importedCreditAmount}), ${importedDebits} Debit (INR ${importedDebitAmount}), ${duplicateSkipped} duplicate(s) skipped, ${errors.length} error(s)`
    );

    res.status(201).json({
      ok: true,
      contract_id: contract.id,
      work_order_number: contract.work_order_number,
      location_name: contract.location_name,
      expense_status: expenseStatus,
      credit_status: creditStatus,
      report: {
        total_submitted: incomingRows.length,
        imported_total: importedTotal,
        imported_credits: importedCredits,
        imported_debits: importedDebits,
        imported_credit_amount: importedCreditAmount,
        imported_debit_amount: importedDebitAmount,
        imported_net_balance: Math.round((importedCreditAmount - importedDebitAmount) * 100) / 100,
        duplicate_skipped: duplicateSkipped,
        error_count: errors.length,
        errors,
        duplicates,
      },
      work_order_totals: {
        total_credit: woTotalCredit,
        total_debit: woTotalDebit,
        net_balance: Math.round((woTotalCredit - woTotalDebit) * 100) / 100,
      },
    });
  }
);
