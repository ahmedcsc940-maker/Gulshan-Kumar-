import { getAuthToken } from './api';

export interface SpreadsheetCellStyle {
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  bgColor?: string;
  align?: 'left' | 'center' | 'right';
  vAlign?: 'top' | 'middle' | 'bottom';
  wrapText?: boolean;
  border?: boolean;
  numFmt?: string;
}

export interface SpreadsheetCell {
  value: string | number | boolean | null;
  formula?: string;
  dataType?: 'text' | 'number' | 'date' | 'boolean' | 'formula';
  style?: SpreadsheetCellStyle;
}

export interface SpreadsheetSheet {
  name: string;
  rows: number;
  cols: number;
  cells: Record<string, SpreadsheetCell>;
  colWidths: Record<number, number>;
  rowHeights: Record<number, number>;
  merges: string[];
  freeze: { row: number; col: number };
}

export interface SpreadsheetWorkbookData {
  sheets: SpreadsheetSheet[];
  warnings: string[];
  sourceFormat: '.xlsx' | '.xls';
}

export interface WordPageSetup {
  orientation: 'portrait' | 'landscape';
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
}

export interface WordDocumentData {
  html: string;
  headerText: string;
  footerText: string;
  pageSetup: WordPageSetup;
  warnings: string[];
  sourceFormat: '.docx' | '.doc';
}

export interface OfficeFolder {
  id: number;
  name: string;
  parent_id: number | null;
  location_id: number | null;
  location_name?: string | null;
  contract_id: number | null;
  work_order_number?: string | null;
  allowed_roles: string;
  description: string;
  is_default: number;
  doc_count?: number;
}

export interface OfficeDocumentMeta {
  id: number;
  folder_id: number;
  folder_name?: string;
  file_id: string;
  display_name: string;
  doc_type: 'excel' | 'word';
  file_ext: string;
  category: string;
  description: string;
  location_id: number | null;
  location_name?: string | null;
  contract_id: number | null;
  work_order_number?: string | null;
  current_version: number;
  size_bytes: number;
  uploaded_by_name?: string | null;
  last_edited_by_name?: string | null;
  last_edited_at: string;
  last_expense_import_at?: string | null;
  last_expense_import_version?: number | null;
  last_expense_import_count?: number;
  compatibility_warnings?: string[];
  created_at: string;
  can_edit?: boolean;
}

export interface OfficeVersionRecord {
  id: number;
  document_id: number;
  version_number: number;
  file_id: string;
  file_ext: string;
  size_bytes: number;
  change_note: string;
  created_by: number | null;
  created_by_name?: string | null;
  created_at: string;
}

export type SaveStatusState = 'saved' | 'unsaved' | 'saving' | 'failed';

export function colIndexToLetter(col: number): string {
  let n = col;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out || 'A';
}

export function letterToColIndex(letters: string): number {
  const clean = letters.toUpperCase().replace(/[^A-Z]/g, '');
  let res = 0;
  for (let i = 0; i < clean.length; i++) {
    res = res * 26 + (clean.charCodeAt(i) - 64);
  }
  return res;
}

export function parseCellAddress(addr: string): { row: number; col: number } | null {
  const m = String(addr || '').trim().toUpperCase().match(/^([A-Z]{1,3})(\d{1,6})$/);
  if (!m) return null;
  return { col: letterToColIndex(m[1]), row: Number(m[2]) };
}

export function formatCellAddress(row: number, col: number): string {
  return `${colIndexToLetter(col)}${row}`;
}

export function shouldPreserveIdentifierAsText(raw: string, numFmt?: string): boolean {
  if (numFmt === '@') return true;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^0\d+$/.test(trimmed)) return true;
  if (/^\d{10,}$/.test(trimmed)) return true;
  return false;
}

