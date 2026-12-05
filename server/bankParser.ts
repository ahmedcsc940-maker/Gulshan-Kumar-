import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { extractText } from 'unpdf';
import { db } from './db.ts';

export interface ParsedBankRow {
  tx_date: string;
  description: string;
  tx_reference: string;
  debit: number;
  credit: number;
  balance: number | null;
  amount: number;
  tx_type: 'Debit' | 'Credit';
  suggested_category: string;
  classification_tag: string;
  confidence: 'high' | 'medium' | 'low';
  is_duplicate: boolean;
  duplicate_reason: string;
  status: 'Pending Approval' | 'Review Required' | 'Excluded Credit';
  fingerprint: string;
}

export interface BalanceValidationSummary {
  has_balances: boolean;
  opening_balance: number | null;
  closing_balance: number | null;
  calculated_closing: number | null;
  difference: number | null;
  balanced: boolean | null;
}

const CATEGORY_RULES: Array<{ category: string; keywords: RegExp; confidence: 'high' | 'medium' }> = [
  {
    category: 'Fuel',
    keywords: /\b(petrol|diesel|fuel|hpcl|bpcl|iocl|indian\s*oil|bharat\s*petro|shell|nayara|pump|cng)\b/i,
    confidence: 'high',
  },
  {
    category: 'Transport',
    keywords: /\b(transport|freight|tempo|truck|logistics|toll|fastag|uber|ola|rapido|auto|courier|porter|travel|rail|irctc|flight|bus)\b/i,
    confidence: 'high',
  },
  {
    category: 'Ration',
    keywords: /\b(ration|kirana|grocery|rice|atta|dal|oil|dmart|supermarket|provision|vegetable|sabzi|milk|dairy|bazar|mart)\b/i,
    confidence: 'high',
  },
  {
    category: 'Room Rent',
    keywords: /\b(rent|room|quarter|accommodation|hostel|pg|lodge|house\s*rent|lease|flat\s*rent|stay)\b/i,
    confidence: 'high',
  },
  {
    category: 'Materials',
    keywords: /\b(paint|asian\s*paint|berger|nerolac|dulux|putty|primer|thinner|brush|roller|hardware|steel|cement|scaffold|pipe|clamp|plywood|timber|traders|enterprises|electrical|plumbing)\b/i,
    confidence: 'high',
  },
  {
    category: 'Labour',
    keywords: /\b(labour|labor|wage|salary|wages|mistri|painter|helper|scaffolder|worker|advance|staff|payroll|majdoor)\b/i,
    confidence: 'high',
  },
  {
    category: 'Food',
    keywords: /\b(food|hotel|restaurant|tea|chai|tiffin|canteen|mess|snacks|zomato|swiggy|bakery|lunch|dinner|breakfast)\b/i,
    confidence: 'medium',
  },
  {
    category: 'Scaffolding',
    keywords: /\b(scaffold|cuplock|h-frame|plank|coupler|jack|ledger|standard)\b/i,
    confidence: 'high',
  },
  {
    category: 'Painting',
    keywords: /\b(coating|epoxy|blasting|sandblast|spray|enamel|primer)\b/i,
    confidence: 'medium',
  },
];

function classifyDescription(description: string): { category: string; confidence: 'high' | 'medium' | 'low' } {
  const cleaned = description.trim();
  if (!cleaned || cleaned.length < 3) {
    return { category: 'Other', confidence: 'low' };
  }
  for (const rule of CATEGORY_RULES) {
    if (rule.keywords.test(cleaned)) {
      return { category: rule.category, confidence: rule.confidence };
    }
  }
  // Ambiguous bank narrations like generic UPI/NEFT/IMPS transfers without clear vendor words go to Review Required
  return { category: 'Other', confidence: 'low' };
}

