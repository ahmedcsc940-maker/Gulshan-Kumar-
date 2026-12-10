import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { GoogleGenAI, Type } from '@google/genai';
import { extractText } from 'unpdf';
import { db } from './db.ts';

export const EXPENSE_CATEGORIES = [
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
] as const;

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface ExtractedExpenseRow {
  temp_id: string;
  expense_date: string;
  expense_month: string;
  category: ExpenseCategory;
  vendor_name: string;
  description: string;
  amount: number;
  tx_type: 'Debit' | 'Credit';
  payment_mode: string;
  voucher_number: string;
  reference_number: string;
  confidence: 'high' | 'medium' | 'low';
  fingerprint: string;
  is_duplicate: boolean;
  duplicate_reason: string;
}

export interface ExpenseExtractionResult {
  engine: 'gemini-ocr' | 'pdf-text-parser' | 'spreadsheet-parser';
  rows: ExtractedExpenseRow[];
  warnings: string[];
  month_summary: Array<{ month: string; count: number; total_amount: number }>;
}

function normalizeDate(raw: string): string {
  const s = String(raw || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const day = dmy[1].padStart(2, '0');
    const month = dmy[2].padStart(2, '0');
    let year = dmy[3];
    if (year.length === 2) year = Number(year) >= 70 ? `19${year}` : `20${year}`;
    return `${year}-${month}-${day}`;
  }
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }
  return new Date().toISOString().slice(0, 10);
}

function classifyCategory(text: string): ExpenseCategory {
  const lower = text.toLowerCase();
  if (/\b(diesel|petrol|fuel|hpcl|bpcl|iocl\s*pump|cng)\b/.test(lower)) return 'Fuel';
  if (/\b(transport|freight|tempo|truck|auto|cab|toll|travel|bus|train|logistics)\b/.test(lower)) return 'Transport';
  if (/\b(ration|kirana|grocery|rice|atta|dal|oil|provisions|vegetables|milk)\b/.test(lower)) return 'Ration';
  if (/\b(room\s*rent|quarters|accommodation|lodging|hostel|rent|electricity\s*bill)\b/.test(lower)) return 'Room Rent';
  if (/\b(food|tea|snacks|canteen|lunch|dinner|breakfast|meal)\b/.test(lower)) return 'Food';
  if (/\b(paint|primer|thinner|brush|roller|enamel|epoxy|putty)\b/.test(lower)) return 'Painting';
  if (/\b(scaffold|pipe|clamp|coupler|plank|ledger|jack|jalli)\b/.test(lower)) return 'Scaffolding';
  if (/\b(cement|sand|steel|hardware|bolt|nut|wire|ppe|helmet|gloves|safety|material|store)\b/.test(lower)) return 'Materials';
  if (/\b(wage|labour|labor|helper|fitter|muster|salary|contractor)\b/.test(lower)) return 'Labour';
  if (/\b(site\s*exp|site\s*misc|petty\s*cash|site\s*office|site\s*maintenance)\b/.test(lower)) return 'Site Expenses';
  return 'Other';
}

export function buildExpenseFingerprint(params: {
  locationId: number | null;
  expenseDate: string;
  amount: number;
  vendorName: string;
  description: string;
}): string {
  const normVendor = params.vendorName.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 60);
  const normDesc = params.description.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80);
  const key = `${params.locationId || 0}|${params.expenseDate}|${Number(params.amount).toFixed(2)}|${normVendor}|${normDesc}`;
  return crypto.createHash('sha256').update(key).digest('hex');
}

