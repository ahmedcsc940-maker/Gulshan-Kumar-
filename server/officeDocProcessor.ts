import ExcelJS from 'exceljs';
import JSZip from 'jszip';

// ============================================================================
// SHARED DOCUMENT MODELS (EXCEL & WORD)
// ============================================================================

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

// ============================================================================
// ADDRESSING, FORMULA SAFETY & IDENTIFIER PRESERVATION HELPERS
// ============================================================================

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

/**
 * Ensures Aadhaar (12 digits), Bank Account numbers (9-18 digits), UAN (12 digits),
 * Mobile numbers, EPF/ESIC codes, and any numeric codes with leading zeros remain
 * strictly text and are NEVER rounded or coerced into scientific notation.
 */
export function shouldPreserveIdentifierAsText(raw: string, numFmt?: string): boolean {
  if (numFmt === '@') return true;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  // Leading zeros like "001234", "00004567891234", "0123"
  if (/^0\d+$/.test(trimmed)) return true;
  // Long numeric IDs (10+ pure digits like Aadhaar, UAN, Bank A/C, Mobile)
  if (/^\d{10,}$/.test(trimmed)) return true;
  return false;
}

/**
 * Blocks dangerous DDE / external command / script injection formulas.
 */
export function isDangerousFormula(formula: string): boolean {
  const f = String(formula || '').trim().toUpperCase();
  if (!f) return false;
  if (/(CMD|POWERSHELL|MSHTA|WSCRIPT|CSCRIPT|EXEC|SYSTEM)\s*[|!(]/i.test(f)) return true;
  if (/\b(WEBSERVICE|IMPORTXML|IMPORTDATA|IMPORTHTML|IMPORTRANGE|CALL|REGISTER\.ID)\s*\(/i.test(f)) return true;
  if (/HYPERLINK\s*\([^)]*JAVASCRIPT:/i.test(f)) return true;
  return false;
}

/**
 * Lightweight deterministic formula evaluator for ExcelJS cached results on save.
 */
export function evaluateSheetFormula(
  formulaRaw: string,
  currentSheet: SpreadsheetSheet,
  allSheets: SpreadsheetSheet[],
  depth = 0
): number | string | null {
  if (depth > 12) return '#REF!';
  let expr = String(formulaRaw || '').trim();
  if (expr.startsWith('=')) expr = expr.slice(1).trim();
  if (!expr) return '';
  if (isDangerousFormula(expr)) return '#BLOCKED!';

  const getNumericFromCell = (sheet: SpreadsheetSheet, addr: string): number => {
    const cell = sheet.cells[addr.toUpperCase()];
    if (!cell) return 0;
    if (cell.formula) {
      const evaluated = evaluateSheetFormula(cell.formula, sheet, allSheets, depth + 1);
      const n = Number(evaluated);
      return Number.isFinite(n) ? n : 0;
    }
    if (typeof cell.value === 'number') return Number.isFinite(cell.value) ? cell.value : 0;
    const n = Number(String(cell.value ?? '').replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  };

  const expandRangeValues = (rangeStr: string, defaultSheet: SpreadsheetSheet): number[] => {
    let targetSheet = defaultSheet;
    let cleanRange = rangeStr.trim();
    const sheetMatch = cleanRange.match(/^(?:'([^']+)'|([A-Za-z0-9_ ]+))!(.+)$/);
    if (sheetMatch) {
      const sName = (sheetMatch[1] || sheetMatch[2] || '').trim().toLowerCase();
      const found = allSheets.find((s) => s.name.trim().toLowerCase() === sName);
      if (found) targetSheet = found;
      cleanRange = sheetMatch[3].trim();
    }
    const parts = cleanRange.split(':');
    if (parts.length === 1) {
      const parsed = parseCellAddress(parts[0].replace(/\$/g, ''));
      if (!parsed) {
        const n = Number(parts[0]);
        return Number.isFinite(n) ? [n] : [];
      }
      return [getNumericFromCell(targetSheet, formatCellAddress(parsed.row, parsed.col))];
    }
    const start = parseCellAddress(parts[0].replace(/\$/g, ''));
    const end = parseCellAddress(parts[1].replace(/\$/g, ''));
    if (!start || !end) return [];
    const r1 = Math.min(start.row, end.row);
    const r2 = Math.max(start.row, end.row);
    const c1 = Math.min(start.col, end.col);
    const c2 = Math.max(start.col, end.col);
    const nums: number[] = [];
    for (let r = r1; r <= r2 && nums.length < 10000; r++) {
      for (let c = c1; c <= c2 && nums.length < 10000; c++) {
        const key = formatCellAddress(r, c);
        const cell = targetSheet.cells[key];
        if (!cell || (cell.value === null && !cell.formula)) continue;
        nums.push(getNumericFromCell(targetSheet, key));
      }
    }
    return nums;
  };

  // Evaluate common aggregate functions: SUM, AVERAGE, AVG, MIN, MAX, COUNT, ROUND, ABS
  const fnRegex = /\b(SUM|AVERAGE|AVG|MIN|MAX|COUNT|ROUND|ABS)\s*\(([^()]*)\)/gi;
  let guard = 0;
  let working = expr;
  while (fnRegex.test(working) && guard++ < 25) {
    working = working.replace(fnRegex, (_full, fnRaw: string, argsRaw: string) => {
      const fn = fnRaw.toUpperCase();
      const argParts = argsRaw.split(',').map((a) => a.trim()).filter(Boolean);
      if (fn === 'ROUND' && argParts.length >= 1) {
        const val = Number(evaluateSheetFormula(argParts[0], currentSheet, allSheets, depth + 1));
        const digits = argParts[1] ? Number(argParts[1]) : 0;
        if (!Number.isFinite(val)) return '0';
        const factor = Math.pow(10, Number.isFinite(digits) ? digits : 0);
        return String(Math.round(val * factor) / factor);
      }
      if (fn === 'ABS' && argParts.length >= 1) {
        const val = Number(evaluateSheetFormula(argParts[0], currentSheet, allSheets, depth + 1));
        return Number.isFinite(val) ? String(Math.abs(val)) : '0';
      }
      const nums: number[] = [];
      for (const a of argParts) {
        nums.push(...expandRangeValues(a, currentSheet));
      }
      if (nums.length === 0) return '0';
      if (fn === 'SUM') return String(Math.round(nums.reduce((s, n) => s + n, 0) * 1e6) / 1e6);
      if (fn === 'AVERAGE' || fn === 'AVG') return String(Math.round((nums.reduce((s, n) => s + n, 0) / nums.length) * 1e6) / 1e6);
      if (fn === 'MIN') return String(Math.min(...nums));
      if (fn === 'MAX') return String(Math.max(...nums));
      if (fn === 'COUNT') return String(nums.length);
      return '0';
    });
  }

  // Handle simple IF(cond, trueVal, falseVal)
  const ifMatch = working.match(/^IF\s*\(([^,]+),([^,]+),([^)]+)\)$/i);
  if (ifMatch) {
    const cond = ifMatch[1].trim();
    const tVal = ifMatch[2].trim().replace(/^"|"$/g, '');
    const fVal = ifMatch[3].trim().replace(/^"|"$/g, '');
    const cmp = cond.match(/^(.+?)(>=|<=|<>|!=|=|>|<)(.+)$/);
    if (cmp) {
      const left = Number(evaluateSheetFormula(cmp[1], currentSheet, allSheets, depth + 1));
      const right = Number(evaluateSheetFormula(cmp[3], currentSheet, allSheets, depth + 1));
      const op = cmp[2];
      let passed = false;
      if (op === '>') passed = left > right;
      else if (op === '<') passed = left < right;
      else if (op === '>=') passed = left >= right;
      else if (op === '<=') passed = left <= right;
      else if (op === '=' ) passed = left === right;
      else if (op === '<>' || op === '!=') passed = left !== right;
      const chosen = passed ? tVal : fVal;
      const numChosen = Number(chosen);
      return Number.isFinite(numChosen) && chosen !== '' ? numChosen : chosen;
    }
  }

  // Replace sheet-qualified cell refs then local cell refs
  working = working.replace(/(?:'([^']+)'|([A-Za-z0-9_ ]+))!\$?([A-Z]{1,3})\$?(\d{1,6})/gi, (_m, qName, pName, c, r) => {
    const sName = String(qName || pName || '').trim().toLowerCase();
    const target = allSheets.find((s) => s.name.trim().toLowerCase() === sName) || currentSheet;
    return String(getNumericFromCell(target, `${c.toUpperCase()}${r}`));
  });
  working = working.replace(/\$?([A-Z]{1,3})\$?(\d{1,6})/gi, (_m, c, r) => {
    return String(getNumericFromCell(currentSheet, `${c.toUpperCase()}${r}`));
  });

  // Safe arithmetic parser (only numbers, +, -, *, /, parentheses, decimal points, whitespace)
  if (/^[0-9+\-*/().\s]+$/.test(working)) {
    try {
      const val = safeEvalArithmetic(working);
      if (Number.isFinite(val)) return Math.round(val * 1e6) / 1e6;
    } catch {
      return '#ERROR!';
    }
  }
  return working;
}