function classifyTransactionTag(
  description: string,
  txType: 'Debit' | 'Credit',
  suggestedCategory: string,
  confidence: 'high' | 'medium' | 'low'
): { tag: string; isOwnTransfer: boolean } {
  const lower = description.toLowerCase();
  const isOwnTransfer = /\b(self\s*trf|self\s*transfer|own\s*a\/c|own\s*account|internal\s*trf|contra|sweep\s*trf|to\s*self|by\s*self)\b/i.test(lower);
  if (isOwnTransfer) {
    return { tag: 'Own Account Transfer', isOwnTransfer: true };
  }

  if (txType === 'Credit') {
    if (/\b(iocl|indian\s*oil|refinery|ra\s*bill|running\s*bill|client|contract|neft\s*cr|rtgs\s*cr)\b/i.test(lower)) {
      return { tag: 'IOCL/Customer Receipt', isOwnTransfer: false };
    }
    return { tag: 'Contractor Receipt', isOwnTransfer: false };
  }

  if (/\b(bank\s*chg|bank\s*charge|sms\s*chg|sms\s*alert|service\s*chg|amc|annual\s*fee|neft\s*chg|imps\s*chg|rtgs\s*chg|cheque\s*return|folio\s*chg|gst\s*on\s*chg|min\s*bal)\b/i.test(lower)) {
    return { tag: 'Bank Charges', isOwnTransfer: false };
  }
  if (/\b(advance|kharchi|adv\s*to|worker\s*adv|loan)\b/i.test(lower)) {
    return { tag: 'Worker Advance', isOwnTransfer: false };
  }
  if (suggestedCategory === 'Labour') return { tag: 'Labour Payment', isOwnTransfer: false };
  if (suggestedCategory === 'Materials' || suggestedCategory === 'Scaffolding' || suggestedCategory === 'Painting') {
    return { tag: 'Material Purchase', isOwnTransfer: false };
  }
  if (suggestedCategory === 'Ration') return { tag: 'Ration', isOwnTransfer: false };
  if (suggestedCategory === 'Room Rent') return { tag: 'Room Rent', isOwnTransfer: false };
  if (confidence !== 'low') return { tag: 'Site Expense', isOwnTransfer: false };
  return { tag: 'Unknown/Review Required', isOwnTransfer: false };
}

function computeBalanceValidation(rows: ParsedBankRow[]): BalanceValidationSummary {
  const withBal = rows.filter((r) => r.balance !== null && Number.isFinite(r.balance));
  if (withBal.length < 2) {
    return {
      has_balances: false,
      opening_balance: null,
      closing_balance: null,
      calculated_closing: null,
      difference: null,
      balanced: null,
    };
  }
  const first = withBal[0];
  const last = withBal[withBal.length - 1];
  // Infer opening balance prior to first row in chronological order
  const firstBal = Number(first.balance);
  const opening = Math.round((firstBal - first.credit + first.debit) * 100) / 100;
  const totalCr = rows.reduce((s, r) => s + r.credit, 0);
  const totalDr = rows.reduce((s, r) => s + r.debit, 0);
  const calculatedClosing = Math.round((opening + totalCr - totalDr) * 100) / 100;
  const closing = Math.round(Number(last.balance) * 100) / 100;
  const diff = Math.round((closing - calculatedClosing) * 100) / 100;

  // Also check reverse-chronological statements (newest row first)
  const lastBal = Number(last.balance);
  const revOpening = Math.round((lastBal - last.credit + last.debit) * 100) / 100;
  const revCalcClosing = Math.round((revOpening + totalCr - totalDr) * 100) / 100;
  const revDiff = Math.round((firstBal - revCalcClosing) * 100) / 100;

  if (Math.abs(revDiff) < Math.abs(diff)) {
    return {
      has_balances: true,
      opening_balance: revOpening,
      closing_balance: firstBal,
      calculated_closing: revCalcClosing,
      difference: revDiff,
      balanced: Math.abs(revDiff) <= 1,
    };
  }

  return {
    has_balances: true,
    opening_balance: opening,
    closing_balance: closing,
    calculated_closing: calculatedClosing,
    difference: diff,
    balanced: Math.abs(diff) <= 1,
  };
}

function normalizeDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && raw > 25000 && raw < 70000) {
    // Excel serial date
    const epoch = new Date(Date.UTC(1899, 11, 30));
    const dt = new Date(epoch.getTime() + raw * 86400 * 1000);
    return dt.toISOString().slice(0, 10);
  }
  const str = String(raw).trim();
  if (!str) return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY
  m = str.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  // DD MMM YYYY or DD-MMM-YYYY (e.g. 12 Jan 2026)
  m = str.match(/^(\d{1,2})[\s-](Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s-](\d{2,4})/i);
  if (m) {
    const months: Record<string, string> = {
      jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
      jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
    };
    const month = months[m[2].slice(0, 3).toLowerCase()];
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    return `${year}-${month}-${m[1].padStart(2, '0')}`;
  }

  return null;
}

function parseAmount(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100) / 100;
  }
  if (raw === null || raw === undefined) return 0;
  const cleaned = String(raw)
    .replace(/₹|INR|Rs\.?|,/gi, '')
    .replace(/\(([\d.]+)\)/, '-$1')
    .trim();
  if (!cleaned || cleaned === '-' || cleaned === '--') return 0;
  const num = Number.parseFloat(cleaned);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
}