function enrichAndFlagDuplicates(
  rawRows: Array<{
    expense_date: string;
    category?: string;
    vendor_name?: string;
    description: string;
    amount: number;
    tx_type?: 'Debit' | 'Credit';
    payment_mode?: string;
    voucher_number?: string;
    reference_number?: string;
    confidence?: 'high' | 'medium' | 'low';
  }>,
  locationId: number | null
): ExtractedExpenseRow[] {
  const seenBatch = new Set<string>();

  return rawRows
    .filter((r) => Number(r.amount) > 0 && String(r.description || '').trim().length > 0)
    .map((r, idx) => {
      const expenseDate = normalizeDate(r.expense_date);
      const expenseMonth = expenseDate.slice(0, 7);
      const vendorName = String(r.vendor_name || '').trim().slice(0, 120);
      const description = String(r.description || '').trim().slice(0, 240);
      const amount = Math.round(Number(r.amount) * 100) / 100;
      const txType: 'Debit' | 'Credit' = r.tx_type === 'Credit' ? 'Credit' : 'Debit';
      const validCat = EXPENSE_CATEGORIES.includes(r.category as ExpenseCategory)
        ? (r.category as ExpenseCategory)
        : classifyCategory(`${vendorName} ${description}`);
      const paymentMode = String(r.payment_mode || 'Bank Transfer').trim() || 'Bank Transfer';
      const voucherNumber = String(r.voucher_number || '').trim().slice(0, 60);
      const referenceNumber = String(r.reference_number || voucherNumber).trim().slice(0, 60);

      const fingerprint = buildExpenseFingerprint({
        locationId,
        expenseDate,
        amount,
        vendorName,
        description,
      });

      let isDuplicate = false;
      let duplicateReason = '';

      if (seenBatch.has(fingerprint)) {
        isDuplicate = true;
        duplicateReason = 'Duplicate row inside uploaded document';
      } else {
        const existing = db
          .prepare(
            `SELECT id, expense_date, voucher_number FROM expenses
             WHERE status != 'Reversed'
               AND (
                 fingerprint = ?
                 OR (
                   COALESCE(location_id, 0) = COALESCE(?, 0)
                   AND expense_date = ?
                   AND ABS(amount - ?) < 0.01
                   AND LOWER(TRIM(description)) = LOWER(TRIM(?))
                 )
               )
             LIMIT 1`
          )
          .get(fingerprint, locationId, expenseDate, amount, description) as
          | { id: number; expense_date: string; voucher_number: string }
          | undefined;

        if (existing) {
          isDuplicate = true;
          duplicateReason = `Matches existing expense #${existing.id} (${existing.expense_date})`;
        }
      }

      seenBatch.add(fingerprint);

      return {
        temp_id: `exp-ocr-${idx + 1}-${fingerprint.slice(0, 6)}`,
        expense_date: expenseDate,
        expense_month: expenseMonth,
        category: validCat,
        vendor_name: vendorName,
        description,
        amount,
        tx_type: txType,
        payment_mode: paymentMode,
        voucher_number: voucherNumber,
        reference_number: referenceNumber,
        confidence: r.confidence || 'medium',
        fingerprint,
        is_duplicate: isDuplicate,
        duplicate_reason: duplicateReason,
      };
    });
}

function summarizeByMonth(rows: ExtractedExpenseRow[]) {
  const map = new Map<string, { month: string; count: number; total_amount: number }>();
  for (const row of rows) {
    const entry = map.get(row.expense_month) || { month: row.expense_month, count: 0, total_amount: 0 };
    entry.count += 1;
    entry.total_amount = Math.round((entry.total_amount + row.amount) * 100) / 100;
    map.set(row.expense_month, entry);
  }
  return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
}

