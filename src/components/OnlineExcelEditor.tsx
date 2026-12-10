import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlertTriangle,
  Bold,
  CheckCircle2,
  ClipboardCopy,
  ClipboardPaste,
  Columns,
  Download,
  FileSpreadsheet,
  Filter,
  Grid,
  History,
  Italic,
  Loader2,
  Lock,
  Merge,
  Plus,
  Printer,
  Receipt,
  Redo2,
  RefreshCw,
  Rows,
  Save,
  SaveAll,
  Scissors,
  Search,
  SortAsc,
  SortDesc,
  Trash2,
  Underline,
  Undo2,
  UserCheck,
  X,
} from 'lucide-react';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { apiFetch, type AuthUser } from '../lib/api';
import { exportStructuredReport, TODAY_ISO } from '../lib/exportUtils';
import {
  colIndexToLetter,
  downloadOfficeVersion,
  formatCellAddress,
  formatCellDisplayValue,
  formatFileSize,
  parseCellAddress,
  shouldPreserveIdentifierAsText,
  type OfficeDocumentMeta,
  type OfficeFolder,
  type OfficeVersionRecord,
  type SaveStatusState,
  type SpreadsheetCell,
  type SpreadsheetCellStyle,
  type SpreadsheetSheet,
  type SpreadsheetWorkbookData,
} from '../lib/officeDocTypes';
import { InlineAlert, inputCls, Modal, primaryBtnCls, secondaryBtnCls } from './ui';

interface OnlineExcelEditorProps {
  user: AuthUser;
  docMeta: OfficeDocumentMeta;
  initialWorkbook: SpreadsheetWorkbookData;
  folders: OfficeFolder[];
  locations: Array<{ id: number; name: string }>;
  contracts: Array<{ id: number; location_id: number; work_order_number: string; client_name: string }>;
  onClose: () => void;
  onDocumentUpdated: (updated: OfficeDocumentMeta) => void;
  onOpenOtherDocument?: (docId: number) => void;
}

interface ConflictPayload {
  current_version: number;
  last_edited_by_name: string;
  last_edited_at: string;
  error: string;
}

interface ExpensePreviewRow {
  row_number: number;
  temp_id: string;
  expense_date: string;
  expense_month: string;
  category: string;
  vendor_name: string;
  description: string;
  amount: number;
  payment_mode: string;
  voucher_number: string;
  is_duplicate: boolean;
  duplicate_reason: string;
  selected?: boolean;
}

interface ExpenseColumnMap {
  dateCol: number;
  descCol: number;
  amtCol: number;
  catCol: number;
  vendorCol: number;
  modeCol: number;
  refCol: number;
}

interface DetectedExcelColumn {
  index: number;
  letter: string;
  header: string;
}

interface ExpensePreviewResult {
  document_version: number;
  sheet_names: string[];
  selected_sheet: string;
  detected_columns?: DetectedExcelColumn[];
  column_map?: ExpenseColumnMap;
  skipped_non_expense_count?: number;
  rows: ExpensePreviewRow[];
  invalid_rows: Array<{
    row_number: number;
    raw_date: string;
    raw_description: string;
    raw_amount: string;
    reason: string;
  }>;
  warnings: string[];
  month_summary: Array<{ month: string; count: number; total_amount: number }>;
}

interface WorkerMatchRow {
  row_number: number;
  excel_worker_id: string;
  excel_name: string;
  excel_mobile: string;
  excel_role: string;
  status: 'matched_id' | 'matched_name' | 'id_name_mismatch' | 'ambiguous' | 'unmatched';
  note: string;
  matched_worker: {
    id: number;
    staff_code: string;
    name: string;
    mobile: string;
    work_type: string;
    daily_wage: number;
    location_name: string;
    work_order_number: string;
  } | null;
}

interface WorkerMatchResponse {
  document_version: number;
  sheet_names: string[];
  selected_sheet: string;
  header_row: number;
  id_col: number;
  name_col: number;
  mobile_col: number;
  detected_columns: Array<{ index: number; header: string }>;
  summary: {
    total: number;
    matched_id: number;
    matched_name: number;
    id_name_mismatch: number;
    ambiguous: number;
    unmatched: number;
  };
  rows: WorkerMatchRow[];
}