export function computeFingerprint(txDate: string, amount: number, description: string, txType: string): string {
  const normDesc = description.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 60);
  const raw = `${txDate}|${amount.toFixed(2)}|${txType}|${normDesc}`;
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

interface RawParsedBankRow {
  tx_date: string;
  description: string;
  tx_reference?: string;
  debit: number;
  credit: number;
  balance?: number | null;
}

function enrichAndDeduplicate(rawRows: RawParsedBankRow[]): ParsedBankRow[] {
  const existingBankFingerprints = new Set<string>(
    (db.prepare(`SELECT fingerprint FROM bank_transactions`).all() as { fingerprint: string }[]).map(
      (r) => r.fingerprint
    )
  );

  const existingExpenseKeys = new Set<string>(
    (db.prepare(`SELECT expense_date, amount, description FROM expenses`).all() as Array<{
      expense_date: string;
      amount: number;
      description: string;
    }>).map(
      (e) =>
        `${e.expense_date}|${Number(e.amount).toFixed(2)}|${e.description.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30)}`
    )
  );

  const seenInFile = new Set<string>();
  const results: ParsedBankRow[] = [];

  for (const row of rawRows) {
    const debit = Math.abs(row.debit || 0);
    const credit = Math.abs(row.credit || 0);
    if (debit === 0 && credit === 0) continue;

    const tx_type: 'Debit' | 'Credit' = debit > 0 ? 'Debit' : 'Credit';
    const amount = tx_type === 'Debit' ? debit : credit;
    const description = (row.description || 'Bank Transaction').trim().slice(0, 260);
    const tx_reference = String(row.tx_reference || '').trim().slice(0, 80);
    const balance = typeof row.balance === 'number' && Number.isFinite(row.balance) ? row.balance : null;
    const fingerprint = computeFingerprint(row.tx_date, amount, description, tx_type);

    let is_duplicate = false;
    let duplicate_reason = '';

    if (seenInFile.has(fingerprint)) {
      is_duplicate = true;
      duplicate_reason = 'Duplicate row within uploaded statement';
    } else if (existingBankFingerprints.has(fingerprint)) {
      is_duplicate = true;
      duplicate_reason = 'Matches previously imported bank transaction';
    } else if (tx_type === 'Debit') {
      const expKey = `${row.tx_date}|${amount.toFixed(2)}|${description.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30)}`;
      if (existingExpenseKeys.has(expKey)) {
        is_duplicate = true;
        duplicate_reason = 'Matches existing expense record (same date, amount & narration)';
      }
    }
    seenInFile.add(fingerprint);

    const { category, confidence } =
      tx_type === 'Credit'
        ? { category: 'Other', confidence: 'high' as const }
        : classifyDescription(description);

    const { tag: classification_tag, isOwnTransfer } = classifyTransactionTag(description, tx_type, category, confidence);

    let status: 'Pending Approval' | 'Review Required' | 'Excluded Credit';
    if (tx_type === 'Credit') {
      status = 'Excluded Credit';
    } else if (is_duplicate || confidence === 'low' || isOwnTransfer) {
      status = 'Review Required';
    } else {
      status = 'Pending Approval';
    }

    results.push({
      tx_date: row.tx_date,
      description,
      tx_reference,
      debit: tx_type === 'Debit' ? amount : 0,
      credit: tx_type === 'Credit' ? amount : 0,
      balance,
      amount,
      tx_type,
      suggested_category: category,
      classification_tag,
      confidence,
      is_duplicate,
      duplicate_reason,
      status,
      fingerprint,
    });
  }

  return results;
}