function parsePdfTextDeterministically(text: string, fallbackName: string) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 3);

  const extracted: Array<{
    expense_date: string;
    vendor_name: string;
    description: string;
    amount: number;
    voucher_number: string;
    confidence: 'high' | 'medium' | 'low';
  }> = [];

  const dateRegex = /(\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4})/;
  const amountRegex = /(?:Rs\.?|INR|₹)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/g;

  for (const line of lines) {
    const dateMatch = line.match(dateRegex);
    if (!dateMatch) continue;
    const amounts: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = amountRegex.exec(line)) !== null) {
      const val = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(val) && val > 0 && val < 100_000_000) {
        // Avoid treating the date year (e.g. 2025) as the only amount if better numbers exist
        if (match[1] !== dateMatch[1]) amounts.push(val);
      }
    }
    if (amounts.length === 0) continue;
    const amount = amounts[amounts.length - 1];
    const desc = line
      .replace(dateMatch[0], '')
      .replace(/(?:Rs\.?|INR|₹)\s*[0-9,.]+/gi, '')
      .trim()
      .slice(0, 180);
    if (desc.length < 3) continue;
    extracted.push({
      expense_date: normalizeDate(dateMatch[1]),
      vendor_name: '',
      description: desc,
      amount,
      voucher_number: '',
      confidence: 'medium',
    });
  }

  // Fallback for single-invoice PDF where date & Grand Total are on separate lines
  if (extracted.length === 0 && lines.length > 0) {
    const fullText = lines.join(' ');
    const anyDate = fullText.match(dateRegex);
    const totalMatch = fullText.match(
      /(?:grand\s*total|net\s*amount|total\s*payable|invoice\s*total|total\s*amount|amount\s*paid)[^0-9]{0,20}(?:Rs\.?|INR|₹)?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
    );
    const invMatch = fullText.match(/(?:invoice|bill|voucher)\s*(?:no\.?|number|#)?[:\s-]*([A-Z0-9/-]{3,30})/i);
    if (totalMatch) {
      const amt = Number(totalMatch[1].replace(/,/g, ''));
      if (Number.isFinite(amt) && amt > 0) {
        extracted.push({
          expense_date: anyDate ? normalizeDate(anyDate[1]) : new Date().toISOString().slice(0, 10),
          vendor_name: lines[0].slice(0, 80),
          description: `Bill / Invoice (${fallbackName})`,
          amount: amt,
          voucher_number: invMatch ? invMatch[1] : '',
          confidence: 'low',
        });
      }
    }
  }

  return extracted;
}

function parseSimpleCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n' && !inQuotes) {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell.trim());
    if (row.some((c) => c.length > 0)) rows.push(row);
  }
  return rows;
}