function safeEvalArithmetic(expr: string): number {
  const tokens: string[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push(ch);
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let num = '';
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        num += expr[i++];
      }
      tokens.push(num);
      continue;
    }
    throw new Error('Invalid token');
  }
  let pos = 0;
  const parseExpr = (): number => {
    let left = parseTerm();
    while (pos < tokens.length && (tokens[pos] === '+' || tokens[pos] === '-')) {
      const op = tokens[pos++];
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  };
  const parseTerm = (): number => {
    let left = parseFactor();
    while (pos < tokens.length && (tokens[pos] === '*' || tokens[pos] === '/')) {
      const op = tokens[pos++];
      const right = parseFactor();
      if (op === '/' && right === 0) throw new Error('DIV0');
      left = op === '*' ? left * right : left / right;
    }
    return left;
  };
  const parseFactor = (): number => {
    if (tokens[pos] === '+') {
      pos++;
      return parseFactor();
    }
    if (tokens[pos] === '-') {
      pos++;
      return -parseFactor();
    }
    if (tokens[pos] === '(') {
      pos++;
      const val = parseExpr();
      if (tokens[pos] === ')') pos++;
      return val;
    }
    const n = Number(tokens[pos++]);
    if (!Number.isFinite(n)) throw new Error('NaN');
    return n;
  };
  return parseExpr();
}

export function evaluateFormulaClient(
  formulaRaw: string,
  currentSheet: SpreadsheetSheet,
  allSheets: SpreadsheetSheet[],
  depth = 0
): string | number {
  if (depth > 12) return '#REF!';
  let expr = String(formulaRaw || '').trim();
  if (expr.startsWith('=')) expr = expr.slice(1).trim();
  if (!expr) return '';

  const getNum = (sheet: SpreadsheetSheet, addr: string): number => {
    const c = sheet.cells[addr.toUpperCase()];
    if (!c) return 0;
    if (c.formula) {
      const v = evaluateFormulaClient(c.formula, sheet, allSheets, depth + 1);
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    }
    if (typeof c.value === 'number') return Number.isFinite(c.value) ? c.value : 0;
    const n = Number(String(c.value ?? '').replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  };

  const expandRange = (rangeStr: string, defSheet: SpreadsheetSheet): number[] => {
    let target = defSheet;
    let clean = rangeStr.trim();
    const sm = clean.match(/^(?:'([^']+)'|([A-Za-z0-9_ ]+))!(.+)$/);
    if (sm) {
      const sn = (sm[1] || sm[2] || '').trim().toLowerCase();
      const found = allSheets.find((s) => s.name.trim().toLowerCase() === sn);
      if (found) target = found;
      clean = sm[3].trim();
    }
    const parts = clean.split(':');
    if (parts.length === 1) {
      const p = parseCellAddress(parts[0].replace(/\$/g, ''));
      if (!p) {
        const n = Number(parts[0]);
        return Number.isFinite(n) ? [n] : [];
      }
      return [getNum(target, formatCellAddress(p.row, p.col))];
    }
    const s = parseCellAddress(parts[0].replace(/\$/g, ''));
    const e = parseCellAddress(parts[1].replace(/\$/g, ''));
    if (!s || !e) return [];
    const nums: number[] = [];
    for (let r = Math.min(s.row, e.row); r <= Math.max(s.row, e.row) && nums.length < 5000; r++) {
      for (let c = Math.min(s.col, e.col); c <= Math.max(s.col, e.col) && nums.length < 5000; c++) {
        const key = formatCellAddress(r, c);
        const cell = target.cells[key];
        if (!cell || (cell.value === null && !cell.formula)) continue;
        nums.push(getNum(target, key));
      }
    }
    return nums;
  };

  let working = expr;
  const fnRe = /\b(SUM|AVERAGE|AVG|MIN|MAX|COUNT|ROUND|ABS)\s*\(([^()]*)\)/gi;
  let guard = 0;
  while (fnRe.test(working) && guard++ < 25) {
    working = working.replace(fnRe, (_full, fnRaw: string, argsRaw: string) => {
      const fn = fnRaw.toUpperCase();
      const args = argsRaw.split(',').map((a) => a.trim()).filter(Boolean);
      if (fn === 'ROUND' && args.length >= 1) {
        const val = Number(evaluateFormulaClient(args[0], currentSheet, allSheets, depth + 1));
        const d = args[1] ? Number(args[1]) : 0;
        if (!Number.isFinite(val)) return '0';
        const f = Math.pow(10, Number.isFinite(d) ? d : 0);
        return String(Math.round(val * f) / f);
      }
      if (fn === 'ABS' && args.length >= 1) {
        const val = Number(evaluateFormulaClient(args[0], currentSheet, allSheets, depth + 1));
        return Number.isFinite(val) ? String(Math.abs(val)) : '0';
      }
      const nums: number[] = [];
      for (const a of args) nums.push(...expandRange(a, currentSheet));
      if (nums.length === 0) return '0';
      if (fn === 'SUM') return String(Math.round(nums.reduce((a, b) => a + b, 0) * 1e6) / 1e6);
      if (fn === 'AVERAGE' || fn === 'AVG') return String(Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 1e6) / 1e6);
      if (fn === 'MIN') return String(Math.min(...nums));
      if (fn === 'MAX') return String(Math.max(...nums));
      if (fn === 'COUNT') return String(nums.length);
      return '0';
    });
  }

  const ifMatch = working.match(/^IF\s*\(([^,]+),([^,]+),([^)]+)\)$/i);
  if (ifMatch) {
    const cond = ifMatch[1].trim();
    const tVal = ifMatch[2].trim().replace(/^"|"$/g, '');
    const fVal = ifMatch[3].trim().replace(/^"|"$/g, '');
    const cmp = cond.match(/^(.+?)(>=|<=|<>|!=|=|>|<)(.+)$/);
    if (cmp) {
      const left = Number(evaluateFormulaClient(cmp[1], currentSheet, allSheets, depth + 1));
      const right = Number(evaluateFormulaClient(cmp[3], currentSheet, allSheets, depth + 1));
      let ok = false;
      if (cmp[2] === '>') ok = left > right;
      else if (cmp[2] === '<') ok = left < right;
      else if (cmp[2] === '>=') ok = left >= right;
      else if (cmp[2] === '<=') ok = left <= right;
      else if (cmp[2] === '=') ok = left === right;
      else ok = left !== right;
      const chosen = ok ? tVal : fVal;
      const n = Number(chosen);
      return Number.isFinite(n) && chosen !== '' ? n : chosen;
    }
  }

  working = working.replace(/(?:'([^']+)'|([A-Za-z0-9_ ]+))!\$?([A-Z]{1,3})\$?(\d{1,6})/gi, (_m, qn, pn, c, r) => {
    const sn = String(qn || pn || '').trim().toLowerCase();
    const target = allSheets.find((s) => s.name.trim().toLowerCase() === sn) || currentSheet;
    return String(getNum(target, `${c.toUpperCase()}${r}`));
  });
  working = working.replace(/\$?([A-Z]{1,3})\$?(\d{1,6})/gi, (_m, c, r) => String(getNum(currentSheet, `${c.toUpperCase()}${r}`)));

  if (/^[0-9+\-*/().\s]+$/.test(working)) {
    try {
      const v = safeEvalArithmetic(working);
      if (Number.isFinite(v)) return Math.round(v * 1e6) / 1e6;
    } catch {
      return '#ERROR!';
    }
  }
  return working;
}