function parseTabularMatrix(matrix: unknown[][]): RawParsedBankRow[] {
  if (!matrix.length) return [];

  let headerIdx = -1;
  let dateCol = -1;
  let descCol = -1;
  let refCol = -1;
  let debitCol = -1;
  let creditCol = -1;
  let balanceCol = -1;
  let amountCol = -1;
  let typeCol = -1;

  for (let i = 0; i < Math.min(matrix.length, 25); i++) {
    const row = matrix[i];
    if (!Array.isArray(row)) continue;
    const cells = row.map((c) => String(c ?? '').trim().toLowerCase());
    const dIdx = cells.findIndex((c) => /\b(date|txn\s*date|value\s*date|transaction\s*date|posting)\b/.test(c));
    const descIdx = cells.findIndex((c) => /\b(description|narration|particulars|remarks|details|merchant)\b/.test(c));
    const rIdx = cells.findIndex((c) => /\b(ref|reference|utr|chq|cheque|chq\.?\s*no|ref\.?\s*no)\b/.test(c));
    const drIdx = cells.findIndex((c) => /\b(debit|withdrawal|dr|paid\s*out|debit\s*amount)\b/.test(c));
    const crIdx = cells.findIndex((c) => /\b(credit|deposit|cr|paid\s*in|credit\s*amount)\b/.test(c));
    const balIdx = cells.findIndex((c) => /\b(balance|closing\s*balance|running\s*balance|bal)\b/.test(c));
    const amtIdx = cells.findIndex((c) => /\b(amount|txn\s*amount|transaction\s*amount)\b/.test(c));
    const tpIdx = cells.findIndex((c) => /\b(type|dr\/cr|cr\/dr|d\/c)\b/.test(c));

    if (dIdx !== -1 && (drIdx !== -1 || crIdx !== -1 || amtIdx !== -1)) {
      headerIdx = i;
      dateCol = dIdx;
      descCol = descIdx !== -1 ? descIdx : dIdx + 1;
      refCol = rIdx;
      debitCol = drIdx;
      creditCol = crIdx;
      balanceCol = balIdx;
      amountCol = amtIdx;
      typeCol = tpIdx;
      break;
    }
  }

  if (headerIdx === -1) {
    headerIdx = -1;
    dateCol = 0;
    descCol = 1;
    debitCol = 2;
    creditCol = 3;
    balanceCol = 4;
  }

  const parsed: RawParsedBankRow[] = [];

  for (let i = headerIdx + 1; i < matrix.length; i++) {
    const row = matrix[i];
    if (!Array.isArray(row) || row.length < 2) continue;

    const tx_date = normalizeDate(row[dateCol]);
    if (!tx_date) continue;

    const description = String(row[descCol] ?? '').trim() || 'Bank Entry';
    const tx_reference = refCol !== -1 ? String(row[refCol] ?? '').trim() : '';
    const rawBal = balanceCol !== -1 && row[balanceCol] !== undefined && String(row[balanceCol]).trim() !== ''
      ? parseAmount(row[balanceCol])
      : null;

    let debit = 0;
    let credit = 0;

    if (debitCol !== -1 || creditCol !== -1) {
      debit = debitCol !== -1 ? parseAmount(row[debitCol]) : 0;
      credit = creditCol !== -1 ? parseAmount(row[creditCol]) : 0;
    }

    if (debit === 0 && credit === 0 && amountCol !== -1) {
      const rawAmtStr = String(row[amountCol] ?? '');
      const val = parseAmount(row[amountCol]);
      const typeFlag = typeCol !== -1 ? String(row[typeCol] ?? '').toLowerCase() : rawAmtStr.toLowerCase();

      if (typeFlag.includes('cr') || typeFlag.includes('credit') || typeFlag.includes('deposit')) {
        credit = Math.abs(val);
      } else if (typeFlag.includes('dr') || typeFlag.includes('debit') || typeFlag.includes('withdraw') || val < 0) {
        debit = Math.abs(val);
      } else {
        debit = Math.abs(val);
      }
    }

    if (debit !== 0 || credit !== 0) {
      parsed.push({
        tx_date,
        description,
        tx_reference,
        debit: Math.abs(debit),
        credit: Math.abs(credit),
        balance: rawBal,
      });
    }
  }

  return parsed;
}