function parseExpenseMatrix(matrix: unknown[][]) {
  if (matrix.length < 2) return [];
  let headerIdx = 0;
  for (let i = 0; i < Math.min(matrix.length, 6); i++) {
    const cells = (matrix[i] || []).map((c) => String(c ?? '').trim().toLowerCase());
    let score = 0;
    if (cells.some((h) => /\b(date|expense\s*date|bill\s*date|txn\s*date)\b/.test(h))) score++;
    if (cells.some((h) => /\b(desc|description|particulars?|narration|items?|details?)\b/.test(h))) score++;
    if (cells.some((h) => /\b(amounts?|total|debits?|expenses?|cost|rs|inr)\b/.test(h))) score++;
    if (score >= 2) {
      headerIdx = i;
      break;
    }
  }
  const header = (matrix[headerIdx] || []).map((c) => String(c ?? '').trim().toLowerCase());
  const findCol = (re: RegExp, fallback = -1) => {
    const i = header.findIndex((h) => re.test(h));
    return i !== -1 ? i : fallback;
  };
  const dateCol = findCol(/\b(date|expense\s*date|bill\s*date|txn\s*date)\b/, 0);
  const descCol = findCol(/\b(desc|description|particulars?|narration|items?|details?)\b/, 1);
  const amtCol = findCol(/\b(debits?|dr|expense\s*amt|expenses?|amounts?|cost|rs|inr|total)\b/, 2);
  const crCol = findCol(/\b(credits?|cr|received|receipts?|deposits?)\b/, -1);
  const catCol = findCol(/\b(cat|category|head|type)\b/, -1);
  const vendorCol = findCol(/\b(vendors?|party|parties|suppliers?|merchant|shop)\b/, -1);
  const modeCol = findCol(/\b(mode|payment\s*mode|method)\b/, -1);
  const refCol = findCol(/\b(vouchers?|bill\s*no|invoices?|ref|reference|utr)\b/, -1);

  const out: Array<{
    expense_date: string;
    category?: string;
    vendor_name?: string;
    description: string;
    amount: number;
    tx_type: 'Debit' | 'Credit';
    payment_mode?: string;
    voucher_number?: string;
    reference_number?: string;
    confidence: 'high' | 'medium' | 'low';
  }> = [];

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const r = matrix[i];
    if (!Array.isArray(r) || r.length === 0) continue;
    const rawDate = r[dateCol];
    let dateStr = '';
    if (rawDate instanceof Date) {
      dateStr = rawDate.toISOString().slice(0, 10);
    } else if (typeof rawDate === 'number' && rawDate > 25000 && rawDate < 70000) {
      dateStr = new Date(Date.UTC(1899, 11, 30) + rawDate * 86400 * 1000).toISOString().slice(0, 10);
    } else {
      dateStr = String(rawDate ?? '').trim();
    }
    const desc = String(r[descCol] ?? '').trim();
    if (
      /^(grand\s*total|sub\s*total|total|opening\s*balance|closing\s*balance|balance\s*b\/f|balance\s*c\/f|brought\s*forward|carried\s*forward|net\s*balance)$/i.test(desc) ||
      /^(grand\s*total|sub\s*total|total|opening\s*balance|closing\s*balance)$/i.test(dateStr)
    ) {
      continue;
    }
    const rawAmt = Number(String(r[amtCol] ?? '0').replace(/[^0-9.-]/g, ''));
    const rawCr = crCol !== -1 && crCol !== amtCol ? Number(String(r[crCol] ?? '0').replace(/[^0-9.-]/g, '')) : 0;
    const tx_type: 'Debit' | 'Credit' = rawCr > 0 && (!rawAmt || rawAmt <= 0) ? 'Credit' : 'Debit';
    const amount = tx_type === 'Credit' ? Math.abs(rawCr) : Math.abs(rawAmt);
    if (!desc || !Number.isFinite(amount) || amount <= 0) continue;

    out.push({
      expense_date: dateStr || new Date().toISOString().slice(0, 10),
      category: catCol !== -1 ? String(r[catCol] ?? '').trim() : undefined,
      vendor_name: vendorCol !== -1 ? String(r[vendorCol] ?? '').trim() : '',
      description: desc,
      amount,
      tx_type,
      payment_mode: modeCol !== -1 ? String(r[modeCol] ?? '').trim() || 'Bank Transfer' : 'Bank Transfer',
      voucher_number: refCol !== -1 ? String(r[refCol] ?? '').trim() : '',
      reference_number: refCol !== -1 ? String(r[refCol] ?? '').trim() : '',
      confidence: 'high',
    });
  }
  return out;
}