const EXPENSE_CATEGORY_OPTIONS = [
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

function cloneWorkbook(wb: SpreadsheetWorkbookData): SpreadsheetWorkbookData {
  return JSON.parse(JSON.stringify(wb));
}

export function OnlineExcelEditor({
  user,
  docMeta: initialMeta,
  initialWorkbook,
  folders,
  locations,
  contracts,
  onClose,
  onDocumentUpdated,
  onOpenOtherDocument,
}: OnlineExcelEditorProps) {
  const [meta, setMeta] = useState<OfficeDocumentMeta>(initialMeta);
  const [workbook, setWorkbook] = useState<SpreadsheetWorkbookData>(() => cloneWorkbook(initialWorkbook));
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [selectedCell, setSelectedCell] = useState<{ row: number; col: number }>({ row: 1, col: 1 });
  const [selectionEnd, setSelectionEnd] = useState<{ row: number; col: number }>({ row: 1, col: 1 });
  const [editingInline, setEditingInline] = useState(false);
  const [formulaBarText, setFormulaBarText] = useState('');

  // Undo/redo history
  const [undoStack, setUndoStack] = useState<SpreadsheetWorkbookData[]>([]);
  const [redoStack, setRedoStack] = useState<SpreadsheetWorkbookData[]>([]);

  // Save state & autosave
  const [saveStatus, setSaveStatus] = useState<SaveStatusState>('saved');
  const [saveError, setSaveError] = useState('');
  const [lastSavedAt, setLastSavedAt] = useState<string>(initialMeta.last_edited_at || '');
  const [autosaveSec, setAutosaveSec] = useState<number>(0); // 0 = off, 30 or 60
  const [changeNote, setChangeNote] = useState('');
  const [conflict, setConflict] = useState<ConflictPayload | null>(null);

  // Search / Replace / Filter
  const [showFindBar, setShowFindBar] = useState(false);
  const [findText, setFindText] = useState('');
  const [replaceText, setReplaceText] = useState('');
  const [filterText, setFilterText] = useState('');
  const [filterCol, setFilterCol] = useState<number>(0); // 0 = all columns

  // Clipboard buffer
  const [clipboardCells, setClipboardCells] = useState<{
    rows: number;
    cols: number;
    data: Array<Array<SpreadsheetCell | null>>;
  } | null>(null);

  // Modals & drawers
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState(`${initialMeta.display_name} (Copy)`);
  const [saveAsFolderId, setSaveAsFolderId] = useState<number>(initialMeta.folder_id);
  const [saveAsSaving, setSaveAsSaving] = useState(false);

  const [versionsOpen, setVersionsOpen] = useState(false);
  const [versions, setVersions] = useState<OfficeVersionRecord[]>([]);
  const [loadingVersions, setLoadingVersions] = useState(false);
  const [previewVersion, setPreviewVersion] = useState<{
    version_number: number;
    workbook: SpreadsheetWorkbookData;
  } | null>(null);

  // Smart Site Expense Preview & Import modal (Selective Column & Row Picker)
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [expenseLoading, setExpenseLoading] = useState(false);
  const [expensePreview, setExpensePreview] = useState<ExpensePreviewResult | null>(null);
  const [expenseRows, setExpenseRows] = useState<ExpensePreviewRow[]>([]);
  const [expenseLocId, setExpenseLocId] = useState<number | ''>(initialMeta.location_id || '');
  const [expenseConId, setExpenseConId] = useState<number | ''>(initialMeta.contract_id || '');
  const [expenseImportResult, setExpenseImportResult] = useState<string>('');
  const [expenseImporting, setExpenseImporting] = useState(false);
  const [expenseError, setExpenseError] = useState('');
  const [expenseColMap, setExpenseColMap] = useState<ExpenseColumnMap | null>(null);
  const [showColMapper, setShowColMapper] = useState(false);
  const [expenseRowStart, setExpenseRowStart] = useState<string>('');
  const [expenseRowEnd, setExpenseRowEnd] = useState<string>('');
  const [onlyDebitExpenses, setOnlyDebitExpenses] = useState<boolean>(true);
  const [expenseSearch, setExpenseSearch] = useState<string>('');
  const [expenseCatFilter, setExpenseCatFilter] = useState<string>('');
  const [expenseMonthFilter, setExpenseMonthFilter] = useState<string>('');

  // Worker ID & Validated Name Matcher modal
  const [workerMatchOpen, setWorkerMatchOpen] = useState(false);
  const [workerMatchLoading, setWorkerMatchLoading] = useState(false);
  const [workerMatchError, setWorkerMatchError] = useState('');
  const [workerMatchResult, setWorkerMatchResult] = useState<WorkerMatchResponse | null>(null);
  const [workerMatchNotice, setWorkerMatchNotice] = useState('');

  // Sheet rename inline state
  const [renamingSheetIdx, setRenamingSheetIdx] = useState<number | null>(null);
  const [renamingSheetName, setRenamingSheetName] = useState('');

  const canEdit = meta.can_edit !== false;
  const activeSheet: SpreadsheetSheet = workbook.sheets[activeSheetIdx] || workbook.sheets[0];

  const activeAddr = formatCellAddress(selectedCell.row, selectedCell.col);
  const activeCellObj = activeSheet?.cells[activeAddr];

  useEffect(() => {
    if (!activeCellObj) {
      setFormulaBarText('');
    } else if (activeCellObj.formula) {
      setFormulaBarText(`=${activeCellObj.formula}`);
    } else {
      setFormulaBarText(activeCellObj.value !== null && activeCellObj.value !== undefined ? String(activeCellObj.value) : '');
    }
  }, [activeAddr, activeSheetIdx, activeCellObj]);

  const commitWorkbookChange = useCallback(
    (updater: (draft: SpreadsheetWorkbookData) => SpreadsheetWorkbookData) => {
      if (!canEdit) return;
      setWorkbook((prev) => {
        setUndoStack((u) => [...u.slice(-39), cloneWorkbook(prev)]);
        setRedoStack([]);
        return updater(cloneWorkbook(prev));
      });
      setSaveStatus('unsaved');
      setSaveError('');
    },
    [canEdit]
  );

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, cloneWorkbook(workbook)]);
    setUndoStack((u) => u.slice(0, -1));
    setWorkbook(prev);
    setSaveStatus('unsaved');
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, cloneWorkbook(workbook)]);
    setRedoStack((r) => r.slice(0, -1));
    setWorkbook(next);
    setSaveStatus('unsaved');
  };

  // Selection rectangle helper
  const selBounds = useMemo(() => {
    return {
      r1: Math.min(selectedCell.row, selectionEnd.row),
      r2: Math.max(selectedCell.row, selectionEnd.row),
      c1: Math.min(selectedCell.col, selectionEnd.col),
      c2: Math.max(selectedCell.col, selectionEnd.col),
    };
  }, [selectedCell, selectionEnd]);

  // Parse merge map for rendering spans
  const mergeInfo = useMemo(() => {
    const anchors = new Map<string, { rowSpan: number; colSpan: number; range: string }>();
    const covered = new Set<string>();
    for (const m of activeSheet?.merges || []) {
      const [startStr, endStr] = m.split(':');
      const s = parseCellAddress(startStr);
      const e = parseCellAddress(endStr);
      if (!s || !e) continue;
      const r1 = Math.min(s.row, e.row);
      const r2 = Math.max(s.row, e.row);
      const c1 = Math.min(s.col, e.col);
      const c2 = Math.max(s.col, e.col);
      anchors.set(formatCellAddress(r1, c1), { rowSpan: r2 - r1 + 1, colSpan: c2 - c1 + 1, range: m });
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          if (r === r1 && c === c1) continue;
          covered.add(formatCellAddress(r, c));
        }
      }
    }
    return { anchors, covered };
  }, [activeSheet?.merges]);

  const applyCellInput = (row: number, col: number, rawInput: string) => {
    const addr = formatCellAddress(row, col);
    commitWorkbookChange((draft) => {
      const sheet = draft.sheets[activeSheetIdx];
      const existing = sheet.cells[addr] || { value: null };
      const existingFmt = existing.style?.numFmt;

      if (rawInput === '') {
        if (existing.style && Object.keys(existing.style).length > 0) {
          sheet.cells[addr] = { value: null, dataType: 'text', style: existing.style };
        } else {
          delete sheet.cells[addr];
        }
        return draft;
      }

      if (rawInput.startsWith('=') && rawInput.length > 1) {
        sheet.cells[addr] = {
          ...existing,
          formula: rawInput.slice(1).trim(),
          value: '',
          dataType: 'formula',
        };
      } else if (shouldPreserveIdentifierAsText(rawInput, existingFmt)) {
        sheet.cells[addr] = {
          ...existing,
          formula: undefined,
          value: rawInput,
          dataType: 'text',
          style: { ...(existing.style || {}), numFmt: '@' },
        };
      } else if (/^-?\d+(\.\d+)?$/.test(rawInput.trim()) && existingFmt !== '@') {
        sheet.cells[addr] = {
          ...existing,
          formula: undefined,
          value: Number(rawInput.trim()),
          dataType: 'number',
        };
      } else {
        sheet.cells[addr] = {
          ...existing,
          formula: undefined,
          value: rawInput,
          dataType: /^\d{4}-\d{2}-\d{2}$/.test(rawInput.trim()) ? 'date' : 'text',
        };
      }
      return draft;
    });
  };

  const applyStyleToSelection = (patch: Partial<SpreadsheetCellStyle>) => {
    commitWorkbookChange((draft) => {
      const sheet = draft.sheets[activeSheetIdx];
      for (let r = selBounds.r1; r <= selBounds.r2; r++) {
        for (let c = selBounds.c1; c <= selBounds.c2; c++) {
          const addr = formatCellAddress(r, c);
          const cur = sheet.cells[addr] || { value: null, dataType: 'text' as const };
          const nextStyle: SpreadsheetCellStyle = { ...(cur.style || {}), ...patch };
          const nextCell: SpreadsheetCell = { ...cur, style: nextStyle };
          if (patch.numFmt === '@' && cur.value !== null && cur.value !== undefined) {
            nextCell.value = String(cur.value);
            nextCell.dataType = 'text';
          }
          sheet.cells[addr] = nextCell;
        }
      }
      return draft;
    });
  };

  // Row & Column Operations
  const shiftCellsForRowInsert = (sheet: SpreadsheetSheet, atRow: number, delta: 1 | -1) => {
    const nextCells: Record<string, SpreadsheetCell> = {};
    for (const [addr, cell] of Object.entries(sheet.cells)) {
      const p = parseCellAddress(addr);
      if (!p) continue;
      if (delta === -1 && p.row === atRow) continue;
      const newRow = p.row >= atRow ? p.row + delta : p.row;
      if (newRow >= 1) nextCells[formatCellAddress(newRow, p.col)] = cell;
    }
    sheet.cells = nextCells;
    sheet.rows = Math.max(10, sheet.rows + delta);
    sheet.merges = [];
  };

  const shiftCellsForColInsert = (sheet: SpreadsheetSheet, atCol: number, delta: 1 | -1) => {
    const nextCells: Record<string, SpreadsheetCell> = {};
    for (const [addr, cell] of Object.entries(sheet.cells)) {
      const p = parseCellAddress(addr);
      if (!p) continue;
      if (delta === -1 && p.col === atCol) continue;
      const newCol = p.col >= atCol ? p.col + delta : p.col;
      if (newCol >= 1) nextCells[formatCellAddress(p.row, newCol)] = cell;
    }
    sheet.cells = nextCells;
    sheet.cols = Math.max(5, sheet.cols + delta);
    sheet.merges = [];
  };

  const swapRows = (rA: number, rB: number) => {
    if (rA < 1 || rB < 1 || rA > activeSheet.rows || rB > activeSheet.rows) return;
    commitWorkbookChange((draft) => {
      const s = draft.sheets[activeSheetIdx];
      for (let c = 1; c <= s.cols; c++) {
        const aKey = formatCellAddress(rA, c);
        const bKey = formatCellAddress(rB, c);
        const tmp = s.cells[aKey];
        if (s.cells[bKey]) s.cells[aKey] = s.cells[bKey];
        else delete s.cells[aKey];
        if (tmp) s.cells[bKey] = tmp;
        else delete s.cells[bKey];
      }
      return draft;
    });
    setSelectedCell({ row: rB, col: selectedCell.col });
    setSelectionEnd({ row: rB, col: selectedCell.col });
  };

  const swapCols = (cA: number, cB: number) => {
    if (cA < 1 || cB < 1 || cA > activeSheet.cols || cB > activeSheet.cols) return;
    commitWorkbookChange((draft) => {
      const s = draft.sheets[activeSheetIdx];
      for (let r = 1; r <= s.rows; r++) {
        const aKey = formatCellAddress(r, cA);
        const bKey = formatCellAddress(r, cB);
        const tmp = s.cells[aKey];
        if (s.cells[bKey]) s.cells[aKey] = s.cells[bKey];
        else delete s.cells[aKey];
        if (tmp) s.cells[bKey] = tmp;
        else delete s.cells[bKey];
      }
      return draft;
    });
    setSelectedCell({ row: selectedCell.row, col: cB });
    setSelectionEnd({ row: selectedCell.row, col: cB });
  };

  // Copy, Cut, Paste, Fill Down
  const handleCopy = (cut = false) => {
    const data: Array<Array<SpreadsheetCell | null>> = [];
    const tsvLines: string[] = [];
    for (let r = selBounds.r1; r <= selBounds.r2; r++) {
      const rowArr: Array<SpreadsheetCell | null> = [];
      const tsvRow: string[] = [];
      for (let c = selBounds.c1; c <= selBounds.c2; c++) {
        const cell = activeSheet.cells[formatCellAddress(r, c)] || null;
        rowArr.push(cell ? JSON.parse(JSON.stringify(cell)) : null);
        tsvRow.push(formatCellDisplayValue(cell || undefined, activeSheet, workbook.sheets));
      }
      data.push(rowArr);
      tsvLines.push(tsvRow.join('\t'));
    }
    setClipboardCells({ rows: data.length, cols: data[0]?.length || 1, data });
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(tsvLines.join('\n')).catch(() => {});
    }
    if (cut) {
      commitWorkbookChange((draft) => {
        const s = draft.sheets[activeSheetIdx];
        for (let r = selBounds.r1; r <= selBounds.r2; r++) {
          for (let c = selBounds.c1; c <= selBounds.c2; c++) {
            delete s.cells[formatCellAddress(r, c)];
          }
        }
        return draft;
      });
    }
  };

  const handlePaste = async () => {
    if (!canEdit) return;
    if (clipboardCells) {
      commitWorkbookChange((draft) => {
        const s = draft.sheets[activeSheetIdx];
        clipboardCells.data.forEach((rowArr, dr) => {
          rowArr.forEach((cell, dc) => {
            const addr = formatCellAddress(selectedCell.row + dr, selectedCell.col + dc);
            if (cell) s.cells[addr] = JSON.parse(JSON.stringify(cell));
            else delete s.cells[addr];
          });
        });
        return draft;
      });
      return;
    }
    if (navigator.clipboard?.readText) {
      try {
        const txt = await navigator.clipboard.readText();
        if (!txt) return;
        const lines = txt.split(/\r?\n/);
        commitWorkbookChange((draft) => {
          const s = draft.sheets[activeSheetIdx];
          lines.forEach((line, dr) => {
            line.split('\t').forEach((val, dc) => {
              const addr = formatCellAddress(selectedCell.row + dr, selectedCell.col + dc);
              if (val === '') return;
              if (shouldPreserveIdentifierAsText(val)) {
                s.cells[addr] = { value: val, dataType: 'text', style: { numFmt: '@' } };
              } else if (/^-?\d+(\.\d+)?$/.test(val.trim())) {
                s.cells[addr] = { value: Number(val.trim()), dataType: 'number' };
              } else {
                s.cells[addr] = { value: val, dataType: 'text' };
              }
            });
          });
          return draft;
        });
      } catch {
        // Clipboard API blocked in sandboxed iframe; internal clipboard still works
      }
    }
  };

  const handleFillDown = () => {
    if (selBounds.r2 <= selBounds.r1) return;
    commitWorkbookChange((draft) => {
      const s = draft.sheets[activeSheetIdx];
      for (let c = selBounds.c1; c <= selBounds.c2; c++) {
        const src = s.cells[formatCellAddress(selBounds.r1, c)];
        for (let r = selBounds.r1 + 1; r <= selBounds.r2; r++) {
          const addr = formatCellAddress(r, c);
          if (src) s.cells[addr] = JSON.parse(JSON.stringify(src));
          else delete s.cells[addr];
        }
      }
      return draft;
    });
  };

  const handleToggleMerge = () => {
    const targetRange = `${formatCellAddress(selBounds.r1, selBounds.c1)}:${formatCellAddress(selBounds.r2, selBounds.c2)}`;
    commitWorkbookChange((draft) => {
      const s = draft.sheets[activeSheetIdx];
      const existingIdx = s.merges.findIndex((m) => m === targetRange || m.startsWith(`${formatCellAddress(selBounds.r1, selBounds.c1)}:`));
      if (existingIdx !== -1) {
        s.merges.splice(existingIdx, 1);
      } else if (selBounds.r2 > selBounds.r1 || selBounds.c2 > selBounds.c1) {
        s.merges.push(targetRange);
      }
      return draft;
    });
  };

  const handleSortByColumn = (dir: 'asc' | 'desc') => {
    const col = selectedCell.col;
    commitWorkbookChange((draft) => {
      const s = draft.sheets[activeSheetIdx];
      // Preserve row 1 as header, sort populated rows 2..N
      const populatedRows: number[] = [];
      for (let r = 2; r <= s.rows; r++) {
        let hasAny = false;
        for (let c = 1; c <= s.cols; c++) {
          if (s.cells[formatCellAddress(r, c)]) {
            hasAny = true;
            break;
          }
        }
        if (hasAny) populatedRows.push(r);
      }
      const extracted = populatedRows.map((r) => {
        const rowCells: Record<number, SpreadsheetCell> = {};
        for (let c = 1; c <= s.cols; c++) {
          const cell = s.cells[formatCellAddress(r, c)];
          if (cell) rowCells[c] = cell;
        }
        const sortCell = rowCells[col];
        const sortVal = formatCellDisplayValue(sortCell, s, draft.sheets);
        return { rowCells, sortVal };
      });
      extracted.sort((a, b) => {
        const na = Number(a.sortVal.replace(/[^0-9.-]/g, ''));
        const nb = Number(b.sortVal.replace(/[^0-9.-]/g, ''));
        if (a.sortVal !== '' && b.sortVal !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
          return dir === 'asc' ? na - nb : nb - na;
        }
        return dir === 'asc' ? a.sortVal.localeCompare(b.sortVal) : b.sortVal.localeCompare(a.sortVal);
      });
      // Clear old rows 2..max and rewrite sorted
      for (const r of populatedRows) {
        for (let c = 1; c <= s.cols; c++) delete s.cells[formatCellAddress(r, c)];
      }
      extracted.forEach((item, idx) => {
        const targetRow = idx + 2;
        for (const [cStr, cell] of Object.entries(item.rowCells)) {
          s.cells[formatCellAddress(targetRow, Number(cStr))] = cell;
        }
      });
      return draft;
    });
  };

  const handleFindReplaceAll = () => {
    if (!findText) return;
    commitWorkbookChange((draft) => {
      const s = draft.sheets[activeSheetIdx];
      const needle = findText.toLowerCase();
      for (const cell of Object.values(s.cells)) {
        if (cell.formula) continue;
        if (typeof cell.value === 'string' && cell.value.toLowerCase().includes(needle)) {
          const re = new RegExp(findText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
          cell.value = cell.value.replace(re, replaceText);
        }
      }
      return draft;
    });
  };

  // Worksheet management
  const handleAddSheet = () => {
    commitWorkbookChange((draft) => {
      const num = draft.sheets.length + 1;
      draft.sheets.push({
        name: `Sheet${num}`,
        rows: 35,
        cols: 12,
        cells: {},
        colWidths: {},
        rowHeights: {},
        merges: [],
        freeze: { row: 0, col: 0 },
      });
      return draft;
    });
    setActiveSheetIdx(workbook.sheets.length);
  };

  const handleDeleteSheet = (idx: number) => {
    if (workbook.sheets.length <= 1) return;
    commitWorkbookChange((draft) => {
      draft.sheets.splice(idx, 1);
      return draft;
    });
    setActiveSheetIdx((cur) => Math.max(0, Math.min(cur, workbook.sheets.length - 2)));
  };

  const handleMoveSheet = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= workbook.sheets.length) return;
    commitWorkbookChange((draft) => {
      const [moved] = draft.sheets.splice(idx, 1);
      draft.sheets.splice(target, 0, moved);
      return draft;
    });
    setActiveSheetIdx(target);
  };

  // Persistent Save
  const performSave = useCallback(
    async (opts: { forceOverwrite?: boolean; note?: string } = {}): Promise<boolean> => {
      if (!canEdit) return false;
      setSaveStatus('saving');
      setSaveError('');
      try {
        const res = await apiFetch<{
          ok: boolean;
          document: OfficeDocumentMeta;
          version_number: number;
          saved_at: string;
        }>(`/api/office-docs/${meta.id}/save`, {
          method: 'PUT',
          body: JSON.stringify({
            workbook,
            expected_version: meta.current_version,
            force_overwrite: Boolean(opts.forceOverwrite),
            change_note: opts.note ?? changeNote,
          }),
        });
        setMeta((prev) => ({
          ...prev,
          ...res.document,
          current_version: res.version_number,
          last_edited_at: res.saved_at,
        }));
        setLastSavedAt(res.saved_at);
        setSaveStatus('saved');
        setChangeNote('');
        setConflict(null);
        onDocumentUpdated({ ...meta, ...res.document, current_version: res.version_number });
        return true;
      } catch (err: unknown) {
        setSaveStatus('failed');
        const e = err as Error & { status?: number; payload?: ConflictPayload };
        if (e.status === 409 || String(e.message || '').includes('Version')) {
          setConflict({
            current_version: e.payload?.current_version || meta.current_version + 1,
            last_edited_by_name: e.payload?.last_edited_by_name || 'another user',
            last_edited_at: e.payload?.last_edited_at || '',
            error: e.message || 'Document was modified by another session.',
          });
        } else {
          setSaveError(e.message || 'Save failed. Your unsaved edits remain safely in the editor — please retry.');
        }
        return false;
      }
    },
    [canEdit, meta, workbook, changeNote, onDocumentUpdated]
  );

  // Optional configurable autosave
  const saveRef = useRef(performSave);
  saveRef.current = performSave;
  useEffect(() => {
    if (!autosaveSec || saveStatus !== 'unsaved' || conflict) return;
    const timer = window.setTimeout(() => {
      void saveRef.current({ note: 'Autosaved online' });
    }, autosaveSec * 1000);
    return () => window.clearTimeout(timer);
  }, [autosaveSec, saveStatus, conflict, workbook]);

  // Ctrl+S shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void performSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [performSave]);

  const handleReloadLatest = async () => {
    const opened = await apiFetch<{ document: OfficeDocumentMeta; workbook: SpreadsheetWorkbookData }>(
      `/api/office-docs/${meta.id}/open`
    );
    setMeta(opened.document);
    setWorkbook(cloneWorkbook(opened.workbook));
    setSaveStatus('saved');
    setConflict(null);
    setSaveError('');
    setUndoStack([]);
    setRedoStack([]);
  };

  const handleSaveAs = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveAsSaving(true);
    try {
      const res = await apiFetch<{ document: OfficeDocumentMeta }>(`/api/office-docs/${meta.id}/save-as`, {
        method: 'POST',
        body: JSON.stringify({
          display_name: saveAsName,
          folder_id: saveAsFolderId,
          workbook,
        }),
      });
      setSaveAsOpen(false);
      if (onOpenOtherDocument && res.document?.id) {
        onOpenOtherDocument(res.document.id);
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Save As failed');
    } finally {
      setSaveAsSaving(false);
    }
  };

  // Version History
  const loadVersions = async () => {
    setVersionsOpen(true);
    setLoadingVersions(true);
    try {
      const res = await apiFetch<{ versions: OfficeVersionRecord[] }>(`/api/office-docs/${meta.id}/versions`);
      setVersions(res.versions || []);
    } finally {
      setLoadingVersions(false);
    }
  };

  const handlePreviewVersion = async (vNum: number) => {
    const res = await apiFetch<{ workbook: SpreadsheetWorkbookData }>(
      `/api/office-docs/${meta.id}/versions/${vNum}/preview`
    );
    setPreviewVersion({ version_number: vNum, workbook: res.workbook });
  };

  const handleRestoreVersion = async (vNum: number) => {
    await apiFetch(`/api/office-docs/${meta.id}/versions/${vNum}/restore`, { method: 'POST' });
    await handleReloadLatest();
    await loadVersions();
  };

  // Export PDF
  const handleExportPdf = () => {
    const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
    doc.setFontSize(13);
    doc.text(`${meta.display_name} — ${activeSheet.name} (v${meta.current_version})`, 32, 34);
    doc.setFontSize(9);
    doc.setTextColor(100);
    doc.text(`M/s Gulshan Kumar Contract Management System • Exported ${new Date().toLocaleString()}`, 32, 48);

    // Find active bounding box
    let maxR = 1;
    let maxC = 1;
    for (const addr of Object.keys(activeSheet.cells)) {
      const p = parseCellAddress(addr);
      if (p) {
        if (p.row > maxR) maxR = p.row;
        if (p.col > maxC) maxC = p.col;
      }
    }
    const headRow: string[] = [];
    for (let c = 1; c <= maxC; c++) {
      headRow.push(formatCellDisplayValue(activeSheet.cells[formatCellAddress(1, c)], activeSheet, workbook.sheets) || colIndexToLetter(c));
    }
    const bodyRows: string[][] = [];
    for (let r = 2; r <= maxR; r++) {
      const rowArr: string[] = [];
      let anyVal = false;
      for (let c = 1; c <= maxC; c++) {
        const val = formatCellDisplayValue(activeSheet.cells[formatCellAddress(r, c)], activeSheet, workbook.sheets);
        if (val) anyVal = true;
        rowArr.push(val);
      }
      if (anyVal) bodyRows.push(rowArr);
    }

    autoTable(doc, {
      startY: 58,
      head: [headRow],
      body: bodyRows,
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [30, 58, 95] },
    });
    doc.save(`${meta.display_name}_${activeSheet.name}_v${meta.current_version}.pdf`);
  };

  // Smart Site Expense Preview & Explicit Import (supports selective column mapping & row range)
  const openExpensePreviewModal = async (opts?: {
    sheetName?: string;
    columnMap?: ExpenseColumnMap | null;
    rowStart?: string;
    rowEnd?: string;
    onlyDebit?: boolean;
    resetFilters?: boolean;
  }) => {
    setExpenseError('');
    setExpenseImportResult('');
    if (saveStatus === 'unsaved') {
      const savedOk = await performSave({ note: 'Saved before Site Expense import preview' });
      if (!savedOk) return;
    }
    const targetSheet = opts?.sheetName ?? expensePreview?.selected_sheet ?? activeSheet.name;
    const nextRowStart = opts?.rowStart !== undefined ? opts.rowStart : opts?.resetFilters ? '' : expenseRowStart;
    const nextRowEnd = opts?.rowEnd !== undefined ? opts.rowEnd : opts?.resetFilters ? '' : expenseRowEnd;
    const nextOnlyDebit = opts?.onlyDebit !== undefined ? opts.onlyDebit : onlyDebitExpenses;
    const nextColMap = opts?.columnMap !== undefined ? opts.columnMap : opts?.resetFilters ? null : expenseColMap;

    if (opts?.resetFilters) {
      setExpenseRowStart('');
      setExpenseRowEnd('');
      setExpenseColMap(null);
      setExpenseSearch('');
      setExpenseCatFilter('');
      setExpenseMonthFilter('');
    }

    setExpenseModalOpen(true);
    setExpenseLoading(true);
    try {
      const payload: Record<string, unknown> = {
        location_id: expenseLocId || null,
        sheet_name: targetSheet,
        only_debit_expenses: nextOnlyDebit,
      };
      if (nextColMap) payload.column_map = nextColMap;
      if (nextRowStart.trim() && Number(nextRowStart) > 0) payload.row_start = Number(nextRowStart);
      if (nextRowEnd.trim() && Number(nextRowEnd) > 0) payload.row_end = Number(nextRowEnd);

      const res = await apiFetch<ExpensePreviewResult>(`/api/office-docs/${meta.id}/expense-preview`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setExpensePreview(res);
      if (res.column_map) setExpenseColMap(res.column_map);
      setExpenseRows(res.rows.map((r) => ({ ...r, selected: !r.is_duplicate })));
    } catch (err: unknown) {
      setExpenseError(err instanceof Error ? err.message : 'Failed to preview expenses from workbook');
    } finally {
      setExpenseLoading(false);
    }
  };

  const filteredExpenseRows = useMemo(() => {
    const q = expenseSearch.trim().toLowerCase();
    return expenseRows.filter((r) => {
      if (expenseCatFilter && r.category !== expenseCatFilter) return false;
      if (expenseMonthFilter && r.expense_month !== expenseMonthFilter) return false;
      if (q) {
        const hay = `${r.description} ${r.vendor_name} ${r.category} ${r.voucher_number} ${r.expense_date} ${r.amount}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [expenseRows, expenseSearch, expenseCatFilter, expenseMonthFilter]);

  const expenseMonthsList = useMemo(
    () => Array.from(new Set(expenseRows.map((r) => r.expense_month).filter(Boolean))).sort(),
    [expenseRows]
  );

  const updateExpenseRowById = (tempId: string, patch: Partial<ExpensePreviewRow>) => {
    setExpenseRows((prev) => prev.map((item) => (item.temp_id === tempId ? { ...item, ...patch } : item)));
  };

  const handleConfirmExpenseImport = async () => {
    const selected = expenseRows.filter((r) => r.selected);
    if (selected.length === 0) {
      setExpenseError('Select at least one valid row to import.');
      return;
    }
    setExpenseImporting(true);
    setExpenseError('');
    try {
      const res = await apiFetch<{
        ok: boolean;
        inserted: number;
        skippedDuplicates: number;
        status: string;
      }>(`/api/office-docs/${meta.id}/expense-import`, {
        method: 'POST',
        body: JSON.stringify({
          confirm_import: true,
          location_id: expenseLocId || null,
          contract_id: expenseConId || null,
          rows: selected,
        }),
      });
      setExpenseImportResult(
        `Imported ${res.inserted} expense(s) into Site Expenses as ${res.status}${res.skippedDuplicates ? ` (${res.skippedDuplicates} duplicate(s) skipped)` : ''}.`
      );
      setMeta((prev) => ({
        ...prev,
        last_expense_import_at: new Date().toISOString(),
        last_expense_import_version: prev.current_version,
        last_expense_import_count: (prev.last_expense_import_count || 0) + res.inserted,
      }));
    } catch (err: unknown) {
      setExpenseError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setExpenseImporting(false);
    }
  };

  // Filtered rows list
  const visibleRowNumbers = useMemo(() => {
    const needle = filterText.trim().toLowerCase();
    const out: number[] = [];
    for (let r = 1; r <= activeSheet.rows; r++) {
      if (!needle || r === 1) {
        out.push(r);
        continue;
      }
      let match = false;
      const startC = filterCol > 0 ? filterCol : 1;
      const endC = filterCol > 0 ? filterCol : activeSheet.cols;
      for (let c = startC; c <= endC; c++) {
        const txt = formatCellDisplayValue(activeSheet.cells[formatCellAddress(r, c)], activeSheet, workbook.sheets).toLowerCase();
        if (txt.includes(needle)) {
          match = true;
          break;
        }
      }
      if (match) out.push(r);
    }
    return out;
  }, [activeSheet, filterText, filterCol, workbook.sheets]);

  // Column drag resize
  const startColResize = (colIdx: number, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = activeSheet.colWidths[colIdx] || 115;
    const onMove = (me: MouseEvent) => {
      const nextW = Math.max(54, Math.min(480, startW + (me.clientX - startX)));
      setWorkbook((prev) => {
        const next = cloneWorkbook(prev);
        next.sheets[activeSheetIdx].colWidths[colIdx] = nextW;
        return next;
      });
      setSaveStatus('unsaved');
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const activeStyle = activeCellObj?.style || {};

  return (
    <div className="flex flex-col h-[calc(100vh-110px)] min-h-[640px] bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
      {/* Top Header & Save Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 bg-slate-900 text-white border-b border-slate-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (saveStatus === 'unsaved' && !window.confirm('You have unsaved changes. Leave without saving?')) return;
              onClose();
            }}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            title="Back to Document Library"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <FileSpreadsheet className="w-5 h-5 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm truncate">{meta.display_name}{meta.file_ext}</span>
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 font-mono">
                v{meta.current_version}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {meta.folder_name || 'Document Library'} • {meta.category}
              {lastSavedAt ? ` • Last saved ${lastSavedAt}` : ''}
            </div>
          </div>
        </div>

        {/* Save status + Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Explicit Save State Indicator */}
          <div className="flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-md bg-slate-800 border border-slate-700">
            {saveStatus === 'saving' && (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                <span className="text-sky-300 font-medium">Saving...</span>
              </>
            )}
            {saveStatus === 'saved' && (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span className="text-emerald-300 font-medium">Saved (v{meta.current_version})</span>
              </>
            )}
            {saveStatus === 'unsaved' && (
              <>
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                <span className="text-amber-300 font-medium">Unsaved Changes</span>
              </>
            )}
            {saveStatus === 'failed' && (
              <>
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                <span className="text-rose-300 font-medium">Save Failed</span>
                <button
                  type="button"
                  onClick={() => void performSave()}
                  className="ml-1 underline text-white hover:text-amber-200"
                >
                  Retry
                </button>
              </>
            )}
          </div>

          <select
            value={autosaveSec}
            onChange={(e) => setAutosaveSec(Number(e.target.value))}
            className="text-xs bg-slate-800 text-slate-200 border border-slate-700 rounded-md px-2 py-1"
            title="Autosave interval"
          >
            <option value={0}>Autosave: Off</option>
            <option value={30}>Autosave: 30s</option>
            <option value={60}>Autosave: 60s</option>
          </select>

          {canEdit && (
            <>
              <button
                type="button"
                onClick={() => void performSave()}
                disabled={saveStatus === 'saving'}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" /> Save
              </button>
              <button
                type="button"
                onClick={() => {
                  setSaveAsName(`${meta.display_name} (Copy)`);
                  setSaveAsOpen(true);
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
              >
                <SaveAll className="w-3.5 h-3.5" /> Save As
              </button>
            </>
          )}

          <button
            type="button"
            onClick={async () => {
              setWorkerMatchOpen(true);
              setWorkerMatchLoading(true);
              setWorkerMatchError('');
              setWorkerMatchNotice('');
              try {
                if (saveStatus === 'unsaved' && canEdit) {
                  await performSave();
                }
                const res = await apiFetch<WorkerMatchResponse>(`/api/office-docs/${meta.id}/match-workers`, {
                  method: 'POST',
                  body: { sheet_name: activeSheet.name },
                });
                setWorkerMatchResult(res);
              } catch (err: unknown) {
                setWorkerMatchError(err instanceof Error ? err.message : 'Failed to match workers');
              } finally {
                setWorkerMatchLoading(false);
              }
            }}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-semibold"
            title="Match Excel rows against existing GK CMS Worker IDs and validated names"
          >
            <UserCheck className="w-3.5 h-3.5" /> Match Workers
          </button>

          <button
            type="button"
            onClick={() => void openExpensePreviewModal({ sheetName: activeSheet.name, resetFilters: true })}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold"
            title="Pick only needed Excel rows & columns and import into Smart Site Expenses"
          >
            <Receipt className="w-3.5 h-3.5" /> Import to Site Expenses
          </button>

          <button
            type="button"
            onClick={() => void loadVersions()}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
          >
            <History className="w-3.5 h-3.5" /> History
          </button>

          <button
            type="button"
            onClick={() => void downloadOfficeVersion(meta.id, meta.current_version, `${meta.display_name}${meta.file_ext}`)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
            title="Download saved .xlsx"
          >
            <Download className="w-3.5 h-3.5" /> .xlsx
          </button>

          <button
            type="button"
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium"
            title="Export active sheet as PDF"
          >
            <Printer className="w-3.5 h-3.5" /> PDF
          </button>
        </div>
      </div>

      {/* Compatibility Warnings & Save Error Banner */}
      {(workbook.warnings.length > 0 || saveError) && (
        <div className="px-3 py-2 bg-amber-50 border-b border-amber-200 space-y-1">
          {saveError && (
            <div className="flex items-center justify-between gap-2 text-xs text-rose-700 font-medium">
              <span>{saveError}</span>
              <button
                type="button"
                onClick={() => void performSave()}
                className="px-2 py-0.5 rounded bg-rose-600 text-white text-xs"
              >
                Retry Save
              </button>
            </div>
          )}
          {workbook.warnings.map((w, i) => (
            <div key={i} className="flex items-start gap-2 text-xs text-amber-900">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {/* Formatting & Structure Ribbon Toolbar */}
      <div className="flex flex-wrap items-center gap-1 px-2.5 py-1.5 bg-slate-50 border-b border-slate-200 text-xs">
        {/* Undo / Redo */}
        <button type="button" onClick={handleUndo} disabled={undoStack.length === 0} className="p-1.5 rounded hover:bg-slate-200 disabled:opacity-40" title="Undo">
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={handleRedo} disabled={redoStack.length === 0} className="p-1.5 rounded hover:bg-slate-200 disabled:opacity-40" title="Redo">
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <span className="h-4 w-px bg-slate-300 mx-1" />

        {/* Clipboard & Fill */}
        <button type="button" onClick={() => handleCopy(false)} className="p-1.5 rounded hover:bg-slate-200" title="Copy">
          <ClipboardCopy className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => handleCopy(true)} className="p-1.5 rounded hover:bg-slate-200" title="Cut">
          <Scissors className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => void handlePaste()} className="p-1.5 rounded hover:bg-slate-200" title="Paste">
          <ClipboardPaste className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={handleFillDown} className="px-2 py-1 rounded hover:bg-slate-200 font-medium text-slate-700" title="Fill Down Selection">
          Fill ↓
        </button>
        <span className="h-4 w-px bg-slate-300 mx-1" />

        {/* Font Family & Size */}
        <select
          value={activeStyle.fontFamily || 'Calibri'}
          onChange={(e) => applyStyleToSelection({ fontFamily: e.target.value })}
          className="h-7 px-1.5 border border-slate-300 rounded bg-white text-xs"
        >
          <option value="Calibri">Calibri</option>
          <option value="Arial">Arial</option>
          <option value="Segoe UI">Segoe UI</option>
          <option value="Times New Roman">Times New Roman</option>
          <option value="Courier New">Courier New</option>
        </select>
        <select
          value={activeStyle.fontSize || 11}
          onChange={(e) => applyStyleToSelection({ fontSize: Number(e.target.value) })}
          className="h-7 px-1 border border-slate-300 rounded bg-white text-xs w-14"
        >
          {[9, 10, 11, 12, 14, 16, 18, 20].map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>

        {/* Bold / Italic / Underline */}
        <button
          type="button"
          onClick={() => applyStyleToSelection({ bold: !activeStyle.bold })}
          className={`p-1.5 rounded ${activeStyle.bold ? 'bg-slate-800 text-white' : 'hover:bg-slate-200'}`}
          title="Bold"
        >
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => applyStyleToSelection({ italic: !activeStyle.italic })}
          className={`p-1.5 rounded ${activeStyle.italic ? 'bg-slate-800 text-white' : 'hover:bg-slate-200'}`}
          title="Italic"
        >
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => applyStyleToSelection({ underline: !activeStyle.underline })}
          className={`p-1.5 rounded ${activeStyle.underline ? 'bg-slate-800 text-white' : 'hover:bg-slate-200'}`}
          title="Underline"
        >
          <Underline className="w-3.5 h-3.5" />
        </button>

        {/* Text & Fill Colors */}
        <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-200 cursor-pointer" title="Text Color">
          <span className="font-bold">A</span>
          <input
            type="color"
            value={activeStyle.color || '#0F172A'}
            onChange={(e) => applyStyleToSelection({ color: e.target.value })}
            className="w-4 h-4 p-0 border-0 cursor-pointer"
          />
        </label>
        <label className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-slate-200 cursor-pointer" title="Cell Background Fill">
          <span className="text-[11px]">Fill</span>
          <input
            type="color"
            value={activeStyle.bgColor || '#FFFFFF'}
            onChange={(e) => applyStyleToSelection({ bgColor: e.target.value === '#ffffff' ? undefined : e.target.value })}
            className="w-4 h-4 p-0 border-0 cursor-pointer"
          />
        </label>

        {/* Alignment & Border & Merge */}
        <button type="button" onClick={() => applyStyleToSelection({ align: 'left' })} className={`p-1.5 rounded ${activeStyle.align === 'left' ? 'bg-slate-200' : 'hover:bg-slate-200'}`} title="Align Left">
          <AlignLeft className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => applyStyleToSelection({ align: 'center' })} className={`p-1.5 rounded ${activeStyle.align === 'center' ? 'bg-slate-200' : 'hover:bg-slate-200'}`} title="Align Center">
          <AlignCenter className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => applyStyleToSelection({ align: 'right' })} className={`p-1.5 rounded ${activeStyle.align === 'right' ? 'bg-slate-200' : 'hover:bg-slate-200'}`} title="Align Right">
          <AlignRight className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => applyStyleToSelection({ border: !activeStyle.border })} className={`p-1.5 rounded ${activeStyle.border ? 'bg-slate-800 text-white' : 'hover:bg-slate-200'}`} title="Toggle Borders">
          <Grid className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={handleToggleMerge} className="p-1.5 rounded hover:bg-slate-200" title="Merge / Unmerge Selection">
          <Merge className="w-3.5 h-3.5" />
        </button>
        <span className="h-4 w-px bg-slate-300 mx-1" />

        {/* Number Format (including Text Lock for Aadhaar/PAN/Bank/UAN) */}
        <select
          value={activeStyle.numFmt || 'General'}
          onChange={(e) => applyStyleToSelection({ numFmt: e.target.value === 'General' ? undefined : e.target.value })}
          className="h-7 px-1.5 border border-slate-300 rounded bg-white text-xs"
          title="Number Format (Use Text @ to lock Aadhaar/Bank/UAN leading zeros)"
        >
          <option value="General">General</option>
          <option value="@">@ Text Lock (ID/Bank/UAN)</option>
          <option value="#,##0.00">Number (1,234.56)</option>
          <option value="₹#,##0.00">Currency (₹1,234.56)</option>
          <option value="0.0%">Percent (0.0%)</option>
          <option value="yyyy-mm-dd">Date (YYYY-MM-DD)</option>
        </select>

        <span className="h-4 w-px bg-slate-300 mx-1" />

        {/* Row / Col Add, Delete, Reorder */}
        <button
          type="button"
          onClick={() => commitWorkbookChange((d) => { shiftCellsForRowInsert(d.sheets[activeSheetIdx], selectedCell.row + 1, 1); return d; })}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded hover:bg-slate-200"
          title="Insert Row Below"
        >
          <Rows className="w-3.5 h-3.5" /> +Row
        </button>
        <button
          type="button"
          onClick={() => commitWorkbookChange((d) => { shiftCellsForRowInsert(d.sheets[activeSheetIdx], selectedCell.row, -1); return d; })}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded hover:bg-rose-100 text-rose-700"
          title="Delete Current Row"
        >
          -Row
        </button>
        <button type="button" onClick={() => swapRows(selectedCell.row, selectedCell.row - 1)} className="p-1 rounded hover:bg-slate-200" title="Move Row Up">
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => swapRows(selectedCell.row, selectedCell.row + 1)} className="p-1 rounded hover:bg-slate-200" title="Move Row Down">
          <ArrowDown className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => commitWorkbookChange((d) => { shiftCellsForColInsert(d.sheets[activeSheetIdx], selectedCell.col + 1, 1); return d; })}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded hover:bg-slate-200"
          title="Insert Column Right"
        >
          <Columns className="w-3.5 h-3.5" /> +Col
        </button>
        <button
          type="button"
          onClick={() => commitWorkbookChange((d) => { shiftCellsForColInsert(d.sheets[activeSheetIdx], selectedCell.col, -1); return d; })}
          className="inline-flex items-center gap-1 px-1.5 py-1 rounded hover:bg-rose-100 text-rose-700"
          title="Delete Current Column"
        >
          -Col
        </button>
        <button type="button" onClick={() => swapCols(selectedCell.col, selectedCell.col - 1)} className="p-1 rounded hover:bg-slate-200" title="Move Column Left">
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => swapCols(selectedCell.col, selectedCell.col + 1)} className="p-1 rounded hover:bg-slate-200" title="Move Column Right">
          <ArrowRight className="w-3.5 h-3.5" />
        </button>

        <span className="h-4 w-px bg-slate-300 mx-1" />

        {/* Freeze, Sort, Find */}
        <button
          type="button"
          onClick={() =>
            commitWorkbookChange((d) => {
              const cur = d.sheets[activeSheetIdx].freeze;
              d.sheets[activeSheetIdx].freeze = cur.row > 0 ? { row: 0, col: 0 } : { row: 1, col: 0 };
              return d;
            })
          }
          className={`inline-flex items-center gap-1 px-2 py-1 rounded ${activeSheet.freeze.row > 0 ? 'bg-sky-100 text-sky-900 font-semibold' : 'hover:bg-slate-200'}`}
          title="Freeze / Unfreeze Top Row"
        >
          <Lock className="w-3 h-3" /> {activeSheet.freeze.row > 0 ? 'Frozen Row 1' : 'Freeze Row 1'}
        </button>
        <button type="button" onClick={() => handleSortByColumn('asc')} className="p-1.5 rounded hover:bg-slate-200" title="Sort Column A-Z">
          <SortAsc className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => handleSortByColumn('desc')} className="p-1.5 rounded hover:bg-slate-200" title="Sort Column Z-A">
          <SortDesc className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setShowFindBar((v) => !v)}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded ${showFindBar ? 'bg-slate-800 text-white' : 'hover:bg-slate-200'}`}
        >
          <Search className="w-3 h-3" /> Find / Filter
        </button>
      </div>

      {/* Optional Find / Replace / Filter Bar */}
      {showFindBar && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-1.5 bg-sky-50 border-b border-sky-200 text-xs">
          <input
            type="text"
            value={findText}
            onChange={(e) => setFindText(e.target.value)}
            placeholder="Find text..."
            className="px-2 py-1 border border-slate-300 rounded bg-white w-36"
          />
          <input
            type="text"
            value={replaceText}
            onChange={(e) => setReplaceText(e.target.value)}
            placeholder="Replace with..."
            className="px-2 py-1 border border-slate-300 rounded bg-white w-36"
          />
          <button type="button" onClick={handleFindReplaceAll} className="px-2.5 py-1 rounded bg-slate-800 text-white font-medium">
            Replace All
          </button>
          <span className="h-4 w-px bg-sky-300 mx-1" />
          <Filter className="w-3.5 h-3.5 text-sky-700" />
          <select
            value={filterCol}
            onChange={(e) => setFilterCol(Number(e.target.value))}
            className="px-1.5 py-1 border border-slate-300 rounded bg-white"
          >
            <option value={0}>Filter All Columns</option>
            {Array.from({ length: activeSheet.cols }, (_, i) => i + 1).map((c) => (
              <option key={c} value={c}>Col {colIndexToLetter(c)}</option>
            ))}
          </select>
          <input
            type="text"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter rows containing..."
            className="px-2 py-1 border border-slate-300 rounded bg-white w-44"
          />
          {filterText && (
            <button type="button" onClick={() => setFilterText('')} className="text-sky-700 underline">
              Clear Filter
            </button>
          )}
        </div>
      )}

      {/* Formula Bar */}
      <div className="flex items-center gap-2 px-2.5 py-1.5 bg-white border-b border-slate-200 text-xs">
        <div className="w-16 text-center font-mono font-semibold text-slate-700 bg-slate-100 border border-slate-300 rounded py-1">
          {activeAddr}
        </div>
        <span className="font-serif italic font-bold text-slate-400 select-none">fx</span>
        <input
          type="text"
          value={formulaBarText}
          disabled={!canEdit}
          onChange={(e) => setFormulaBarText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              applyCellInput(selectedCell.row, selectedCell.col, formulaBarText);
              setSelectedCell((p) => ({ row: Math.min(activeSheet.rows, p.row + 1), col: p.col }));
              setSelectionEnd((p) => ({ row: Math.min(activeSheet.rows, p.row + 1), col: p.col }));
            }
          }}
          onBlur={() => {
            const currentVal = activeCellObj?.formula
              ? `=${activeCellObj.formula}`
              : activeCellObj?.value !== null && activeCellObj?.value !== undefined
              ? String(activeCellObj.value)
              : '';
            if (formulaBarText !== currentVal) {
              applyCellInput(selectedCell.row, selectedCell.col, formulaBarText);
            }
          }}
          placeholder="Enter value or formula e.g. =SUM(E2:E20), =AVERAGE(E2:E20), =IF(E2>1000,100,0)"
          className="flex-1 px-2 py-1 border border-slate-300 rounded font-mono text-xs focus:outline-none focus:border-sky-500"
        />
        <input
          type="text"
          value={changeNote}
          onChange={(e) => setChangeNote(e.target.value)}
          placeholder="Optional version note..."
          className="hidden md:block w-48 px-2 py-1 border border-slate-200 rounded text-xs"
        />
      </div>

      {/* Main Scrollable Spreadsheet Grid */}
      <div className="flex-1 overflow-auto bg-slate-100 relative select-none">
        <table className="border-collapse bg-white text-xs" style={{ tableLayout: 'fixed' }}>
          <thead className="sticky top-0 z-20 bg-slate-100">
            <tr>
              <th className="w-11 min-w-[44px] border border-slate-300 bg-slate-200 text-slate-500 font-semibold text-center sticky left-0 z-30">
                #
              </th>
              {Array.from({ length: activeSheet.cols }, (_, idx) => idx + 1).map((c) => {
                const w = activeSheet.colWidths[c] || 115;
                const isColSel = c >= selBounds.c1 && c <= selBounds.c2;
                return (
                  <th
                    key={c}
                    style={{ width: w, minWidth: w }}
                    className={`relative border border-slate-300 font-semibold text-center py-1 ${
                      isColSel ? 'bg-sky-100 text-sky-900' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {colIndexToLetter(c)}
                    <span
                      onMouseDown={(e) => startColResize(c, e)}
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-col-resize hover:bg-sky-500"
                    />
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRowNumbers.map((r) => {
              const rowH = activeSheet.rowHeights[r] || 26;
              const isFrozenRow = activeSheet.freeze.row > 0 && r <= activeSheet.freeze.row;
              const isRowSel = r >= selBounds.r1 && r <= selBounds.r2;
              return (
                <tr key={r} style={{ height: rowH }}>
                  <td
                    className={`border border-slate-300 text-center font-mono text-[11px] sticky left-0 z-10 ${
                      isRowSel ? 'bg-sky-100 text-sky-900 font-bold' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    {r}
                  </td>
                  {Array.from({ length: activeSheet.cols }, (_, idx) => idx + 1).map((c) => {
                    const addr = formatCellAddress(r, c);
                    if (mergeInfo.covered.has(addr)) return null;
                    const mergeSpan = mergeInfo.anchors.get(addr);
                    const cell = activeSheet.cells[addr];
                    const st = cell?.style || {};
                    const isPrimary = selectedCell.row === r && selectedCell.col === c;
                    const inRange = r >= selBounds.r1 && r <= selBounds.r2 && c >= selBounds.c1 && c <= selBounds.c2;
                    const displayTxt = formatCellDisplayValue(cell, activeSheet, workbook.sheets);
                    const isSearchMatch = Boolean(findText && displayTxt.toLowerCase().includes(findText.toLowerCase()));

                    return (
                      <td
                        key={addr}
                        rowSpan={mergeSpan?.rowSpan}
                        colSpan={mergeSpan?.colSpan}
                        onClick={(e) => {
                          if (e.shiftKey) {
                            setSelectionEnd({ row: r, col: c });
                          } else {
                            setSelectedCell({ row: r, col: c });
                            setSelectionEnd({ row: r, col: c });
                          }
                          setEditingInline(false);
                        }}
                        onDoubleClick={() => {
                          if (!canEdit) return;
                          setSelectedCell({ row: r, col: c });
                          setSelectionEnd({ row: r, col: c });
                          setEditingInline(true);
                        }}
                        style={{
                          fontFamily: st.fontFamily || undefined,
                          fontSize: st.fontSize ? `${st.fontSize}px` : undefined,
                          fontWeight: st.bold ? 700 : undefined,
                          fontStyle: st.italic ? 'italic' : undefined,
                          textDecoration: st.underline ? 'underline' : undefined,
                          color: st.color || undefined,
                          backgroundColor: isSearchMatch
                            ? '#FEF08A'
                            : st.bgColor || (isFrozenRow ? '#F8FAFC' : undefined),
                          textAlign: st.align || (cell?.dataType === 'number' ? 'right' : 'left'),
                          border: st.border ? '1px solid #64748B' : '1px solid #E2E8F0',
                        }}
                        className={`px-1.5 py-0.5 truncate max-w-0 cursor-cell ${
                          isPrimary
                            ? 'outline outline-2 outline-sky-600 -outline-offset-2 z-10 relative'
                            : inRange
                            ? 'bg-sky-50/70'
                            : ''
                        } ${isFrozenRow ? 'sticky top-[27px] z-10 shadow-[0_1px_0_#94a3b8]' : ''}`}
                      >
                        {isPrimary && editingInline ? (
                          <input
                            autoFocus
                            type="text"
                            value={formulaBarText}
                            onChange={(e) => setFormulaBarText(e.target.value)}
                            onBlur={() => {
                              applyCellInput(r, c, formulaBarText);
                              setEditingInline(false);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                applyCellInput(r, c, formulaBarText);
                                setEditingInline(false);
                                setSelectedCell({ row: Math.min(activeSheet.rows, r + 1), col: c });
                                setSelectionEnd({ row: Math.min(activeSheet.rows, r + 1), col: c });
                              } else if (e.key === 'Tab') {
                                e.preventDefault();
                                applyCellInput(r, c, formulaBarText);
                                setEditingInline(false);
                                setSelectedCell({ row: r, col: Math.min(activeSheet.cols, c + 1) });
                                setSelectionEnd({ row: r, col: Math.min(activeSheet.cols, c + 1) });
                              } else if (e.key === 'Escape') {
                                setEditingInline(false);
                              }
                            }}
                            className="w-full h-full bg-white text-slate-900 font-mono text-xs outline-none"
                          />
                        ) : (
                          displayTxt
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Worksheet Tabs Bar */}
      <div className="flex items-center gap-1 px-2 py-1.5 bg-slate-100 border-t border-slate-200 overflow-x-auto">
        {workbook.sheets.map((s, idx) => (
          <div
            key={`${s.name}-${idx}`}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium border cursor-pointer ${
              idx === activeSheetIdx
                ? 'bg-white border-sky-500 text-sky-900 shadow-xs'
                : 'bg-slate-200/70 border-transparent text-slate-600 hover:bg-slate-200'
            }`}
            onClick={() => {
              setActiveSheetIdx(idx);
              setSelectedCell({ row: 1, col: 1 });
              setSelectionEnd({ row: 1, col: 1 });
            }}
            onDoubleClick={() => {
              if (!canEdit) return;
              setRenamingSheetIdx(idx);
              setRenamingSheetName(s.name);
            }}
          >
            {renamingSheetIdx === idx ? (
              <input
                autoFocus
                value={renamingSheetName}
                onChange={(e) => setRenamingSheetName(e.target.value)}
                onBlur={() => {
                  const clean = renamingSheetName.trim();
                  if (clean) {
                    commitWorkbookChange((d) => {
                      d.sheets[idx].name = clean.slice(0, 31);
                      return d;
                    });
                  }
                  setRenamingSheetIdx(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
                className="w-24 px-1 py-0 bg-white border border-sky-400 rounded text-xs"
              />
            ) : (
              <span>{s.name}</span>
            )}
            {canEdit && idx === activeSheetIdx && workbook.sheets.length > 1 && (
              <div className="inline-flex items-center gap-0.5 ml-1">
                <button type="button" onClick={(e) => { e.stopPropagation(); handleMoveSheet(idx, -1); }} className="hover:text-sky-700" title="Move Sheet Left">
                  ‹
                </button>
                <button type="button" onClick={(e) => { e.stopPropagation(); handleMoveSheet(idx, 1); }} className="hover:text-sky-700" title="Move Sheet Right">
                  ›
                </button>
                <button type="button" onClick={(e) => { e.stopPropagation(); handleDeleteSheet(idx); }} className="hover:text-rose-600 ml-0.5" title="Delete Sheet">
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        ))}
        {canEdit && (
          <button
            type="button"
            onClick={handleAddSheet}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 hover:bg-slate-200"
            title="Add New Worksheet"
          >
            <Plus className="w-3.5 h-3.5" /> Add Sheet
          </button>
        )}
      </div>

      {/* Conflict Resolution Modal (HTTP 409) */}
      <Modal open={Boolean(conflict)} onClose={() => setConflict(null)} title="Version Conflict Detected">
        {conflict && (
          <div className="space-y-4">
            <InlineAlert type="error" message={conflict.error} />
            <p className="text-sm text-slate-600">
              No edits have been lost. Choose how you want to resolve this conflict safely:
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => void handleReloadLatest()} className={secondaryBtnCls}>
                <RefreshCw className="w-4 h-4" /> Reload Latest (v{conflict.current_version})
              </button>
              <button
                type="button"
                onClick={() => void performSave({ forceOverwrite: true, note: `Resolved conflict over v${conflict.current_version}` })}
                className={primaryBtnCls}
              >
                <Save className="w-4 h-4" /> Save My Edits as v{conflict.current_version + 1}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Save As Modal */}
      <Modal open={saveAsOpen} onClose={() => setSaveAsOpen(false)} title="Save As New Excel Document">
        <form onSubmit={handleSaveAs} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">New Document Name</label>
            <input required value={saveAsName} onChange={(e) => setSaveAsName(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Target Folder</label>
            <select
              value={saveAsFolderId}
              onChange={(e) => setSaveAsFolderId(Number(e.target.value))}
              className={inputCls}
            >
              {folders.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setSaveAsOpen(false)} className={secondaryBtnCls}>Cancel</button>
            <button type="submit" disabled={saveAsSaving} className={primaryBtnCls}>
              {saveAsSaving ? 'Saving...' : 'Save Copy'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Version History Modal */}
      <Modal open={versionsOpen} onClose={() => { setVersionsOpen(false); setPreviewVersion(null); }} title={`Version History — ${meta.display_name}`} maxWidth="max-w-3xl">
        <div className="space-y-4">
          {loadingVersions ? (
            <div className="py-8 text-center text-sm text-slate-500">Loading version history...</div>
          ) : (
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg max-h-72 overflow-y-auto">
              {versions.map((v) => (
                <div key={v.id} className="p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="flex items-center gap-2 font-semibold text-slate-900">
                      <span>Version {v.version_number}</span>
                      {v.version_number === meta.current_version && (
                        <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">Current</span>
                      )}
                      <span className="text-slate-400 font-normal">{formatFileSize(v.size_bytes)}</span>
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      {v.created_by_name || 'System'} • {v.created_at}
                      {v.change_note ? ` — ${v.change_note}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button type="button" onClick={() => void handlePreviewVersion(v.version_number)} className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100">
                      Preview
                    </button>
                    <button
                      type="button"
                      onClick={() => void downloadOfficeVersion(meta.id, v.version_number, `${meta.display_name}_v${v.version_number}${v.file_ext}`)}
                      className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100"
                    >
                      Download
                    </button>
                    {canEdit && v.version_number !== meta.current_version && (
                      <button
                        type="button"
                        onClick={() => void handleRestoreVersion(v.version_number)}
                        className="px-2 py-1 rounded bg-sky-600 text-white hover:bg-sky-500"
                      >
                        Restore as Latest
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {previewVersion && (
            <div className="border border-sky-200 bg-sky-50/50 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-sky-900">
                <span>Read-Only Preview: Version {previewVersion.version_number} ({previewVersion.workbook.sheets[0]?.name})</span>
                <button type="button" onClick={() => setPreviewVersion(null)} className="text-slate-500 hover:text-slate-800">Close Preview</button>
              </div>
              <div className="max-h-56 overflow-auto bg-white border border-slate-200 rounded">
                <table className="w-full text-xs border-collapse">
                  <tbody>
                    {Array.from({ length: Math.min(15, previewVersion.workbook.sheets[0]?.rows || 10) }, (_, r) => r + 1).map((r) => (
                      <tr key={r}>
                        {Array.from({ length: Math.min(8, previewVersion.workbook.sheets[0]?.cols || 6) }, (_, c) => c + 1).map((c) => (
                          <td key={c} className="border border-slate-200 px-2 py-1 truncate max-w-[140px]">
                            {formatCellDisplayValue(
                              previewVersion.workbook.sheets[0]?.cells[formatCellAddress(r, c)],
                              previewVersion.workbook.sheets[0],
                              previewVersion.workbook.sheets
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* Smart Site Expense Import Preview Modal (Selective Column & Row Picker) */}
      <Modal
        open={expenseModalOpen}
        onClose={() => setExpenseModalOpen(false)}
        title="Selective Import to Site Expenses (Pick Only Needed Data)"
        maxWidth="max-w-5xl"
      >
        <div className="space-y-3">
          <p className="text-xs text-slate-600">
            Choose only the columns and rows you want to take from this Excel sheet for Site Expenses. Unchecked rows, extra columns, Credit/Receipt rows, and Total/Balance rows will be ignored.
          </p>

          {expenseError && <InlineAlert type="error" message={expenseError} />}
          {expenseImportResult && <InlineAlert type="success" message={expenseImportResult} />}

          {/* Target Sheet, Site & Work Order */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Worksheet</label>
              <select
                value={expensePreview?.selected_sheet || activeSheet.name}
                onChange={(e) => void openExpensePreviewModal({ sheetName: e.target.value, resetFilters: true })}
                className={inputCls}
              >
                {(expensePreview?.sheet_names || workbook.sheets.map((s) => s.name)).map((sn) => (
                  <option key={sn} value={sn}>{sn}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Site / Location</label>
              <select
                value={expenseLocId}
                onChange={(e) => setExpenseLocId(e.target.value ? Number(e.target.value) : '')}
                className={inputCls}
              >
                <option value="">-- Select Site --</option>
                {locations.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Work Order {user.role === 'manager' ? '(Required)' : '(Optional)'}
              </label>
              <select
                value={expenseConId}
                onChange={(e) => setExpenseConId(e.target.value ? Number(e.target.value) : '')}
                className={inputCls}
              >
                <option value="">-- Select Work Order --</option>
                {contracts.map((c) => (
                  <option key={c.id} value={c.id}>{c.work_order_number} ({c.client_name})</option>
                ))}
              </select>
            </div>
          </div>

          {/* Selective Row Range + Column Picker Toggle */}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-slate-700">Excel Row Range:</span>
                <input
                  type="number"
                  min={1}
                  placeholder="From row"
                  value={expenseRowStart}
                  onChange={(e) => setExpenseRowStart(e.target.value)}
                  className="w-24 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="number"
                  min={1}
                  placeholder="To row"
                  value={expenseRowEnd}
                  onChange={(e) => setExpenseRowEnd(e.target.value)}
                  className="w-24 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                />
                <button
                  type="button"
                  onClick={() => void openExpensePreviewModal({ rowStart: expenseRowStart, rowEnd: expenseRowEnd })}
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-white text-xs font-medium"
                >
                  Apply Range
                </button>
                {selBounds.r2 >= selBounds.r1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const s = String(selBounds.r1);
                      const e = String(selBounds.r2);
                      setExpenseRowStart(s);
                      setExpenseRowEnd(e);
                      void openExpensePreviewModal({ rowStart: s, rowEnd: e });
                    }}
                    className="px-2.5 py-1 rounded border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-900 text-xs font-medium"
                    title="Load only the rows currently highlighted in the Excel grid"
                  >
                    Use Highlighted Rows (R{selBounds.r1}–R{selBounds.r2})
                  </button>
                )}
                {(expenseRowStart || expenseRowEnd) && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpenseRowStart('');
                      setExpenseRowEnd('');
                      void openExpensePreviewModal({ rowStart: '', rowEnd: '' });
                    }}
                    className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs"
                  >
                    All Rows
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5 text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlyDebitExpenses}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setOnlyDebitExpenses(val);
                      void openExpensePreviewModal({ onlyDebit: val });
                    }}
                  />
                  <span>Skip Credit / Balance Rows</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowColMapper((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded border text-xs font-medium ${
                    showColMapper
                      ? 'border-amber-400 bg-amber-50 text-amber-900'
                      : 'border-slate-300 bg-white hover:bg-slate-100 text-slate-700'
                  }`}
                >
                  <Columns className="w-3.5 h-3.5" />
                  {showColMapper ? 'Hide Column Mapping' : 'Choose Excel Columns (Ignore Extra Columns)'}
                </button>
              </div>
            </div>

            {showColMapper && expenseColMap && expensePreview?.detected_columns && expensePreview.detected_columns.length > 0 && (
              <div className="pt-2.5 border-t border-slate-200 space-y-2">
                <div className="text-[11px] text-slate-600">
                  Map only the Excel columns you need for Site Expenses. Set any optional field to <strong>Ignore / Skip</strong> to exclude that column.
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                  {(
                    [
                      { key: 'dateCol', label: 'Date *', optional: false },
                      { key: 'descCol', label: 'Description *', optional: false },
                      { key: 'amtCol', label: 'Amount (Debit) *', optional: false },
                      { key: 'catCol', label: 'Category', optional: true, skipLabel: 'Auto-detect' },
                      { key: 'vendorCol', label: 'Vendor / Party', optional: true, skipLabel: 'Ignore / Skip' },
                      { key: 'modeCol', label: 'Payment Mode', optional: true, skipLabel: 'Default (Bank)' },
                      { key: 'refCol', label: 'Voucher / Ref', optional: true, skipLabel: 'Ignore / Skip' },
                    ] as Array<{ key: keyof ExpenseColumnMap; label: string; optional: boolean; skipLabel?: string }>
                  ).map((field) => (
                    <div key={field.key}>
                      <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">{field.label}</label>
                      <select
                        value={expenseColMap[field.key]}
                        onChange={(e) => {
                          const nextMap: ExpenseColumnMap = { ...expenseColMap, [field.key]: Number(e.target.value) };
                          setExpenseColMap(nextMap);
                          void openExpensePreviewModal({ columnMap: nextMap });
                        }}
                        className="w-full px-1.5 py-1 text-xs border border-slate-300 rounded bg-white"
                      >
                        {field.optional && <option value={-1}>{field.skipLabel || 'Ignore / Skip'}</option>}
                        {expensePreview.detected_columns!.map((col) => (
                          <option key={col.index} value={col.index}>
                            {col.letter}: {col.header}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {expensePreview?.warnings && expensePreview.warnings.length > 0 && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
              {expensePreview.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          {expenseLoading ? (
            <div className="py-10 text-center text-sm text-slate-500">Analyzing saved workbook rows...</div>
          ) : (
            <>
              {expensePreview && expensePreview.invalid_rows.length > 0 && (
                <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800 space-y-1">
                  <div className="font-semibold">
                    {expensePreview.invalid_rows.length} row(s) skipped due to missing/invalid Date, Description, or Amount (check column mapping if needed):
                  </div>
                  {expensePreview.invalid_rows.slice(0, 4).map((ir) => (
                    <div key={ir.row_number}>
                      Row {ir.row_number}: {ir.reason} (Date: &quot;{ir.raw_date}&quot;, Desc: &quot;{ir.raw_description}&quot;, Amt: &quot;{ir.raw_amount}&quot;)
                    </div>
                  ))}
                </div>
              )}

              {/* Row Search, Filter & Selective Pick Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={expenseSearch}
                      onChange={(e) => setExpenseSearch(e.target.value)}
                      placeholder="Filter rows (desc, vendor, amt)..."
                      className="pl-7 pr-2 py-1 text-xs border border-slate-300 rounded w-52"
                    />
                  </div>
                  <select
                    value={expenseCatFilter}
                    onChange={(e) => setExpenseCatFilter(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                  >
                    <option value="">All Categories</option>
                    {EXPENSE_CATEGORY_OPTIONS.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                  {expenseMonthsList.length > 1 && (
                    <select
                      value={expenseMonthFilter}
                      onChange={(e) => setExpenseMonthFilter(e.target.value)}
                      className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                    >
                      <option value="">All Months</option>
                      {expenseMonthsList.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setExpenseRows((prev) => prev.map((r) => ({ ...r, selected: false })))}
                    className="px-2 py-1 rounded border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-800 font-medium"
                  >
                    Select None (Pick Manually)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const visibleIds = new Set(filteredExpenseRows.filter((r) => !r.is_duplicate).map((r) => r.temp_id));
                      setExpenseRows((prev) => prev.map((r) => (visibleIds.has(r.temp_id) ? { ...r, selected: true } : r)));
                    }}
                    className="px-2 py-1 rounded border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-900 font-medium"
                  >
                    Select Visible ({filteredExpenseRows.filter((r) => !r.is_duplicate).length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpenseRows((prev) => prev.map((r) => ({ ...r, selected: !r.is_duplicate })))}
                    className="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-medium"
                  >
                    Select All New
                  </button>
                  {expenseRows.some((r) => r.is_duplicate && r.selected) && (
                    <button
                      type="button"
                      onClick={() => setExpenseRows((prev) => prev.map((r) => (r.is_duplicate ? { ...r, selected: false } : r)))}
                      className="px-2 py-1 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 font-medium"
                    >
                      Uncheck Duplicates
                    </button>
                  )}
                </div>
              </div>

              {/* Taking vs Ignoring Live Summary Strip */}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
                  Taking {expenseRows.filter((r) => r.selected).length} selected row(s)
                </span>
                <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700">
                  Ignoring {expenseRows.filter((r) => !r.selected).length} unselected row(s)
                </span>
                {(expensePreview?.skipped_non_expense_count || 0) > 0 && (
                  <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800">
                    Auto-skipped {expensePreview?.skipped_non_expense_count} Total / Credit / Balance row(s)
                  </span>
                )}
              </div>

              <div className="border border-slate-200 rounded-lg max-h-72 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 sticky top-0 z-10">
                    <tr>
                      <th className="p-2 text-left">Take</th>
                      <th className="p-2 text-left">Row</th>
                      <th className="p-2 text-left">Date</th>
                      <th className="p-2 text-left">Category</th>
                      <th className="p-2 text-left">Vendor</th>
                      <th className="p-2 text-left">Description</th>
                      <th className="p-2 text-right">Amount (₹)</th>
                      <th className="p-2 text-left">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredExpenseRows.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="p-6 text-center text-slate-500">
                          {expenseRows.length === 0
                            ? 'No valid expense rows found in this range. Click "Choose Excel Columns" above if your columns have custom names.'
                            : 'No rows match the current filter.'}
                        </td>
                      </tr>
                    ) : (
                      filteredExpenseRows.map((row) => (
                        <tr
                          key={row.temp_id}
                          className={
                            !row.selected
                              ? 'bg-slate-50/60 text-slate-400'
                              : row.is_duplicate
                              ? 'bg-amber-50/50'
                              : ''
                          }
                        >
                          <td className="p-2">
                            <input
                              type="checkbox"
                              checked={Boolean(row.selected)}
                              onChange={(e) => updateExpenseRowById(row.temp_id, { selected: e.target.checked })}
                            />
                          </td>
                          <td className="p-2 font-mono text-slate-500">#{row.row_number}</td>
                          <td className="p-2 font-mono whitespace-nowrap">{row.expense_date}</td>
                          <td className="p-2">
                            <select
                              value={row.category}
                              onChange={(e) => updateExpenseRowById(row.temp_id, { category: e.target.value })}
                              className="px-1.5 py-0.5 border border-slate-300 rounded bg-white text-slate-800 text-xs"
                            >
                              {EXPENSE_CATEGORY_OPTIONS.map((c) => (
                                <option key={c} value={c}>{c}</option>
                              ))}
                            </select>
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              value={row.vendor_name}
                              onChange={(e) => updateExpenseRowById(row.temp_id, { vendor_name: e.target.value })}
                              placeholder="—"
                              className="w-28 px-1.5 py-0.5 border border-slate-300 rounded bg-white text-slate-800 text-xs"
                            />
                          </td>
                          <td className="p-2">
                            <input
                              type="text"
                              value={row.description}
                              onChange={(e) => updateExpenseRowById(row.temp_id, { description: e.target.value })}
                              className="w-48 px-1.5 py-0.5 border border-slate-300 rounded bg-white text-slate-800 text-xs"
                            />
                          </td>
                          <td className="p-2 text-right">
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              value={row.amount}
                              onChange={(e) => updateExpenseRowById(row.temp_id, { amount: Number(e.target.value) || 0 })}
                              className="w-24 px-1.5 py-0.5 border border-slate-300 rounded bg-white text-slate-800 text-right font-mono text-xs font-semibold"
                            />
                          </td>
                          <td className="p-2">
                            {row.is_duplicate ? (
                              <span className="text-amber-700 font-medium">{row.duplicate_reason}</span>
                            ) : row.selected ? (
                              <span className="text-emerald-700 font-medium">Will Import</span>
                            ) : (
                              <span className="text-slate-400">Ignored</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <div className="text-xs text-slate-600">
                  Selected: <strong>{expenseRows.filter((r) => r.selected).length}</strong> of {expenseRows.length} row(s) • Total:{' '}
                  <strong>
                    ₹{expenseRows.filter((r) => r.selected).reduce((s, r) => s + r.amount, 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                  </strong>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setExpenseModalOpen(false)} className={secondaryBtnCls}>
                    Close
                  </button>
                  <button
                    type="button"
                    disabled={expenseImporting || expenseRows.filter((r) => r.selected).length === 0}
                    onClick={() => void handleConfirmExpenseImport()}
                    className={primaryBtnCls}
                  >
                    {expenseImporting ? 'Importing...' : `Import Selected (${expenseRows.filter((r) => r.selected).length})`}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </Modal>

      {/* Worker ID & Validated Name Matching Modal */}
      <Modal
        open={workerMatchOpen}
        onClose={() => setWorkerMatchOpen(false)}
        title="Match Excel Rows to Existing GK CMS Workers"
        maxWidth="max-w-5xl"
      >
        <div className="space-y-4 text-xs">
          <div className="bg-blue-50/70 border border-blue-200 rounded-lg px-3 py-2 text-slate-700">
            Matches sheet rows against authorized GK CMS workers using existing <strong>Worker IDs (Staff Code)</strong> first and <strong>validated unique names</strong> second. Existing database Worker IDs are never overwritten.
          </div>

          {workerMatchError && <InlineAlert type="error" message={workerMatchError} onDismiss={() => setWorkerMatchError('')} />}
          {workerMatchNotice && <InlineAlert type="success" message={workerMatchNotice} onDismiss={() => setWorkerMatchNotice('')} />}

          {workerMatchLoading ? (
            <div className="py-10 text-center text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Scanning worksheet and matching existing workers...
            </div>
          ) : workerMatchResult ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-slate-600 font-medium">Sheet:</label>
                  <select
                    value={workerMatchResult.selected_sheet}
                    onChange={async (e) => {
                      const nextSheet = e.target.value;
                      setWorkerMatchLoading(true);
                      setWorkerMatchError('');
                      try {
                        const res = await apiFetch<WorkerMatchResponse>(`/api/office-docs/${meta.id}/match-workers`, {
                          method: 'POST',
                          body: { sheet_name: nextSheet },
                        });
                        setWorkerMatchResult(res);
                      } catch (err: unknown) {
                        setWorkerMatchError(err instanceof Error ? err.message : 'Failed to match sheet');
                      } finally {
                        setWorkerMatchLoading(false);
                      }
                    }}
                    className="px-2 py-1 border border-slate-300 rounded bg-white text-xs"
                  >
                    {workerMatchResult.sheet_names.map((sn) => (
                      <option key={sn} value={sn}>{sn}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                    Verified ID: {workerMatchResult.summary.matched_id}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-semibold">
                    Name Match: {workerMatchResult.summary.matched_name}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                    Mismatch/Ambiguous: {workerMatchResult.summary.id_name_mismatch + workerMatchResult.summary.ambiguous}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 font-semibold">
                    Unmatched: {workerMatchResult.summary.unmatched}
                  </span>
                </div>
              </div>

              <div className="max-h-80 overflow-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left border-collapse">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                    <tr>
                      <th className="p-2">Row</th>
                      <th className="p-2">Excel Worker ID</th>
                      <th className="p-2">Excel Name</th>
                      <th className="p-2">Status</th>
                      <th className="p-2">Matched GK CMS Worker</th>
                      <th className="p-2">Site / Work Order</th>
                      <th className="p-2">Verification Note</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {workerMatchResult.rows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="p-6 text-center text-slate-400">
                          No worker rows detected in sheet &quot;{workerMatchResult.selected_sheet}&quot;. Ensure columns include Worker ID or Worker Name.
                        </td>
                      </tr>
                    ) : (
                      workerMatchResult.rows.map((r) => (
                        <tr key={r.row_number} className="hover:bg-slate-50/70">
                          <td className="p-2 font-mono text-slate-500">#{r.row_number}</td>
                          <td className="p-2 font-mono">{r.excel_worker_id || '—'}</td>
                          <td className="p-2 font-medium text-slate-800">{r.excel_name || '—'}</td>
                          <td className="p-2 whitespace-nowrap">
                            {r.status === 'matched_id' ? (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold">
                                Verified ID
                              </span>
                            ) : r.status === 'matched_name' ? (
                              <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-semibold">
                                Name Matched
                              </span>
                            ) : r.status === 'id_name_mismatch' ? (
                              <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 font-semibold">
                                ID/Name Mismatch
                              </span>
                            ) : r.status === 'ambiguous' ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
                                Ambiguous
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                                Unmatched
                              </span>
                            )}
                          </td>
                          <td className="p-2">
                            {r.matched_worker ? (
                              <div>
                                <span className="font-mono font-semibold text-[#0B4EA2]">{r.matched_worker.staff_code}</span>{' '}
                                <span className="text-slate-800">{r.matched_worker.name}</span>
                                <div className="text-[10px] text-slate-500">
                                  {r.matched_worker.work_type} · ₹{r.matched_worker.daily_wage}/day
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="p-2 text-slate-600">
                            {r.matched_worker ? (
                              <div>
                                <div>{r.matched_worker.location_name || '—'}</div>
                                <div className="text-[10px] text-slate-400">{r.matched_worker.work_order_number || ''}</div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="p-2 text-slate-600">{r.note}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200">
                <div className="flex flex-wrap items-center gap-2">
                  {canEdit && workerMatchResult.rows.some((r) => r.status === 'matched_name' && r.matched_worker) && (
                    <button
                      type="button"
                      onClick={() => {
                        const targetSheetIdx = workbook.sheets.findIndex((s) => s.name === workerMatchResult.selected_sheet);
                        if (targetSheetIdx < 0) return;
                        const fillRows = workerMatchResult.rows.filter(
                          (r) => r.status === 'matched_name' && r.matched_worker && !r.excel_worker_id
                        );
                        if (fillRows.length === 0) {
                          setWorkerMatchNotice('All validated name matches already have a Worker ID cell populated.');
                          return;
                        }
                        commitWorkbookChange((draft) => {
                          const sheet = draft.sheets[targetSheetIdx];
                          const targetCol =
                            workerMatchResult.id_col > 0 ? workerMatchResult.id_col : (sheet.cols || 10) + 1;
                          if (targetCol > sheet.cols) {
                            sheet.cols = targetCol;
                            const hdrAddr = formatCellAddress(workerMatchResult.header_row || 1, targetCol);
                            sheet.cells[hdrAddr] = {
                              value: 'Verified Worker ID',
                              style: { bold: true, bgColor: '#EFF6FF' },
                            };
                          }
                          for (const fr of fillRows) {
                            const addr = formatCellAddress(fr.row_number, targetCol);
                            sheet.cells[addr] = {
                              ...(sheet.cells[addr] || {}),
                              value: fr.matched_worker!.staff_code,
                              style: { ...(sheet.cells[addr]?.style || {}), numFmt: '@' },
                            };
                          }
                          return draft;
                        });
                        setWorkerMatchNotice(
                          `Filled ${fillRows.length} verified existing Worker ID(s) into "${workerMatchResult.selected_sheet}". Click Save in the editor toolbar to store a new revision.`
                        );
                      }}
                      className={primaryBtnCls}
                    >
                      Fill Missing Worker IDs into Sheet
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={workerMatchResult.rows.length === 0}
                    onClick={async () => {
                      await exportStructuredReport({
                        format: 'excel',
                        filenameBase: `gk-cms-worker-match-${TODAY_ISO()}`,
                        sheetName: 'Worker Match Report',
                        title: `Excel Worker Match Verification — ${meta.display_name}`,
                        subtitle: `Sheet: ${workerMatchResult.selected_sheet} · Verified ID: ${workerMatchResult.summary.matched_id} · Name Match: ${workerMatchResult.summary.matched_name}`,
                        columns: ['Row #', 'Excel Worker ID', 'Excel Name', 'Match Status', 'Matched Worker ID', 'Matched Name', 'Site', 'Work Order', 'Daily Wage', 'Note'],
                        rows: workerMatchResult.rows.map((r) => [
                          r.row_number,
                          r.excel_worker_id,
                          r.excel_name,
                          r.status,
                          r.matched_worker?.staff_code || '',
                          r.matched_worker?.name || '',
                          r.matched_worker?.location_name || '',
                          r.matched_worker?.work_order_number || '',
                          r.matched_worker?.daily_wage ?? '',
                          r.note,
                        ]),
                      });
                    }}
                    className={secondaryBtnCls}
                  >
                    Export Excel
                  </button>
                  <button
                    type="button"
                    disabled={workerMatchResult.rows.length === 0}
                    onClick={async () => {
                      await exportStructuredReport({
                        format: 'pdf',
                        filenameBase: `gk-cms-worker-match-${TODAY_ISO()}`,
                        sheetName: 'Worker Match Report',
                        title: `Excel Worker Match Verification — ${meta.display_name}`,
                        subtitle: `Sheet: ${workerMatchResult.selected_sheet} · Verified ID: ${workerMatchResult.summary.matched_id} · Name Match: ${workerMatchResult.summary.matched_name}`,
                        columns: ['Row', 'Excel ID', 'Excel Name', 'Status', 'Matched ID', 'Matched Name', 'Site', 'Note'],
                        rows: workerMatchResult.rows.map((r) => [
                          r.row_number,
                          r.excel_worker_id || '—',
                          r.excel_name || '—',
                          r.status,
                          r.matched_worker?.staff_code || '—',
                          r.matched_worker?.name || '—',
                          r.matched_worker?.location_name || '—',
                          r.note,
                        ]),
                      });
                    }}
                    className={secondaryBtnCls}
                  >
                    Export PDF
                  </button>
                </div>
                <button type="button" onClick={() => setWorkerMatchOpen(false)} className={secondaryBtnCls}>
                  Close
                </button>
              </div>
            </>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