export function formatCellDisplayValue(
  cell: SpreadsheetCell | undefined,
  sheet: SpreadsheetSheet,
  allSheets: SpreadsheetSheet[]
): string {
  if (!cell) return '';
  let raw: string | number | boolean | null = cell.value;
  if (cell.formula) {
    raw = evaluateFormulaClient(cell.formula, sheet, allSheets);
  }
  if (raw === null || raw === undefined) return '';
  const fmt = cell.style?.numFmt || '';
  if (fmt === '@' || cell.dataType === 'text') return String(raw);
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (fmt.includes('%')) return `${(raw * 100).toFixed(1)}%`;
    if (fmt.includes('₹') || fmt.includes('INR')) {
      return `₹${raw.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    if (fmt.includes('#,##0.00')) {
      return raw.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    if (fmt.includes('#,##0')) {
      return raw.toLocaleString('en-IN');
    }
    return String(raw);
  }
  return String(raw);
}

export async function downloadOfficeVersion(docId: number, versionNumber: number, fallbackName: string): Promise<void> {
  const token = getAuthToken();
  const res = await fetch(`/api/office-docs/${docId}/versions/${versionNumber}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    credentials: 'include',
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: 'Download failed' }));
    throw new Error(err.error || 'Download failed');
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fallbackName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Defense-in-depth client HTML sanitizer matching server allowlist.
 */
export function sanitizeWordHtmlClient(rawHtml: string): string {
  let s = String(rawHtml || '');
  s = s.replace(/<(script|style|iframe|object|embed|svg|math|form|input|link|meta|base)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<(script|style|iframe|object|embed|svg|math|form|input|link|meta|base)\b[^>]*\/?>/gi, '');
  s = s.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  s = s.replace(/javascript:/gi, '');
  return s;
}