// Recursive descent safe arithmetic parser — ZERO eval() or new Function()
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
    const tok = tokens[pos++];
    const n = Number(tok);
    if (!Number.isFinite(n)) throw new Error('NaN');
    return n;
  };
  return parseExpr();
}

// ============================================================================
// EXCEL PARSER & SERIALIZER (.xlsx & legacy .xls)
// ============================================================================

function argbToHexColor(argb?: string): string | undefined {
  if (!argb || typeof argb !== 'string') return undefined;
  const clean = argb.replace(/^#/, '').trim();
  if (clean.length === 8) return `#${clean.slice(2).toUpperCase()}`;
  if (clean.length === 6) return `#${clean.toUpperCase()}`;
  return undefined;
}

function hexColorToArgb(hex?: string): string | undefined {
  if (!hex || typeof hex !== 'string') return undefined;
  const clean = hex.replace(/^#/, '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `FF${clean.toUpperCase()}`;
  if (/^[0-9a-fA-F]{8}$/.test(clean)) return clean.toUpperCase();
  return undefined;
}

function extractLegacyXlsStrings(buffer: Buffer): string[][] {
  // Pure JS fallback reader for OLE2/BIFF .xls files: extracts printable UTF-16LE / ASCII strings into rows
  const found: string[] = [];
  let asciiBuf = '';
  for (let i = 0; i < buffer.length; i++) {
    const b = buffer[i];
    if (b >= 32 && b <= 126) {
      asciiBuf += String.fromCharCode(b);
    } else {
      if (asciiBuf.length >= 3 && !/^(Root Entry|Workbook|SummaryInformation|DocumentSummaryInformation|Microsoft|Arial|Calibri|Tahoma|Times New Roman)$/i.test(asciiBuf.trim())) {
        found.push(asciiBuf.trim());
      }
      asciiBuf = '';
    }
  }
  const unique = Array.from(new Set(found)).slice(0, 400);
  const rows: string[][] = [];
  for (let i = 0; i < unique.length; i += 4) {
    rows.push(unique.slice(i, i + 4));
  }
  return rows.length > 0 ? rows : [['Legacy .xls file loaded — edit cells and Save to upgrade to .xlsx format']];
}

export async function parseExcelBuffer(
  buffer: Buffer,
  fileExt: string
): Promise<SpreadsheetWorkbookData> {
  const warnings: string[] = [];
  const lowerExt = fileExt.toLowerCase();
  const isZip =
    buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05);

  if (lowerExt === '.xls' && !isZip) {
    warnings.push(
      'Legacy binary .xls file detected. Basic readable values were extracted. Saving will upgrade this document to modern .xlsx format while preserving the original .xls file as Version 1 in Version History.'
    );
    const matrix = extractLegacyXlsStrings(buffer);
    const cells: Record<string, SpreadsheetCell> = {};
    matrix.forEach((rowArr, rIdx) => {
      rowArr.forEach((val, cIdx) => {
        const addr = formatCellAddress(rIdx + 1, cIdx + 1);
        cells[addr] = {
          value: val,
          dataType: 'text',
          style: { numFmt: '@' },
        };
      });
    });
    return {
      sheets: [
        {
          name: 'Sheet1',
          rows: Math.max(25, matrix.length + 5),
          cols: 12,
          cells,
          colWidths: {},
          rowHeights: {},
          merges: [],
          freeze: { row: 0, col: 0 },
        },
      ],
      warnings,
      sourceFormat: '.xls',
    };
  }

  // Inspect raw OOXML ZIP entries for macros / pivots / charts / external links
  try {
    const zip = await JSZip.loadAsync(buffer);
    const entryNames = Object.keys(zip.files);
    if (entryNames.some((n) => /vbaproject\.bin$/i.test(n))) {
      warnings.push('VBA macros were detected in this workbook. Macros are never executed and will be stripped on save for security.');
    }
    if (entryNames.some((n) => /xl\/pivotTables\//i.test(n))) {
      warnings.push('Pivot tables were detected. Underlying worksheet values and formulas are editable, but live pivot definitions may be simplified on save.');
    }
    if (entryNames.some((n) => /xl\/charts\//i.test(n))) {
      warnings.push('Embedded charts were detected. Cell values and formulas are preserved; charts may not render inside the grid editor.');
    }
    if (entryNames.some((n) => /xl\/externalLinks\//i.test(n))) {
      warnings.push('External workbook links were detected and isolated for security.');
    }
  } catch {
    // Let ExcelJS surface format error if corrupt
  }

  const wb = new ExcelJS.Workbook();
  const ab = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(ab).set(buffer);
  await wb.xlsx.load(ab);

  const sheets: SpreadsheetSheet[] = [];

  for (const ws of wb.worksheets) {
    const cells: Record<string, SpreadsheetCell> = {};
    const colWidths: Record<number, number> = {};
    const rowHeights: Record<number, number> = {};
    let maxRow = 25;
    let maxCol = 12;

    if (ws.columns) {
      ws.columns.forEach((col, idx) => {
        if (col && typeof col.width === 'number' && col.width > 0) {
          colWidths[idx + 1] = Math.min(480, Math.max(54, Math.round(col.width * 7.5)));
        }
      });
    }

    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > maxRow) maxRow = rowNumber;
      if (typeof row.height === 'number' && row.height > 0) {
        rowHeights[rowNumber] = Math.min(240, Math.max(22, Math.round(row.height * 1.33)));
      }
      row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
        if (colNumber > maxCol) maxCol = colNumber;
        const addr = formatCellAddress(rowNumber, colNumber);
        const style: SpreadsheetCellStyle = {};

        if (cell.font) {
          if (cell.font.name) style.fontFamily = cell.font.name;
          if (cell.font.size) style.fontSize = cell.font.size;
          if (cell.font.bold) style.bold = true;
          if (cell.font.italic) style.italic = true;
          if (cell.font.underline) style.underline = true;
          const fontHex = argbToHexColor(cell.font.color?.argb);
          if (fontHex && fontHex !== '#000000') style.color = fontHex;
        }
        if (cell.fill && cell.fill.type === 'pattern' && cell.fill.fgColor?.argb) {
          const fillHex = argbToHexColor(cell.fill.fgColor.argb);
          if (fillHex && fillHex !== '#FFFFFF' && fillHex !== '#000000') {
            style.bgColor = fillHex;
          }
        }
        if (cell.alignment) {
          if (cell.alignment.horizontal === 'center' || cell.alignment.horizontal === 'right' || cell.alignment.horizontal === 'left') {
            style.align = cell.alignment.horizontal;
          }
          if (cell.alignment.vertical === 'top' || cell.alignment.vertical === 'middle' || cell.alignment.vertical === 'bottom') {
            style.vAlign = cell.alignment.vertical;
          }
          if (cell.alignment.wrapText) style.wrapText = true;
        }
        if (cell.border && (cell.border.top || cell.border.bottom || cell.border.left || cell.border.right)) {
          style.border = true;
        }
        if (typeof cell.numFmt === 'string' && cell.numFmt && cell.numFmt !== 'General') {
          style.numFmt = cell.numFmt;
        }

        const rawVal = cell.value;
        let value: string | number | boolean | null = null;
        let formula: string | undefined;
        let dataType: SpreadsheetCell['dataType'] = 'text';

        if (rawVal === null || rawVal === undefined) {
          value = null;
        } else if (rawVal instanceof Date) {
          value = rawVal.toISOString().slice(0, 10);
          dataType = 'date';
          if (!style.numFmt) style.numFmt = 'yyyy-mm-dd';
        } else if (typeof rawVal === 'object') {
          if ('formula' in rawVal && typeof (rawVal as { formula?: string }).formula === 'string') {
            const rawFormula = (rawVal as { formula: string; result?: unknown }).formula;
            if (!isDangerousFormula(rawFormula)) {
              formula = rawFormula.startsWith('=') ? rawFormula.slice(1) : rawFormula;
              dataType = 'formula';
              const resVal = (rawVal as { result?: unknown }).result;
              if (resVal instanceof Date) value = resVal.toISOString().slice(0, 10);
              else if (typeof resVal === 'number' || typeof resVal === 'string' || typeof resVal === 'boolean') {
                value = resVal;
              } else {
                value = '';
              }
            } else {
              value = '[Blocked unsafe formula]';
              dataType = 'text';
              warnings.push(`Blocked potentially unsafe formula in ${ws.name}!${addr}.`);
            }
          } else if ('richText' in rawVal && Array.isArray((rawVal as { richText: Array<{ text: string }> }).richText)) {
            value = (rawVal as { richText: Array<{ text: string }> }).richText.map((r) => r.text).join('');
            dataType = 'text';
          } else if ('text' in rawVal) {
            value = String((rawVal as { text: unknown }).text ?? '');
            dataType = 'text';
          } else if ('result' in rawVal) {
            const res = (rawVal as { result: unknown }).result;
            value = typeof res === 'number' || typeof res === 'boolean' ? res : String(res ?? '');
            dataType = typeof res === 'number' ? 'number' : 'text';
          } else {
            value = String(rawVal);
            dataType = 'text';
          }
        } else if (typeof rawVal === 'number') {
          if (style.numFmt === '@') {
            value = String(rawVal);
            dataType = 'text';
          } else {
            value = rawVal;
            dataType = 'number';
          }
        } else if (typeof rawVal === 'boolean') {
          value = rawVal;
          dataType = 'boolean';
        } else {
          const s = String(rawVal);
          value = s;
          dataType = 'text';
          if (shouldPreserveIdentifierAsText(s, style.numFmt)) {
            style.numFmt = '@';
          }
        }

        cells[addr] = {
          value,
          ...(formula ? { formula } : {}),
          dataType,
          ...(Object.keys(style).length > 0 ? { style } : {}),
        };
      });
    });

    // Extract merges safely
    const merges: string[] = [];
    const modelMerges = (ws.model as { merges?: string[] } | undefined)?.merges;
    if (Array.isArray(modelMerges)) {
      for (const m of modelMerges) {
        if (typeof m === 'string' && /^[A-Z]+\d+:[A-Z]+\d+$/i.test(m)) {
          merges.push(m.toUpperCase());
        }
      }
    }

    // Extract freeze panes
    const freeze = { row: 0, col: 0 };
    if (Array.isArray(ws.views) && ws.views.length > 0) {
      const v = ws.views[0] as { state?: string; ySplit?: number; xSplit?: number };
      if (v.state === 'frozen') {
        freeze.row = Number(v.ySplit || 0);
        freeze.col = Number(v.xSplit || 0);
      }
    }

    sheets.push({
      name: ws.name || `Sheet${sheets.length + 1}`,
      rows: Math.min(500, Math.max(30, maxRow + 8)),
      cols: Math.min(40, Math.max(12, maxCol + 4)),
      cells,
      colWidths,
      rowHeights,
      merges,
      freeze,
    });
  }

  if (sheets.length === 0) {
    sheets.push(createBlankSheet('Sheet1'));
  }

  return {
    sheets,
    warnings,
    sourceFormat: lowerExt === '.xls' ? '.xls' : '.xlsx',
  };
}