function parsePdfText(text: string): RawParsedBankRow[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const parsed: RawParsedBankRow[] = [];
  const dateStartRegex = /^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[\s-](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*[\s-]\d{2,4})\b/i;

  for (const line of lines) {
    const dateMatch = line.match(dateStartRegex);
    if (!dateMatch) continue;

    const tx_date = normalizeDate(dateMatch[1]);
    if (!tx_date) continue;

    const rest = line.slice(dateMatch[0].length).trim();
    const numMatches = [...rest.matchAll(/(?:₹|INR|Rs\.?\s*)?(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+\.\d{2})\s*(DR|CR|Dr|Cr)?/g)];
    if (numMatches.length === 0) continue;

    const firstIdx = numMatches[0].index ?? rest.length;
    const description = rest.slice(0, firstIdx).trim() || 'PDF Bank Transaction';

    const firstVal = parseAmount(numMatches[0][1]);
    const firstTag = (numMatches[0][2] || '').toLowerCase();
    const balance = numMatches.length >= 2 ? parseAmount(numMatches[numMatches.length - 1][1]) : null;

    let debit = 0;
    let credit = 0;

    if (firstTag === 'cr' || /\b(cr|credit|received|neft\s*in|deposit|refund)\b/i.test(rest)) {
      credit = firstVal;
    } else if (firstTag === 'dr' || /\b(dr|debit|upi|imps|pos|atm|withdrawal|paid|transfer|bill)\b/i.test(rest)) {
      debit = firstVal;
    } else if (numMatches.length >= 3) {
      const v1 = parseAmount(numMatches[0][1]);
      const v2 = parseAmount(numMatches[1][1]);
      if (v1 > 0 && v2 === 0) debit = v1;
      else if (v1 === 0 && v2 > 0) credit = v2;
      else debit = v1;
    } else {
      debit = firstVal;
    }

    if (debit > 0 || credit > 0) {
      parsed.push({ tx_date, description, debit, credit, balance });
    }
  }

  return parsed;
}

function parseCsvLines(text: string): unknown[][] {
  const rows: unknown[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',' || ch === '\t') {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\r') {
      continue;
    } else if (ch === '\n') {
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

function parseHtmlTableToMatrix(html: string): unknown[][] {
  const rows: unknown[][] = [];
  const trMatches = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
  for (const tr of trMatches) {
    const cells = (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []).map((td) =>
      td
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim()
    );
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

export async function parseBankStatementBuffer(
  buffer: Buffer,
  originalFilename: string
): Promise<{ fileType: string; rows: ParsedBankRow[]; balance_validation: BalanceValidationSummary }> {
  const ext = originalFilename.toLowerCase().split('.').pop() || '';

  if (ext === 'pdf') {
    const uint8 = new Uint8Array(buffer);
    const extracted = await extractText(uint8, { mergePages: true });
    const text = Array.isArray(extracted.text) ? extracted.text.join('\n') : String(extracted.text || '');
    const rawRows = parsePdfText(text);
    const rows = enrichAndDeduplicate(rawRows);
    return { fileType: 'PDF', rows, balance_validation: computeBalanceValidation(rows) };
  }

  if (ext === 'csv') {
    const matrix = parseCsvLines(buffer.toString('utf8'));
    const rawRows = parseTabularMatrix(matrix);
    const rows = enrichAndDeduplicate(rawRows);
    return { fileType: 'CSV', rows, balance_validation: computeBalanceValidation(rows) };
  }

  if (ext === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    const ab = new ArrayBuffer(buffer.byteLength);
    new Uint8Array(ab).set(buffer);
    await workbook.xlsx.load(ab);
    const sheet = workbook.worksheets[0];
    if (!sheet) {
      return { fileType: 'XLSX', rows: [], balance_validation: computeBalanceValidation([]) };
    }
    const matrix: unknown[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const vals = Array.isArray(row.values) ? row.values.slice(1) : [];
      matrix.push(
        vals.map((v) => {
          if (v instanceof Date) return v.toISOString().slice(0, 10);
          if (v && typeof v === 'object' && 'result' in v) return (v as { result: unknown }).result;
          if (v && typeof v === 'object' && 'text' in v) return (v as { text: unknown }).text;
          return v;
        })
      );
    });
    const rawRows = parseTabularMatrix(matrix);
    const rows = enrichAndDeduplicate(rawRows);
    return { fileType: 'XLSX', rows, balance_validation: computeBalanceValidation(rows) };
  }

  if (ext === 'xls') {
    // Many Indian bank portals export .xls as HTML tables or tab-delimited text
    const text = buffer.toString('utf8');
    if (/<table/i.test(text)) {
      const matrix = parseHtmlTableToMatrix(text);
      const rawRows = parseTabularMatrix(matrix);
      const rows = enrichAndDeduplicate(rawRows);
      return { fileType: 'XLS', rows, balance_validation: computeBalanceValidation(rows) };
    }
    if (!buffer.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
      const matrix = parseCsvLines(text);
      const rawRows = parseTabularMatrix(matrix);
      const rows = enrichAndDeduplicate(rawRows);
      return { fileType: 'XLS', rows, balance_validation: computeBalanceValidation(rows) };
    }
    throw new Error(
      'Legacy binary .xls format detected. Please save the bank statement as .xlsx or .csv in Excel and re-upload.'
    );
  }

  throw new Error('Unsupported bank statement format. Upload PDF, XLSX, XLS (text/HTML), or CSV.');
}