export async function extractExpensesFromFile(params: {
  buffer: Buffer;
  mimeType: string;
  originalName: string;
  locationId: number | null;
}): Promise<ExpenseExtractionResult> {
  const { buffer, mimeType, originalName, locationId } = params;
  const warnings: string[] = [];
  const lowerName = originalName.toLowerCase();

  // Direct CSV / Excel expense sheet parsing (deterministic, zero hallucinations)
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.xlsx')) {
    let matrix: unknown[][] = [];
    if (lowerName.endsWith('.csv')) {
      matrix = parseSimpleCsv(buffer.toString('utf8'));
    } else {
      const wb = new ExcelJS.Workbook();
      const ab = new ArrayBuffer(buffer.byteLength);
      new Uint8Array(ab).set(buffer);
      await wb.xlsx.load(ab);
      const sheet = wb.worksheets[0];
      if (sheet) {
        sheet.eachRow({ includeEmpty: false }, (row) => {
          const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
          matrix.push(
            vals.map((v) => {
              if (v instanceof Date) return v;
              if (v && typeof v === 'object' && 'result' in v) return (v as { result: unknown }).result;
              if (v && typeof v === 'object' && 'text' in v) return (v as { text: unknown }).text;
              return v;
            })
          );
        });
      }
    }
    const parsedRows = parseExpenseMatrix(matrix);
    const rows = enrichAndFlagDuplicates(parsedRows, locationId);
    if (rows.length === 0) {
      warnings.push('No valid expense rows detected in spreadsheet. Ensure columns include Date, Description, and Amount.');
    }
    return {
      engine: 'spreadsheet-parser',
      rows,
      warnings,
      month_summary: summarizeByMonth(rows),
    };
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();

  if (apiKey && apiKey !== 'MY_GEMINI_API_KEY') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: mimeType || 'application/pdf',
                data: buffer.toString('base64'),
              },
            },
            {
              text: `Extract all site expense line items or invoice totals from this contractor expense document (${originalName}).
Return strict JSON matching the schema.
Rules:
- Use YYYY-MM-DD for expense_date.
- Classify category into one of: Site Expenses, Fuel, Transport, Food, Ration, Room Rent, Materials, Labour, Scaffolding, Painting, Other.
- If the document is a single bill/invoice with subtotal + GST + grand total, return one row for the final payable invoice amount rather than duplicating sub-lines, unless it is clearly a multi-bill expense register or voucher sheet.
- Set confidence to 'high' only when date, description, and INR amount are completely legible; otherwise 'medium' or 'low'.`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  expense_date: { type: Type.STRING },
                  category: { type: Type.STRING },
                  vendor_name: { type: Type.STRING },
                  description: { type: Type.STRING },
                  amount: { type: Type.NUMBER },
                  payment_mode: { type: Type.STRING },
                  voucher_number: { type: Type.STRING },
                  confidence: { type: Type.STRING },
                },
                required: ['expense_date', 'description', 'amount'],
              },
            },
            warnings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: ['items'],
        },
      },
    });

    const rawText = response.text || '{}';
    const parsed = JSON.parse(rawText) as {
      items?: Array<{
        expense_date: string;
        category?: string;
        vendor_name?: string;
        description: string;
        amount: number;
        payment_mode?: string;
        voucher_number?: string;
        confidence?: 'high' | 'medium' | 'low';
      }>;
      warnings?: string[];
    };

    const rows = enrichAndFlagDuplicates(parsed.items || [], locationId);
    if (Array.isArray(parsed.warnings)) {
      warnings.push(...parsed.warnings.map(String));
    }
    if (rows.length === 0) {
      warnings.push('No expense line items could be extracted automatically. Please review the document or enter manually.');
    }

    return {
      engine: 'gemini-ocr',
      rows,
      warnings,
      month_summary: summarizeByMonth(rows),
    };
  }

  // Fallback deterministic text-PDF extraction when GEMINI_API_KEY is not configured
  if (mimeType === 'application/pdf' || originalName.toLowerCase().endsWith('.pdf')) {
    const result = await extractText(new Uint8Array(buffer), { mergePages: true });
    const text = Array.isArray(result.text) ? result.text.join('\n') : String(result.text || '');
    const parsedRows = parsePdfTextDeterministically(text, originalName);
    const rows = enrichAndFlagDuplicates(parsedRows, locationId);
    if (rows.length === 0) {
      warnings.push(
        'PDF appears scanned or unstructured without embedded text. Please review and add line items manually in the preview table before posting.'
      );
    } else {
      warnings.push('Extracted using built-in PDF text parser. Please verify dates, categories, and amounts before posting.');
    }
    return {
      engine: 'pdf-text-parser',
      rows,
      warnings,
      month_summary: summarizeByMonth(rows),
    };
  }

  warnings.push('Image OCR requires server GEMINI_API_KEY configuration. You can still enter verified expense rows in the preview table below.');
  return {
    engine: 'pdf-text-parser',
    rows: [],
    warnings,
    month_summary: [],
  };
}