export function createBlankSheet(name = 'Sheet1'): SpreadsheetSheet {
  return {
    name,
    rows: 35,
    cols: 12,
    cells: {},
    colWidths: {},
    rowHeights: {},
    merges: [],
    freeze: { row: 0, col: 0 },
  };
}

export async function buildExcelBuffer(workbookData: SpreadsheetWorkbookData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'GK CMS Online Document Workspace';
  wb.modified = new Date();

  const sheets = Array.isArray(workbookData.sheets) && workbookData.sheets.length > 0
    ? workbookData.sheets
    : [createBlankSheet('Sheet1')];

  const usedNames = new Set<string>();

  for (const sheet of sheets) {
    let baseName = String(sheet.name || 'Sheet')
      .replace(/[\\/*?:[\]]/g, ' ')
      .trim()
      .slice(0, 31) || 'Sheet';
    let uniqueName = baseName;
    let suffix = 2;
    while (usedNames.has(uniqueName.toLowerCase())) {
      uniqueName = `${baseName.slice(0, 27)} (${suffix++})`;
    }
    usedNames.add(uniqueName.toLowerCase());

    const ws = wb.addWorksheet(uniqueName);

    // Freeze panes
    if (sheet.freeze && (sheet.freeze.row > 0 || sheet.freeze.col > 0)) {
      ws.views = [
        {
          state: 'frozen',
          ySplit: Math.max(0, Number(sheet.freeze.row) || 0),
          xSplit: Math.max(0, Number(sheet.freeze.col) || 0),
        },
      ];
    }

    // Column widths
    if (sheet.colWidths) {
      for (const [colKey, px] of Object.entries(sheet.colWidths)) {
        const colIdx = Number(colKey);
        if (Number.isFinite(colIdx) && colIdx >= 1 && Number(px) > 0) {
          ws.getColumn(colIdx).width = Math.max(8, Math.min(80, Math.round((Number(px) / 7.5) * 10) / 10));
        }
      }
    }

    // Row heights
    if (sheet.rowHeights) {
      for (const [rowKey, px] of Object.entries(sheet.rowHeights)) {
        const rowIdx = Number(rowKey);
        if (Number.isFinite(rowIdx) && rowIdx >= 1 && Number(px) > 0) {
          ws.getRow(rowIdx).height = Math.max(15, Math.min(200, Math.round(Number(px) * 0.75)));
        }
      }
    }

    // Cells
    const cellEntries = Object.entries(sheet.cells || {});
    for (const [addrRaw, cellData] of cellEntries) {
      const parsed = parseCellAddress(addrRaw);
      if (!parsed || !cellData) continue;
      const cell = ws.getCell(parsed.row, parsed.col);
      const st = cellData.style || {};

      if (cellData.formula && String(cellData.formula).trim()) {
        const cleanFormula = String(cellData.formula).trim().replace(/^=/, '');
        if (!isDangerousFormula(cleanFormula)) {
          const calcResult = evaluateSheetFormula(cleanFormula, sheet, sheets);
          cell.value = { formula: cleanFormula, result: calcResult ?? undefined };
        } else {
          cell.value = '[Blocked unsafe formula]';
        }
      } else if (cellData.value !== null && cellData.value !== undefined && cellData.value !== '') {
        if (cellData.dataType === 'text' || st.numFmt === '@') {
          cell.value = String(cellData.value);
          cell.numFmt = '@';
        } else if (typeof cellData.value === 'string') {
          if (shouldPreserveIdentifierAsText(cellData.value, st.numFmt)) {
            cell.value = cellData.value;
            cell.numFmt = '@';
          } else if (cellData.dataType === 'number' && /^-?\d+(\.\d+)?$/.test(cellData.value.trim())) {
            cell.value = Number(cellData.value.trim());
          } else {
            cell.value = cellData.value;
          }
        } else {
          cell.value = cellData.value;
        }
      } else {
        cell.value = null;
      }

      // Apply styles
      const fontObj: Partial<ExcelJS.Font> = {};
      if (st.fontFamily) fontObj.name = st.fontFamily;
      if (st.fontSize) fontObj.size = st.fontSize;
      if (st.bold) fontObj.bold = true;
      if (st.italic) fontObj.italic = true;
      if (st.underline) fontObj.underline = true;
      const fArgb = hexColorToArgb(st.color);
      if (fArgb) fontObj.color = { argb: fArgb };
      if (Object.keys(fontObj).length > 0) cell.font = fontObj;

      const bgArgb = hexColorToArgb(st.bgColor);
      if (bgArgb) {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: bgArgb },
        };
      }

      if (st.align || st.vAlign || st.wrapText) {
        cell.alignment = {
          ...(st.align ? { horizontal: st.align } : {}),
          ...(st.vAlign ? { vertical: st.vAlign } : {}),
          ...(st.wrapText ? { wrapText: true } : {}),
        };
      }

      if (st.border) {
        const thin = { style: 'thin' as const, color: { argb: 'FF94A3B8' } };
        cell.border = { top: thin, bottom: thin, left: thin, right: thin };
      }

      if (st.numFmt && cell.numFmt !== '@') {
        cell.numFmt = st.numFmt;
      }
    }

    // Merged cells (validate non-overlapping ranges safely)
    if (Array.isArray(sheet.merges)) {
      for (const m of sheet.merges) {
        if (/^[A-Z]+\d+:[A-Z]+\d+$/i.test(m)) {
          try {
            ws.mergeCells(m.toUpperCase());
          } catch {
            // Skip invalid/overlapping merge safely
          }
        }
      }
    }
  }

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

// ============================================================================
// WORD HTML SANITIZER & OOXML (.docx / legacy .doc) PARSER + GENERATOR
// ============================================================================

const ALLOWED_WORD_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'p', 'div', 'br', 'hr',
  'strong', 'b', 'em', 'i', 'u', 's', 'span',
  'ul', 'ol', 'li',
  'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);

const ALLOWED_CSS_PROPS = new Set([
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-decoration',
  'text-align',
  'color',
  'background-color',
  'border',
  'border-collapse',
  'padding',
  'width',
]);

function sanitizeCssStyle(rawStyle: string): string {
  const safeParts: string[] = [];
  for (const decl of rawStyle.split(';')) {
    const colon = decl.indexOf(':');
    if (colon === -1) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop)) continue;
    if (!val || /url\s*\(|expression\s*\(|javascript:|vbscript:|behavior:/i.test(val)) continue;
    if (!/^[#a-zA-Z0-9\s.,%()'"_-]+$/.test(val)) continue;
    safeParts.push(`${prop}: ${val}`);
  }
  return safeParts.join('; ');
}

/**
 * Strict server-side allowlist HTML sanitizer for Word editor content.
 * Strips scripts, iframes, SVGs, event handlers, and unsafe URLs to prevent XSS.
 */
export function sanitizeWordHtml(rawHtml: string): string {
  let s = String(rawHtml || '');
  // Remove dangerous container elements and their inner contents
  s = s.replace(/<(script|style|iframe|object|embed|svg|math|form|textarea|select|option|button|input|link|meta|base|applet)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<(script|style|iframe|object|embed|svg|math|form|input|link|meta|base|applet)\b[^>]*\/?>/gi, '');
  // Remove HTML comments
  s = s.replace(/<!--[\s\S]*?-->/g, '');

  // Filter every tag against allowlist & allowlisted attributes only
  s = s.replace(/<(\/?)([a-zA-Z0-9]+)([^>]*)>/g, (_match, slash: string, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_WORD_TAGS.has(tag)) {
      return '';
    }
    if (slash) {
      if (tag === 'br' || tag === 'hr') return '';
      return `</${tag}>`;
    }
    const attrs: string[] = [];
    const styleMatch = rawAttrs.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (styleMatch) {
      const cleanStyle = sanitizeCssStyle(styleMatch[1] ?? styleMatch[2] ?? '');
      if (cleanStyle) attrs.push(`style="${escapeXmlAttr(cleanStyle)}"`);
    }
    if (tag === 'td' || tag === 'th') {
      const colMatch = rawAttrs.match(/\bcolspan\s*=\s*["']?(\d+)["']?/i);
      if (colMatch && Number(colMatch[1]) > 1 && Number(colMatch[1]) <= 20) {
        attrs.push(`colspan="${colMatch[1]}"`);
      }
      const rowMatch = rawAttrs.match(/\browspan\s*=\s*["']?(\d+)["']?/i);
      if (rowMatch && Number(rowMatch[1]) > 1 && Number(rowMatch[1]) <= 50) {
        attrs.push(`rowspan="${rowMatch[1]}"`);
      }
    }
    if (tag === 'hr' && /data-page-break/i.test(rawAttrs)) {
      attrs.push('data-page-break="true"');
    }
    const selfClose = tag === 'br' || tag === 'hr' ? ' /' : '';
    return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}${selfClose}>`;
  });

  const trimmed = s.trim();
  return trimmed || '<p></p>';
}

function escapeXml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeXmlAttr(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeXmlEntities(str: string): string {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

const WORD_HIGHLIGHT_TO_CSS: Record<string, string> = {
  yellow: '#FEF08A',
  green: '#BBF7D0',
  cyan: '#A5F3FC',
  magenta: '#F5D0FE',
  blue: '#BFDBFE',
  red: '#FECACA',
  lightGray: '#E2E8F0',
};

function cssColorToWordHighlight(color: string): string | null {
  const c = color.trim().toLowerCase();
  if (c === '#fef08a' || c === 'yellow' || c === '#ffff00' || c.includes('254, 240, 138')) return 'yellow';
  if (c === '#bbf7d0' || c === 'lightgreen' || c.includes('187, 247, 208')) return 'green';
  if (c === '#a5f3fc' || c === 'cyan' || c.includes('165, 243, 252')) return 'cyan';
  if (c === '#fecaca' || c === 'pink' || c.includes('254, 202, 202')) return 'red';
  if (c === '#bfdbfe' || c.includes('191, 219, 254')) return 'blue';
  return null;
}

function parseCssColorToHex6(color: string): string | null {
  const c = color.trim();
  const hex6 = c.match(/^#([0-9a-fA-F]{6})$/);
  if (hex6) return hex6[1].toUpperCase();
  const hex3 = c.match(/^#([0-9a-fA-F]{3})$/);
  if (hex3) {
    return hex3[1]
      .split('')
      .map((ch) => ch + ch)
      .join('')
      .toUpperCase();
  }
  const rgb = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgb) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    return `${toHex(rgb[1])}${toHex(rgb[2])}${toHex(rgb[3])}`.toUpperCase();
  }
  return null;
}

function extractXmlText(xml: string): string {
  const parts: string[] = [];
  const regex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(xml)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
  }
  return parts.join('').trim();
}

function parseDocxRunsToHtml(pXml: string): { html: string; hasPageBreak: boolean } {
  let out = '';
  let hasPageBreak = false;
  const runRegex = /<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g;
  let rm: RegExpExecArray | null;

  while ((rm = runRegex.exec(pXml)) !== null) {
    const rInner = rm[1];
    if (/<w:br\b[^>]*w:type="page"/i.test(rInner)) {
      hasPageBreak = true;
      continue;
    }

    const rPrMatch = rInner.match(/<w:rPr>([\s\S]*?)<\/w:rPr>/);
    const rPr = rPrMatch ? rPrMatch[1] : '';
    const isBold = /<w:b(?:\s*\/>|\s+w:val="(?:true|1)"\s*\/>)/i.test(rPr);
    const isItalic = /<w:i(?:\s*\/>|\s+w:val="(?:true|1)"\s*\/>)/i.test(rPr);
    const isUnderline = /<w:u\b(?![^>]*w:val="none")/i.test(rPr);
    const isStrike = /<w:strike(?:\s*\/>|\s+w:val="(?:true|1)"\s*\/>)/i.test(rPr);

    const styles: string[] = [];
    const fontMatch = rPr.match(/<w:rFonts\b[^>]*w:ascii="([^"]+)"/i);
    if (fontMatch && fontMatch[1]) styles.push(`font-family: ${fontMatch[1]}`);
    const szMatch = rPr.match(/<w:sz\b[^>]*w:val="(\d+)"/i);
    if (szMatch && Number(szMatch[1]) > 0) styles.push(`font-size: ${Math.round(Number(szMatch[1]) / 2)}pt`);
    const colorMatch = rPr.match(/<w:color\b[^>]*w:val="([0-9a-fA-F]{6})"/i);
    if (colorMatch && colorMatch[1].toUpperCase() !== '000000' && colorMatch[1].toUpperCase() !== 'AUTO') {
      styles.push(`color: #${colorMatch[1].toUpperCase()}`);
    }
    const hlMatch = rPr.match(/<w:highlight\b[^>]*w:val="([^"]+)"/i);
    if (hlMatch && WORD_HIGHLIGHT_TO_CSS[hlMatch[1]]) {
      styles.push(`background-color: ${WORD_HIGHLIGHT_TO_CSS[hlMatch[1]]}`);
    }

    // Collect text and line breaks inside run
    let textContent = '';
    const tokenRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br(?:\s[^>]*)?\/>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tokenRegex.exec(rInner)) !== null) {
      if (tm[0].startsWith('<w:tab')) {
        textContent += '&nbsp;&nbsp;&nbsp;&nbsp;';
      } else if (tm[0].startsWith('<w:br')) {
        if (!/w:type="page"/i.test(tm[0])) textContent += '<br />';
      } else {
        textContent += escapeXml(decodeXmlEntities(tm[1]));
      }
    }
    if (!textContent) continue;

    let chunk = textContent;
    if (styles.length > 0) chunk = `<span style="${escapeXmlAttr(styles.join('; '))}">${chunk}</span>`;
    if (isStrike) chunk = `<s>${chunk}</s>`;
    if (isUnderline) chunk = `<u>${chunk}</u>`;
    if (isItalic) chunk = `<em>${chunk}</em>`;
    if (isBold) chunk = `<strong>${chunk}</strong>`;
    out += chunk;
  }

  return { html: out, hasPageBreak };
}

function parseDocxParagraph(
  pXml: string,
  numMap: Map<string, 'ul' | 'ol'>
): { html: string; listType?: 'ul' | 'ol'; isPageBreakOnly?: boolean } {
  const pPrMatch = pXml.match(/<w:pPr>([\s\S]*?)<\/w:pPr>/);
  const pPr = pPrMatch ? pPrMatch[1] : '';

  const styleMatch = pPr.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/i);
  const pStyle = styleMatch ? styleMatch[1] : '';
  const alignMatch = pPr.match(/<w:jc\b[^>]*w:val="(left|center|right|both|justify)"/i);
  const align = alignMatch ? (alignMatch[1] === 'both' ? 'justify' : alignMatch[1]) : '';
  const numIdMatch = pPr.match(/<w:numId\b[^>]*w:val="(\d+)"/i);
  const listType = numIdMatch ? numMap.get(numIdMatch[1]) || 'ul' : undefined;

  const { html: innerHtml, hasPageBreak } = parseDocxRunsToHtml(pXml);
  if (hasPageBreak && !innerHtml.trim()) {
    return { html: '<hr data-page-break="true" />', isPageBreakOnly: true };
  }

  let tag = 'p';
  if (/^Heading1$/i.test(pStyle) || /^Title$/i.test(pStyle)) tag = 'h1';
  else if (/^Heading2$/i.test(pStyle) || /^Subtitle$/i.test(pStyle)) tag = 'h2';
  else if (/^Heading3$/i.test(pStyle)) tag = 'h3';
  else if (/^Heading4$/i.test(pStyle)) tag = 'h4';

  const styleAttr = align ? ` style="text-align: ${align}"` : '';
  const breakSuffix = hasPageBreak ? '<hr data-page-break="true" />' : '';

  if (listType) {
    return {
      html: `<li${styleAttr}>${innerHtml || '&nbsp;'}</li>${breakSuffix}`,
      listType,
    };
  }
  return {
    html: `<${tag}${styleAttr}>${innerHtml || '<br />'}</${tag}>${breakSuffix}`,
  };
}

function parseDocxTable(tblXml: string, numMap: Map<string, 'ul' | 'ol'>): string {
  const rowsHtml: string[] = [];
  const trRegex = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g;
  let trMatch: RegExpExecArray | null;
  let rowIdx = 0;

  while ((trMatch = trRegex.exec(tblXml)) !== null) {
    const trInner = trMatch[1];
    const isHeaderRow = rowIdx === 0 && /<w:tblHeader\b/i.test(trInner);
    const cellsHtml: string[] = [];
    const tcRegex = /<w:tc(?:\s[^>]*)?>([\s\S]*?)<\/w:tc>/g;
    let tcMatch: RegExpExecArray | null;

    while ((tcMatch = tcRegex.exec(trInner)) !== null) {
      const tcInner = tcMatch[1];
      const tcPrMatch = tcInner.match(/<w:tcPr>([\s\S]*?)<\/w:tcPr>/);
      const tcPr = tcPrMatch ? tcPrMatch[1] : '';
      const spanMatch = tcPr.match(/<w:gridSpan\b[^>]*w:val="(\d+)"/i);
      const colSpanAttr = spanMatch && Number(spanMatch[1]) > 1 ? ` colspan="${spanMatch[1]}"` : '';
      const shdMatch = tcPr.match(/<w:shd\b[^>]*w:fill="([0-9a-fA-F]{6})"/i);
      const cellStyles = ['border: 1px solid #cbd5e1', 'padding: 6px 8px'];
      if (shdMatch && shdMatch[1].toUpperCase() !== 'FFFFFF' && shdMatch[1].toUpperCase() !== 'AUTO') {
        cellStyles.push(`background-color: #${shdMatch[1].toUpperCase()}`);
      }

      const cellParagraphs: string[] = [];
      const pRegex = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g;
      let pm: RegExpExecArray | null;
      while ((pm = pRegex.exec(tcInner)) !== null) {
        const parsedP = parseDocxParagraph(pm[1], numMap);
        cellParagraphs.push(parsedP.html);
      }

      const cellTag = isHeaderRow ? 'th' : 'td';
      cellsHtml.push(
        `<${cellTag}${colSpanAttr} style="${escapeXmlAttr(cellStyles.join('; '))}">${cellParagraphs.join('') || '&nbsp;'}</${cellTag}>`
      );
    }

    rowsHtml.push(`<tr>${cellsHtml.join('')}</tr>`);
    rowIdx++;
  }

  return `<table style="width: 100%; border-collapse: collapse; border: 1px solid #cbd5e1"><tbody>${rowsHtml.join('')}</tbody></table>`;
}

function extractLegacyDocParagraphs(buffer: Buffer): string[] {
  // Pure JS fallback for legacy binary .doc files: scans readable paragraphs
  const text = buffer.toString('latin1');
  const chunks = text
    .replace(/[^\x20-\x7E\r\n\t]+/g, '\n')
    .split(/\r?\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length >= 6 && /[a-zA-Z]{3,}/.test(line) && !/^(Root Entry|WordDocument|1Table|0Table|Data|Microsoft Office Word|Normal\.dotm|Times New Roman|Calibri|Cambria)/i.test(line));
  return chunks.slice(0, 200);
}

export async function parseWordBuffer(buffer: Buffer, fileExt: string): Promise<WordDocumentData> {
  const warnings: string[] = [];
  const lowerExt = fileExt.toLowerCase();
  const isZip =
    buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05);

  const defaultPageSetup: WordPageSetup = {
    orientation: 'portrait',
    marginTopMm: 20,
    marginRightMm: 20,
    marginBottomMm: 20,
    marginLeftMm: 20,
  };

  if (lowerExt === '.doc' && !isZip) {
    warnings.push(
      'Legacy binary .doc document detected. Readable text paragraphs were extracted. Saving will upgrade this document to modern .docx format while keeping the original .doc preserved as Version 1 in Version History.'
    );
    const paras = extractLegacyDocParagraphs(buffer);
    const html =
      paras.length > 0
        ? paras.map((p) => `<p>${escapeXml(p)}</p>`).join('')
        : '<p>Legacy .doc file opened. Add or edit text here and save to upgrade to .docx format.</p>';
    return {
      html: sanitizeWordHtml(html),
      headerText: '',
      footerText: '',
      pageSetup: defaultPageSetup,
      warnings,
      sourceFormat: '.doc',
    };
  }

  const zip = await JSZip.loadAsync(buffer);
  const entryNames = Object.keys(zip.files);
  if (entryNames.some((n) => /vbaproject\.bin$/i.test(n))) {
    warnings.push('VBA macros were detected in this Word document. Macros are never executed and will be stripped on save for security.');
  }
  if (entryNames.some((n) => /^word\/embeddings\//i.test(n))) {
    warnings.push('Embedded OLE objects were detected. Standard text, lists, headings, and tables are preserved; embedded objects may not be editable online.');
  }
  if (entryNames.some((n) => /^word\/charts\//i.test(n))) {
    warnings.push('Embedded charts/diagrams were detected and may be simplified if saved.');
  }

  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('Invalid .docx file: missing word/document.xml');
  }
  const docXml = await docFile.async('string');

  // Parse numbering definitions to distinguish <ul> vs <ol>
  const numMap = new Map<string, 'ul' | 'ol'>();
  const numFile = zip.file('word/numbering.xml');
  if (numFile) {
    const numXml = await numFile.async('string');
    const abstractFmt = new Map<string, 'ul' | 'ol'>();
    const absRegex = /<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>([\s\S]*?)<\/w:abstractNum>/g;
    let am: RegExpExecArray | null;
    while ((am = absRegex.exec(numXml)) !== null) {
      const fmtMatch = am[2].match(/<w:numFmt\b[^>]*w:val="([^"]+)"/i);
      const isBullet = !fmtMatch || fmtMatch[1].toLowerCase() === 'bullet';
      abstractFmt.set(am[1], isBullet ? 'ul' : 'ol');
    }
    const nRegex = /<w:num\b[^>]*w:numId="(\d+)"[^>]*>([\s\S]*?)<\/w:num>/g;
    let nm: RegExpExecArray | null;
    while ((nm = nRegex.exec(numXml)) !== null) {
      const absIdMatch = nm[2].match(/<w:abstractNumId\b[^>]*w:val="(\d+)"/i);
      if (absIdMatch && abstractFmt.has(absIdMatch[1])) {
        numMap.set(nm[1], abstractFmt.get(absIdMatch[1])!);
      }
    }
  }

  // Parse header & footer if present
  let headerText = '';
  const headerEntry = entryNames.find((n) => /^word\/header\d*\.xml$/i.test(n));
  if (headerEntry && zip.file(headerEntry)) {
    headerText = extractXmlText(await zip.file(headerEntry)!.async('string'));
  }
  let footerText = '';
  const footerEntry = entryNames.find((n) => /^word\/footer\d*\.xml$/i.test(n));
  if (footerEntry && zip.file(footerEntry)) {
    footerText = extractXmlText(await zip.file(footerEntry)!.async('string'));
  }

  // Extract page setup from sectPr
  const pageSetup: WordPageSetup = { ...defaultPageSetup };
  const sectMatch = docXml.match(/<w:sectPr\b[^>]*>([\s\S]*?)<\/w:sectPr>/);
  if (sectMatch) {
    if (/w:orient="landscape"/i.test(sectMatch[1])) pageSetup.orientation = 'landscape';
    const marMatch = sectMatch[1].match(/<w:pgMar\b([^>]*)\/>/i);
    if (marMatch) {
      const attrs = marMatch[1];
      const twipsToMm = (name: string, fallback: number) => {
        const m = attrs.match(new RegExp(`w:${name}="(\\d+)"`, 'i'));
        return m ? Math.max(5, Math.min(60, Math.round(Number(m[1]) / 56.7))) : fallback;
      };
      pageSetup.marginTopMm = twipsToMm('top', 20);
      pageSetup.marginRightMm = twipsToMm('right', 20);
      pageSetup.marginBottomMm = twipsToMm('bottom', 20);
      pageSetup.marginLeftMm = twipsToMm('left', 20);
    }
  }

  // Extract body blocks in document order (top-level <w:p> and <w:tbl>)
  const bodyMatch = docXml.match(/<w:body>([\s\S]*)<\/w:body>/);
  const bodyXml = bodyMatch ? bodyMatch[1] : docXml;

  const htmlBlocks: string[] = [];
  let openList: 'ul' | 'ol' | null = null;

  const closeListIfOpen = () => {
    if (openList) {
      htmlBlocks.push(`</${openList}>`);
      openList = null;
    }
  };

  // Tokenize top-level <w:p> and <w:tbl> (avoiding <w:p> nested inside <w:tbl>)
  let cursor = 0;
  while (cursor < bodyXml.length) {
    const nextP = bodyXml.indexOf('<w:p', cursor);
    const nextTbl = bodyXml.indexOf('<w:tbl', cursor);
    if (nextP === -1 && nextTbl === -1) break;

    if (nextTbl !== -1 && (nextP === -1 || nextTbl < nextP)) {
      const tblEnd = bodyXml.indexOf('</w:tbl>', nextTbl);
      if (tblEnd === -1) break;
      const tblChunk = bodyXml.slice(nextTbl, tblEnd + 8);
      closeListIfOpen();
      htmlBlocks.push(parseDocxTable(tblChunk, numMap));
      cursor = tblEnd + 8;
    } else {
      // Ensure this is <w:p> or <w:p ...> and not <w:pPr> or <w:pgSz>
      const afterTag = bodyXml[nextP + 4];
      if (afterTag !== '>' && afterTag !== ' ' && afterTag !== '/') {
        cursor = nextP + 4;
        continue;
      }
      const pEnd = bodyXml.indexOf('</w:p>', nextP);
      if (pEnd === -1) break;
      const pChunk = bodyXml.slice(nextP, pEnd + 6);
      const parsed = parseDocxParagraph(pChunk, numMap);
      if (parsed.listType) {
        if (openList !== parsed.listType) {
          closeListIfOpen();
          openList = parsed.listType;
          htmlBlocks.push(`<${openList}>`);
        }
        htmlBlocks.push(parsed.html);
      } else {
        closeListIfOpen();
        htmlBlocks.push(parsed.html);
      }
      cursor = pEnd + 6;
    }
  }
  closeListIfOpen();

  return {
    html: sanitizeWordHtml(htmlBlocks.join('\n') || '<p></p>'),
    headerText,
    footerText,
    pageSetup,
    warnings,
    sourceFormat: lowerExt === '.doc' ? '.doc' : '.docx',
  };
}

// ============================================================================
// HTML -> STANDARDS-COMPLIANT .DOCX GENERATOR
// ============================================================================

interface InlineFormatState {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  fontFamily?: string;
  fontSizePt?: number;
  colorHex?: string;
  highlight?: string;
}

function buildRunXml(text: string, fmt: InlineFormatState): string {
  if (!text) return '';
  const rPrParts: string[] = [];
  if (fmt.fontFamily) {
    const cleanFont = escapeXmlAttr(fmt.fontFamily.replace(/['"]/g, '').split(',')[0].trim());
    rPrParts.push(`<w:rFonts w:ascii="${cleanFont}" w:hAnsi="${cleanFont}" w:cs="${cleanFont}"/>`);
  }
  if (fmt.bold) rPrParts.push('<w:b/>');
  if (fmt.italic) rPrParts.push('<w:i/>');
  if (fmt.underline) rPrParts.push('<w:u w:val="single"/>');
  if (fmt.strike) rPrParts.push('<w:strike/>');
  if (fmt.colorHex) rPrParts.push(`<w:color w:val="${fmt.colorHex}"/>`);
  if (fmt.highlight) rPrParts.push(`<w:highlight w:val="${fmt.highlight}"/>`);
  if (fmt.fontSizePt && fmt.fontSizePt > 0) {
    const halfPts = Math.round(fmt.fontSizePt * 2);
    rPrParts.push(`<w:sz w:val="${halfPts}"/><w:szCs w:val="${halfPts}"/>`);
  }
  const rPr = rPrParts.length > 0 ? `<w:rPr>${rPrParts.join('')}</w:rPr>` : '';
  return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function parseInlineHtmlToRunsXml(html: string): string {
  const runs: string[] = [];
  const stack: InlineFormatState[] = [{}];
  const currentFmt = (): InlineFormatState => Object.assign({}, ...stack);

  const tokenRegex = /<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(html)) !== null) {
    if (m[4] !== undefined) {
      const decoded = decodeXmlEntities(m[4]);
      if (decoded.length > 0) {
        runs.push(buildRunXml(decoded, currentFmt()));
      }
      continue;
    }
    const isClose = Boolean(m[1]);
    const tag = m[2].toLowerCase();
    const attrs = m[3] || '';

    if (tag === 'br') {
      runs.push('<w:r><w:br/></w:r>');
      continue;
    }

    if (isClose) {
      if (stack.length > 1) stack.pop();
      continue;
    }

    const next: InlineFormatState = {};
    if (tag === 'strong' || tag === 'b') next.bold = true;
    if (tag === 'em' || tag === 'i') next.italic = true;
    if (tag === 'u') next.underline = true;
    if (tag === 's') next.strike = true;

    const styleMatch = attrs.match(/\bstyle\s*=\s*"([^"]*)"/i);
    if (styleMatch) {
      const styleStr = styleMatch[1];
      const ff = styleStr.match(/font-family\s*:\s*([^;]+)/i);
      if (ff) next.fontFamily = ff[1].trim();
      const fs = styleStr.match(/font-size\s*:\s*([0-9.]+)\s*(pt|px)?/i);
      if (fs) {
        const val = Number(fs[1]);
        next.fontSizePt = fs[2]?.toLowerCase() === 'px' ? Math.round(val * 0.75) : val;
      }
      const fw = styleStr.match(/font-weight\s*:\s*(bold|[6-9]00)/i);
      if (fw) next.bold = true;
      const fi = styleStr.match(/font-style\s*:\s*italic/i);
      if (fi) next.italic = true;
      const td = styleStr.match(/text-decoration\s*:\s*([^;]+)/i);
      if (td && /underline/i.test(td[1])) next.underline = true;
      const col = styleStr.match(/(?:^|;|\s)color\s*:\s*([^;]+)/i);
      if (col) {
        const hex = parseCssColorToHex6(col[1]);
        if (hex) next.colorHex = hex;
      }
      const bg = styleStr.match(/background-color\s*:\s*([^;]+)/i);
      if (bg) {
        const hl = cssColorToWordHighlight(bg[1]);
        if (hl) next.highlight = hl;
      }
    }
    stack.push(next);
  }

  return runs.join('');
}

function buildParagraphXml(innerHtml: string, opts: {
  styleId?: string;
  align?: string;
  numId?: number;
} = {}): string {
  const pPrParts: string[] = [];
  if (opts.styleId) pPrParts.push(`<w:pStyle w:val="${opts.styleId}"/>`);
  if (opts.numId) {
    pPrParts.push(`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${opts.numId}"/></w:numPr>`);
  }
  if (opts.align) {
    const jc = opts.align === 'justify' ? 'both' : opts.align;
    if (['left', 'center', 'right', 'both'].includes(jc)) {
      pPrParts.push(`<w:jc w:val="${jc}"/>`);
    }
  }
  const pPr = pPrParts.length > 0 ? `<w:pPr>${pPrParts.join('')}</w:pPr>` : '';
  const runs = parseInlineHtmlToRunsXml(innerHtml);
  return `<w:p>${pPr}${runs}</w:p>`;
}

function buildTableXmlFromHtml(tableInnerHtml: string): string {
  const rowsXml: string[] = [];
  const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let trm: RegExpExecArray | null;
  let rowIdx = 0;

  while ((trm = trRegex.exec(tableInnerHtml)) !== null) {
    const trInner = trm[1];
    const cellsXml: string[] = [];
    let isHeader = false;
    const cellRegex = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(trInner)) !== null) {
      const cellTag = cm[1].toLowerCase();
      if (cellTag === 'th') isHeader = true;
      const attrs = cm[2] || '';
      const cellContent = cm[3] || '';

      const tcPrParts: string[] = [];
      const colMatch = attrs.match(/\bcolspan\s*=\s*"(\d+)"/i);
      if (colMatch && Number(colMatch[1]) > 1) {
        tcPrParts.push(`<w:gridSpan w:val="${colMatch[1]}"/>`);
      }
      const bgMatch = attrs.match(/background-color\s*:\s*([^;"]+)/i);
      const bgHex = bgMatch ? parseCssColorToHex6(bgMatch[1]) : (cellTag === 'th' ? 'F1F5F9' : null);
      if (bgHex) {
        tcPrParts.push(`<w:shd w:val="clear" w:color="auto" w:fill="${bgHex}"/>`);
      }

      // Split nested <p> inside cell or wrap whole cell in single paragraph
      const pParts: string[] = [];
      const pMatchRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
      let pm: RegExpExecArray | null;
      while ((pm = pMatchRegex.exec(cellContent)) !== null) {
        pParts.push(buildParagraphXml(pm[1]));
      }
      const cellBody = pParts.length > 0 ? pParts.join('') : buildParagraphXml(cellContent);
      cellsXml.push(`<w:tc><w:tcPr>${tcPrParts.join('')}</w:tcPr>${cellBody}</w:tc>`);
    }
    if (cellsXml.length > 0) {
      const trPr = isHeader && rowIdx === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
      rowsXml.push(`<w:tr>${trPr}${cellsXml.join('')}</w:tr>`);
    }
    rowIdx++;
  }

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="0" w:type="auto"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:left w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:bottom w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:right w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>
      </w:tblBorders>
      <w:tblCellMar>
        <w:top w:w="80" w:type="dxa"/><w:left w:w="110" w:type="dxa"/>
        <w:bottom w:w="80" w:type="dxa"/><w:right w:w="110" w:type="dxa"/>
      </w:tblCellMar>
    </w:tblPr>
    ${rowsXml.join('')}
  </w:tbl>`;
}

export async function buildDocxBuffer(docData: WordDocumentData): Promise<Buffer> {
  const cleanHtml = sanitizeWordHtml(docData.html);
  const pageSetup: WordPageSetup = {
    orientation: docData.pageSetup?.orientation === 'landscape' ? 'landscape' : 'portrait',
    marginTopMm: Math.max(5, Math.min(60, Number(docData.pageSetup?.marginTopMm) || 20)),
    marginRightMm: Math.max(5, Math.min(60, Number(docData.pageSetup?.marginRightMm) || 20)),
    marginBottomMm: Math.max(5, Math.min(60, Number(docData.pageSetup?.marginBottomMm) || 20)),
    marginLeftMm: Math.max(5, Math.min(60, Number(docData.pageSetup?.marginLeftMm) || 20)),
  };

  const bodyBlocks: string[] = [];
  const blockRegex = /<(h[1-4]|p|div|ul|ol|table)\b([^>]*)>([\s\S]*?)<\/\1>|<hr\b([^>]*)\/?>/gi;
  let bm: RegExpExecArray | null;
  let matchedAny = false;

  while ((bm = blockRegex.exec(cleanHtml)) !== null) {
    matchedAny = true;
    if (bm[0].toLowerCase().startsWith('<hr')) {
      bodyBlocks.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      continue;
    }
    const tag = bm[1].toLowerCase();
    const attrs = bm[2] || '';
    const inner = bm[3] || '';
    const alignMatch = attrs.match(/text-align\s*:\s*(left|center|right|justify)/i);
    const align = alignMatch ? alignMatch[1].toLowerCase() : undefined;

    if (tag === 'h1') bodyBlocks.push(buildParagraphXml(inner, { styleId: 'Heading1', align }));
    else if (tag === 'h2') bodyBlocks.push(buildParagraphXml(inner, { styleId: 'Heading2', align }));
    else if (tag === 'h3') bodyBlocks.push(buildParagraphXml(inner, { styleId: 'Heading3', align }));
    else if (tag === 'h4') bodyBlocks.push(buildParagraphXml(inner, { styleId: 'Heading4', align }));
    else if (tag === 'p' || tag === 'div') bodyBlocks.push(buildParagraphXml(inner, { align }));
    else if (tag === 'ul' || tag === 'ol') {
      const numId = tag === 'ul' ? 1 : 2;
      const liRegex = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
      let lm: RegExpExecArray | null;
      while ((lm = liRegex.exec(inner)) !== null) {
        const liAlign = (lm[1] || '').match(/text-align\s*:\s*(left|center|right|justify)/i)?.[1];
        bodyBlocks.push(buildParagraphXml(lm[2], { numId, align: liAlign }));
      }
    } else if (tag === 'table') {
      bodyBlocks.push(buildTableXmlFromHtml(inner));
    }
  }

  if (!matchedAny) {
    bodyBlocks.push(buildParagraphXml(cleanHtml));
  }

  const mmToTwips = (mm: number) => Math.round(mm * 56.7);
  const pgW = pageSetup.orientation === 'landscape' ? 16838 : 11906;
  const pgH = pageSetup.orientation === 'landscape' ? 11906 : 16838;
  const orientAttr = pageSetup.orientation === 'landscape' ? ' w:orient="landscape"' : '';

  const headerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(docData.headerText || '')}</w:t></w:r></w:p>
</w:hdr>`;

  const footerXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:color w:val="64748B"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${escapeXml(docData.footerText || '')}</w:t></w:r></w:p>
</w:ftr>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyBlocks.join('\n    ')}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId2"/>
      <w:footerReference w:type="default" r:id="rId3"/>
      <w:pgSz w:w="${pgW}" w:h="${pgH}"${orientAttr}/>
      <w:pgMar w:top="${mmToTwips(pageSetup.marginTopMm)}" w:right="${mmToTwips(pageSetup.marginRightMm)}" w:bottom="${mmToTwips(pageSetup.marginBottomMm)}" w:left="${mmToTwips(pageSetup.marginLeftMm)}" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="0F172A"/><w:sz w:val="36"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="200" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1E293B"/><w:sz w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/><w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="120" w:after="60"/></w:pPr>
    <w:rPr><w:b/><w:i/><w:color w:val="475569"/><w:sz w:val="22"/></w:rPr>
  </w:style>
</w:styles>`;

  const numberingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('word/document.xml', documentXml);
  zip.file('word/styles.xml', stylesXml);
  zip.file('word/numbering.xml', numberingXml);
  zip.file('word/header1.xml', headerXml);
  zip.file('word/footer1.xml', footerXml);
  zip.file('word/_rels/document.xml.rels', docRelsXml);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function createBlankWordData(title = 'New Document'): WordDocumentData {
  return {
    html: `<h1>${escapeXml(title)}</h1><p>Start typing your document content here...</p>`,
    headerText: 'M/s Gulshan Kumar — Contract Management System',
    footerText: 'Confidential Internal Document',
    pageSetup: {
      orientation: 'portrait',
      marginTopMm: 20,
      marginRightMm: 20,
      marginBottomMm: 20,
      marginLeftMm: 20,
    },
    warnings: [],
    sourceFormat: '.docx',
  };
}
