import path from 'path';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { Type } from '@google/genai';
import { Router, type Response } from 'express';
import { checkpointDatabase, db } from '../db.ts';
import {
  buildWorkOrderScopeSql,
  canAccessContract,
  getManagerLocationIds,
  isSupervisorUser,
  logActivity,
  requireAuth,
  requireRole,
  resolveContractLocationId,
  type AuthUser,
  type AuthedRequest,
} from '../auth.ts';
import { DEFAULT_GEMINI_MODEL, extractGeminiErrorDetails, getGeminiClient } from '../geminiClient.ts';
import { buildExpenseFingerprint } from '../expenseExtractor.ts';
import { savePrivateFile } from '../fileStorage.ts';
import {
  compareWorkerIdentity,
  evaluateWorkerDuplicateAgainstDb,
  normalizeWorkerDob,
  upsertWorkerDuplicateReview,
} from '../workerDuplicateDetector.ts';
import { commitBankAccountImportRows, previewBankAccountImportRows } from '../bankAccountImporter.ts';
import { findTableDuplicates, isAdminDuplicateOverrideAuthorized, normalizeEntityName } from '../duplicateGuard.ts';

export const universalImportExportRouter = Router();
universalImportExportRouter.use('/universal-io', requireAuth);

const MAX_IMPORT_BYTES = 15 * 1024 * 1024;
const ALLOWED_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.xlsx', '.xls', '.csv']);

let universalImportedTableReady = false;
function ensureUniversalImportedRecordsTable() {
  if (universalImportedTableReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS universal_imported_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      module_id TEXT NOT NULL,
      module_label TEXT NOT NULL DEFAULT '',
      location_id INTEGER,
      contract_id INTEGER,
      source_filename TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT '',
      record_date TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      reference_no TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      amount_or_qty REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT '',
      row_json TEXT NOT NULL DEFAULT '{}',
      row_fingerprint TEXT NOT NULL DEFAULT '',
      imported_by INTEGER,
      imported_by_name TEXT NOT NULL DEFAULT '',
      is_deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_uir_module_active ON universal_imported_records(module_id, is_deleted, created_at);
  `);
  universalImportedTableReady = true;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_IMPORT_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      cb(new Error('Unsupported file type. Upload PDF, JPG, PNG, WEBP, Excel (.xlsx/.xls), or CSV.'));
      return;
    }
    cb(null, true);
  },
});

interface ModuleFieldSpec {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date';
  required?: boolean;
  synonyms: string[];
  example: string;
}

interface ModuleIoSpec {
  id: string;
  label: string;
  canCommit: boolean;
  adminOnlyCommit?: boolean;
  commitKind?: 'table' | 'document';
  needsLocation?: boolean;
  needsContract?: boolean;
  fields: ModuleFieldSpec[];
  aiHint: string;
}

const MODULE_SPECS: Record<string, ModuleIoSpec> = {
  locations: {
    id: 'locations',
    label: 'Locations / Sites',
    canCommit: true,
    adminOnlyCommit: true,
    commitKind: 'table',
    fields: [
      { key: 'name', label: 'Site Name', type: 'text', required: true, synonyms: ['site', 'location', 'site name', 'location name', 'plant', 'name'], example: 'IOCL Panipat Refinery' },
      { key: 'address', label: 'Address', type: 'text', synonyms: ['address', 'city', 'state', 'place'], example: 'Panipat, Haryana' },
      { key: 'work_type', label: 'Work Type', type: 'text', synonyms: ['work type', 'trade', 'scope', 'type', 'category'], example: 'Painting & Scaffolding' },
    ],
    aiHint: 'Extract site/plant locations with Site Name, Address, and Work Type (Painting, Blasting, Scaffolding, or Both).',
  },
  contracts: {
    id: 'contracts',
    label: 'Contracts & Work Orders',
    canCommit: true,
    adminOnlyCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'work_order_number', label: 'Work Order No', type: 'text', required: true, synonyms: ['work order', 'wo no', 'wo number', 'contract no', 'po no', 'order no'], example: 'WO-IOCL-2026-01' },
      { key: 'client_name', label: 'Client Name', type: 'text', required: true, synonyms: ['client', 'customer', 'company', 'client name'], example: 'Indian Oil Corporation Ltd' },
      { key: 'contract_value', label: 'Contract Value', type: 'number', synonyms: ['value', 'contract value', 'amount', 'total value', 'po value'], example: '1500000' },
      { key: 'start_date', label: 'Start Date', type: 'date', synonyms: ['start date', 'from date', 'commencement'], example: '2026-04-01' },
      { key: 'end_date', label: 'End Date', type: 'date', synonyms: ['end date', 'to date', 'completion', 'expiry'], example: '2027-03-31' },
      { key: 'description', label: 'Description', type: 'text', synonyms: ['description', 'scope', 'remarks', 'work'], example: 'Industrial painting & scaffolding' },
    ],
    aiHint: 'Extract Work Order numbers, client names, contract values (INR), start dates, end dates, and work scope.',
  },
  painting: {
    id: 'painting',
    label: 'Painting & Blasting Work',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    needsContract: true,
    fields: [
      { key: 'work_date', label: 'Work Date', type: 'date', required: true, synonyms: ['date', 'work date', 'entry date'], example: '2026-12-10' },
      { key: 'work_description', label: 'Work Description', type: 'text', required: true, synonyms: ['description', 'work', 'activity', 'item', 'job', 'painting'], example: 'Epoxy primer coat on Tank T-104' },
      { key: 'measurement_details', label: 'Measurement Details', type: 'text', synonyms: ['measurement', 'location detail', 'tag', 'structure'], example: 'Shell & Roof' },
      { key: 'area', label: 'Area / Qty', type: 'number', synonyms: ['area', 'sqm', 'sq m', 'qty', 'quantity'], example: '240' },
      { key: 'unit', label: 'Unit', type: 'text', synonyms: ['unit', 'uom'], example: 'Sqm' },
      { key: 'rate', label: 'Rate', type: 'number', synonyms: ['rate', 'unit rate', 'price'], example: '185' },
      { key: 'amount', label: 'Amount', type: 'number', synonyms: ['amount', 'total', 'value'], example: '44400' },
      { key: 'progress_percent', label: 'Progress %', type: 'number', synonyms: ['progress', 'percent', '%', 'completion'], example: '80' },
    ],
    aiHint: 'Extract daily painting or blasting work log entries with date, description, measurement, area/quantity, unit, rate, amount, and progress %.',
  },
  scaffolding: {
    id: 'scaffolding',
    label: 'Scaffolding Work',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    needsContract: true,
    fields: [
      { key: 'record_date', label: 'Record Date', type: 'date', required: true, synonyms: ['date', 'record date', 'entry date'], example: '2026-12-10' },
      { key: 'record_type', label: 'Type (Erection/Dismantling/Material)', type: 'text', synonyms: ['type', 'record type', 'activity', 'work type'], example: 'Erection' },
      { key: 'material_name', label: 'Material / Structure', type: 'text', required: true, synonyms: ['material', 'material name', 'item', 'structure', 'description'], example: 'MS Scaffolding Pipes 6m' },
      { key: 'measurement', label: 'Measurement', type: 'text', synonyms: ['measurement', 'size', 'volume', 'cum'], example: '120 CuM' },
      { key: 'quantity', label: 'Quantity', type: 'number', synonyms: ['qty', 'quantity', 'nos', 'count'], example: '50' },
      { key: 'unit', label: 'Unit', type: 'text', synonyms: ['unit', 'uom'], example: 'Nos' },
      { key: 'challan_number', label: 'Challan No', type: 'text', synonyms: ['challan', 'challan no', 'slip', 'ref'], example: 'CH-1042' },
      { key: 'expense_amount', label: 'Amount', type: 'number', synonyms: ['amount', 'expense', 'cost', 'total'], example: '12500' },
    ],
    aiHint: 'Extract scaffolding erection/dismantling/material records with date, type, material name, measurement, quantity, unit, challan number, and amount.',
  },
  materials: {
    id: 'materials',
    label: 'Materials & Site Stock',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'transaction_date', label: 'Date', type: 'date', synonyms: ['date', 'invoice date', 'entry date', 'bill date'], example: '2026-12-10' },
      { key: 'material_name', label: 'Material Name', type: 'text', required: true, synonyms: ['material', 'material name', 'item', 'item name', 'description', 'product', 'particulars'], example: 'Epoxy Primer Grey' },
      { key: 'category', label: 'Category', type: 'text', synonyms: ['category', 'group', 'trade', 'type'], example: 'Paints & Primers' },
      { key: 'transaction_type', label: 'Tx Type (Received/Issued/Returned)', type: 'text', synonyms: ['tx type', 'transaction type', 'entry type', 'in/out', 'movement'], example: 'Received' },
      { key: 'quantity', label: 'Quantity', type: 'number', required: true, synonyms: ['qty', 'quantity', 'nos', 'volume', 'weight'], example: '20' },
      { key: 'unit', label: 'Unit', type: 'text', synonyms: ['unit', 'uom'], example: 'Litre' },
      { key: 'unit_rate', label: 'Rate', type: 'number', synonyms: ['rate', 'unit rate', 'price'], example: '420' },
      { key: 'amount', label: 'Amount', type: 'number', synonyms: ['amount', 'total', 'net amount', 'value'], example: '8400' },
      { key: 'supplier_name', label: 'Supplier', type: 'text', synonyms: ['supplier', 'vendor', 'party', 'company'], example: 'Asian Paints Industrial' },
      { key: 'invoice_number', label: 'Invoice / Challan No', type: 'text', synonyms: ['invoice', 'invoice no', 'bill no', 'challan'], example: 'INV-8821' },
    ],
    aiHint: 'Extract every material line item (painting, blasting abrasives/grit, scaffolding pipes/clamps, PPE, hardware) with name, category, quantity, unit, rate, amount, supplier, invoice number, and transaction type (Received/Issued/Returned).',
  },
  manpower: {
    id: 'manpower',
    label: 'Manpower / Workers',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'name', label: 'Worker Name', type: 'text', required: true, synonyms: ['name', 'worker name', 'employee name', 'staff name', 'labour name'], example: 'Ramesh Kumar' },
      { key: 'date_of_birth', label: 'Date of Birth (YYYY-MM-DD)', type: 'date', synonyms: ['dob', 'date of birth', 'birth date', 'birthdate', 'd.o.b'], example: '1992-05-14' },
      { key: 'mobile', label: 'Mobile Number', type: 'text', synonyms: ['mobile', 'phone', 'contact', 'mobile no'], example: '9876543210' },
      { key: 'father_name', label: 'Father Name', type: 'text', synonyms: ['father', 'father name', 's/o'], example: 'Suresh Kumar' },
      { key: 'work_type', label: 'Work Type', type: 'text', synonyms: ['work type', 'trade', 'department', 'category'], example: 'Painting' },
      { key: 'designation', label: 'Designation', type: 'text', synonyms: ['designation', 'role', 'post', 'skill'], example: 'Painter' },
      { key: 'daily_wage', label: 'Daily Wage (INR)', type: 'number', synonyms: ['wage', 'daily wage', 'rate', 'salary'], example: '750' },
      { key: 'joining_date', label: 'Joining Date', type: 'date', synonyms: ['joining', 'joining date', 'doj', 'date'], example: '2026-12-01' },
      { key: 'gate_pass_number', label: 'Gate Pass No', type: 'text', synonyms: ['gate pass', 'pass no', 'gp no'], example: 'GP-2026-102' },
    ],
    aiHint: 'Extract worker/labour roster rows with Name, Date of Birth (DOB), Mobile, Father Name, Work Type (Painting/Scaffolding/Blasting/Helper), Designation, Daily Wage, Joining Date, and Gate Pass Number.',
  },
  'bank-accounts': {
    id: 'bank-accounts',
    label: 'Worker Bank Accounts',
    canCommit: true,
    commitKind: 'table',
    fields: [
      { key: 'worker_id_or_code', label: 'Worker ID (SL-...)', type: 'text', synonyms: ['worker id', 'staff code', 'emp id', 'id'], example: 'SL-2026-0001' },
      { key: 'worker_name', label: 'Worker / Account Holder Name', type: 'text', required: true, synonyms: ['name', 'worker name', 'account holder', 'holder name', 'beneficiary'], example: 'Ramesh Kumar' },
      { key: 'bank_name', label: 'Bank Name', type: 'text', required: true, synonyms: ['bank', 'bank name'], example: 'State Bank of India' },
      { key: 'account_number', label: 'Account Number', type: 'text', required: true, synonyms: ['account', 'account no', 'account number', 'a/c no', 'ac no'], example: '301245678901' },
      { key: 'ifsc_code', label: 'IFSC Code', type: 'text', required: true, synonyms: ['ifsc', 'ifsc code'], example: 'SBIN0001234' },
      { key: 'branch_name', label: 'Branch', type: 'text', synonyms: ['branch', 'branch name'], example: 'Panipat Main' },
      { key: 'upi_id', label: 'UPI ID (Optional)', type: 'text', synonyms: ['upi', 'upi id', 'vpa'], example: '' },
    ],
    aiHint: 'Extract bank passbook or salary bank sheet details: Worker ID/Staff Code (if present), Account Holder/Worker Name, Bank Name, full Account Number as exact text digits, 11-character IFSC Code, Branch Name, and UPI ID.',
  },
  attendance: {
    id: 'attendance',
    label: 'Attendance Register',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    needsContract: true,
    fields: [
      { key: 'staff_code', label: 'Worker ID (SL-...)', type: 'text', synonyms: ['worker id', 'staff code', 'emp id', 'code', 'id'], example: 'SL-2026-0001' },
      { key: 'worker_name', label: 'Worker Name', type: 'text', required: true, synonyms: ['name', 'worker name', 'employee name', 'labour name'], example: 'Ramesh Kumar' },
      { key: 'attendance_date', label: 'Attendance Date', type: 'date', required: true, synonyms: ['date', 'attendance date', 'day'], example: '2026-12-10' },
      { key: 'status', label: 'Status (Present/Half-Day/Absent)', type: 'text', required: true, synonyms: ['status', 'attendance', 'p/a', 'present'], example: 'Present' },
      { key: 'working_hours', label: 'Working Hours', type: 'number', synonyms: ['hours', 'working hours', 'hrs', 'duty'], example: '8' },
      { key: 'overtime_hours', label: 'OT Hours', type: 'number', synonyms: ['ot', 'overtime', 'ot hours'], example: '2' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'notes', 'comment'], example: '' },
    ],
    aiHint: 'Extract attendance register rows with Worker ID/Staff Code, Worker Name, Date (YYYY-MM-DD), Status (Present, Half-Day, Absent, Leave, Holiday), Working Hours, Overtime Hours, and Remarks.',
  },
  'leave-management': {
    id: 'leave-management',
    label: 'Staff & Worker Leave',
    canCommit: true,
    commitKind: 'table',
    fields: [
      { key: 'staff_code', label: 'Worker ID (SL-...)', type: 'text', synonyms: ['worker id', 'staff code', 'emp id'], example: 'SL-2026-0001' },
      { key: 'worker_name', label: 'Worker Name', type: 'text', required: true, synonyms: ['name', 'worker name', 'employee'], example: 'Ramesh Kumar' },
      { key: 'leave_type', label: 'Leave Type', type: 'text', synonyms: ['leave type', 'type', 'category'], example: 'Casual Leave' },
      { key: 'from_date', label: 'From Date', type: 'date', required: true, synonyms: ['from', 'from date', 'start date'], example: '2026-12-12' },
      { key: 'to_date', label: 'To Date', type: 'date', required: true, synonyms: ['to', 'to date', 'end date'], example: '2026-12-14' },
      { key: 'reason', label: 'Reason', type: 'text', synonyms: ['reason', 'remarks', 'purpose'], example: 'Family function' },
    ],
    aiHint: 'Extract worker/staff leave requests with Worker ID, Worker Name, Leave Type, From Date, To Date, and Reason.',
  },
  'labour-payments': {
    id: 'labour-payments',
    label: 'Labour Payments & Advances',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'staff_code', label: 'Worker ID (SL-...)', type: 'text', synonyms: ['worker id', 'staff code', 'emp id'], example: 'SL-2026-0001' },
      { key: 'worker_name', label: 'Worker Name', type: 'text', required: true, synonyms: ['name', 'worker name', 'labour name', 'paid to'], example: 'Ramesh Kumar' },
      { key: 'payment_date', label: 'Payment Date', type: 'date', required: true, synonyms: ['date', 'payment date', 'paid date'], example: '2026-12-10' },
      { key: 'payment_type', label: 'Type (Wage/Advance/Recovery)', type: 'text', synonyms: ['type', 'payment type', 'purpose'], example: 'Wage' },
      { key: 'amount', label: 'Amount (INR)', type: 'number', required: true, synonyms: ['amount', 'paid', 'net', 'rupees', 'rs'], example: '5000' },
      { key: 'payment_mode', label: 'Mode (Cash/Bank/UPI)', type: 'text', synonyms: ['mode', 'payment mode', 'via'], example: 'Bank Transfer' },
      { key: 'reference_no', label: 'Ref / UTR No', type: 'text', synonyms: ['ref', 'reference', 'utr', 'cheque'], example: 'UTR20261210' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'notes'], example: 'Weekly advance' },
    ],
    aiHint: 'Extract labour payment / kharchi / advance voucher rows with Worker ID, Worker Name, Payment Date, Type (Wage/Advance/Recovery), Amount (INR), Payment Mode, Reference/UTR, and Remarks.',
  },
  expenses: {
    id: 'expenses',
    label: 'Daily Finance & Site Expenses',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'expense_date', label: 'Expense Date', type: 'date', required: true, synonyms: ['date', 'expense date', 'bill date', 'voucher date'], example: '2026-12-10' },
      { key: 'category', label: 'Category', type: 'text', synonyms: ['category', 'head', 'expense head', 'type'], example: 'Site Expenses' },
      { key: 'vendor_name', label: 'Vendor / Party', type: 'text', synonyms: ['vendor', 'party', 'shop', 'supplier', 'paid to'], example: 'Sharma Hardware' },
      { key: 'description', label: 'Description', type: 'text', required: true, synonyms: ['description', 'particulars', 'details', 'item', 'narration', 'purpose'], example: 'Diesel for air compressor' },
      { key: 'amount', label: 'Amount (INR)', type: 'number', required: true, synonyms: ['amount', 'debit', 'total', 'rs', 'inr', 'expense'], example: '2450' },
      { key: 'payment_mode', label: 'Payment Mode', type: 'text', synonyms: ['mode', 'payment mode', 'cash/bank'], example: 'Cash' },
      { key: 'voucher_number', label: 'Voucher / Bill No', type: 'text', synonyms: ['voucher', 'bill no', 'invoice', 'ref'], example: 'VCH-102' },
    ],
    aiHint: 'Extract site expense entries (debits/bills/receipts) with Date, Category (Site Expenses, Fuel, Transport, Food, Ration, Room Rent, Materials, Labour, Scaffolding, Painting, Other), Vendor/Party, Description, Amount (INR), Payment Mode, and Voucher/Bill Number.',
  },
  'site-financials': {
    id: 'site-financials',
    label: 'Site Financials & Receipts',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    needsContract: true,
    fields: [
      { key: 'receipt_number', label: 'Receipt Number', type: 'text', required: true, synonyms: ['receipt', 'receipt no', 'voucher', 'ref'], example: 'RCPT-2026-009' },
      { key: 'receipt_date', label: 'Receipt Date', type: 'date', required: true, synonyms: ['date', 'receipt date', 'credit date'], example: '2026-12-10' },
      { key: 'amount', label: 'Amount Received (INR)', type: 'number', required: true, synonyms: ['amount', 'credit', 'received', 'total'], example: '250000' },
      { key: 'payment_mode', label: 'Payment Mode', type: 'text', synonyms: ['mode', 'payment mode'], example: 'Bank Transfer' },
      { key: 'bank_reference', label: 'Bank Ref / UTR', type: 'text', synonyms: ['utr', 'bank ref', 'reference', 'cheque'], example: 'NEFT26121099' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'narration', 'notes'], example: 'Against RA Bill 02' },
    ],
    aiHint: 'Extract customer payment receipts / bank credit advices with Receipt Number, Receipt Date, Amount Received (INR), Payment Mode, Bank Reference/UTR, and Remarks.',
  },
  'ra-bills': {
    id: 'ra-bills',
    label: 'RA Bills',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    needsContract: true,
    fields: [
      { key: 'bill_number', label: 'RA Bill No', type: 'text', required: true, synonyms: ['bill no', 'ra bill', 'invoice no', 'bill number'], example: 'RA-03/2026' },
      { key: 'bill_period', label: 'Bill Period', type: 'text', synonyms: ['period', 'month', 'bill period'], example: 'Nov 2026' },
      { key: 'submission_date', label: 'Submission Date', type: 'date', required: true, synonyms: ['date', 'submission date', 'bill date'], example: '2026-12-05' },
      { key: 'bill_amount', label: 'Bill Amount (INR)', type: 'number', required: true, synonyms: ['bill amount', 'amount', 'gross', 'total', 'claimed'], example: '485000' },
      { key: 'approved_amount', label: 'Approved Amount', type: 'number', synonyms: ['approved', 'certified', 'passed amount'], example: '460000' },
      { key: 'received_amount', label: 'Received Amount', type: 'number', synonyms: ['received', 'paid'], example: '0' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'notes', 'description'], example: 'IOCL Painting RA-03' },
    ],
    aiHint: 'Extract Running Account (RA) Bills with Bill Number, Bill Period, Submission Date, Bill Amount, Approved Amount, Received Amount, and Remarks.',
  },
  'acc-rooms': {
    id: 'acc-rooms',
    label: 'Accommodation Rooms',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'room_code', label: 'Room No / Code', type: 'text', required: true, synonyms: ['room', 'room no', 'room code', 'quarter', 'flat'], example: 'R-101' },
      { key: 'room_name', label: 'Room Name / Building', type: 'text', synonyms: ['room name', 'building', 'camp', 'name'], example: 'Block A Ground' },
      { key: 'capacity', label: 'Capacity', type: 'number', synonyms: ['capacity', 'beds', 'persons', 'max'], example: '6' },
      { key: 'monthly_rent', label: 'Monthly Rent (INR)', type: 'number', synonyms: ['rent', 'monthly rent', 'amount'], example: '8500' },
      { key: 'landlord_name', label: 'Landlord Name', type: 'text', synonyms: ['landlord', 'owner', 'owner name'], example: 'Mr. Satpal Singh' },
      { key: 'landlord_contact', label: 'Landlord Phone', type: 'text', synonyms: ['contact', 'phone', 'mobile'], example: '9812345678' },
      { key: 'address', label: 'Address', type: 'text', synonyms: ['address', 'area', 'colony'], example: 'Refinery Road' },
    ],
    aiHint: 'Extract labour room / accommodation listings with Room Number/Code, Room Name, Capacity, Monthly Rent, Landlord Name, Landlord Contact, and Address.',
  },
  'acc-rent': {
    id: 'acc-rent',
    label: 'Room Rent Register',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'room_code', label: 'Room No / Code', type: 'text', required: true, synonyms: ['room', 'room no', 'room code'], example: 'R-101' },
      { key: 'rent_month', label: 'Month (1-12)', type: 'number', required: true, synonyms: ['month', 'rent month'], example: '12' },
      { key: 'rent_year', label: 'Year', type: 'number', required: true, synonyms: ['year', 'rent year'], example: '2026' },
      { key: 'monthly_rent', label: 'Rent Amount (INR)', type: 'number', required: true, synonyms: ['rent', 'monthly rent', 'amount', 'total'], example: '8500' },
      { key: 'amount_paid', label: 'Amount Paid', type: 'number', synonyms: ['paid', 'amount paid'], example: '8500' },
      { key: 'payment_date', label: 'Payment Date', type: 'date', synonyms: ['date', 'payment date', 'paid date'], example: '2026-12-05' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'notes'], example: 'Paid via UPI' },
    ],
    aiHint: 'Extract room rent payment register rows with Room Code/Number, Month (1-12), Year (YYYY), Monthly Rent, Amount Paid, Payment Date, and Remarks.',
  },
  'acc-kitchen': {
    id: 'acc-kitchen',
    label: 'Kitchen & Ration Stock',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'item_name', label: 'Item Name', type: 'text', required: true, synonyms: ['item', 'item name', 'description', 'particulars', 'ration', 'product'], example: 'Atta (Wheat Flour)' },
      { key: 'category', label: 'Category', type: 'text', synonyms: ['category', 'type', 'group'], example: 'Ration & Groceries' },
      { key: 'quantity', label: 'Quantity', type: 'number', required: true, synonyms: ['qty', 'quantity', 'stock', 'opening'], example: '50' },
      { key: 'unit', label: 'Unit', type: 'text', synonyms: ['unit', 'uom'], example: 'KG' },
      { key: 'last_unit_price', label: 'Unit Price (INR)', type: 'number', synonyms: ['rate', 'price', 'unit price'], example: '38' },
      { key: 'default_supplier', label: 'Supplier / Shop', type: 'text', synonyms: ['supplier', 'shop', 'vendor'], example: 'Gupta Kirana Store' },
      { key: 'notes', label: 'Notes', type: 'text', synonyms: ['notes', 'remarks'], example: 'Monthly camp ration' },
    ],
    aiHint: 'Extract kitchen/ration grocery and utensil bill line items with Item Name, Category, Quantity, Unit (KG/Litre/Packet/Piece), Unit Price, Supplier, and Notes.',
  },
  'acc-cylinders': {
    id: 'acc-cylinders',
    label: 'LPG Cylinders',
    canCommit: true,
    commitKind: 'table',
    needsLocation: true,
    fields: [
      { key: 'cylinder_type', label: 'Cylinder Type', type: 'text', required: true, synonyms: ['type', 'cylinder', 'cylinder type', 'item', 'description'], example: '19 KG Commercial LPG' },
      { key: 'full_count', label: 'Full Qty', type: 'number', synonyms: ['full', 'full count', 'qty', 'quantity', 'received'], example: '4' },
      { key: 'in_use_count', label: 'In-Use Qty', type: 'number', synonyms: ['in use', 'running', 'issued'], example: '2' },
      { key: 'empty_count', label: 'Empty Qty', type: 'number', synonyms: ['empty', 'empty count', 'returned'], example: '1' },
      { key: 'last_cost', label: 'Cost / Rate (INR)', type: 'number', synonyms: ['cost', 'rate', 'amount', 'price'], example: '1850' },
      { key: 'supplier', label: 'Gas Agency / Supplier', type: 'text', synonyms: ['supplier', 'agency', 'vendor'], example: 'Indane Gas Agency' },
      { key: 'notes', label: 'Notes / Room', type: 'text', synonyms: ['notes', 'remarks', 'room'], example: 'Kitchen Camp A' },
    ],
    aiHint: 'Extract LPG gas cylinder stock/refill slip records with Cylinder Type (14.2 KG / 19 KG Commercial), Full Qty, In-Use Qty, Empty Qty, Cost, Supplier/Agency, and Notes.',
  },
  'hr-documents': {
    id: 'hr-documents',
    label: 'HR Documents',
    canCommit: true,
    commitKind: 'document',
    needsLocation: true,
    fields: [
      { key: 'document_type', label: 'Document Type', type: 'text', synonyms: ['type', 'document', 'title'], example: 'PF / ESI Challan' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'notes', 'description'], example: 'Uploaded via Universal Import' },
    ],
    aiHint: 'Extract key text/table entries from this HR compliance document (PF, ESI, Wage Register, Form XIII, Muster Roll).',
  },
  'worker-documents': {
    id: 'worker-documents',
    label: 'Worker Documents',
    canCommit: true,
    commitKind: 'document',
    fields: [
      { key: 'worker_name', label: 'Worker Name', type: 'text', synonyms: ['name', 'worker name'], example: 'Ramesh Kumar' },
      { key: 'document_type', label: 'Document Type', type: 'text', synonyms: ['type', 'document'], example: 'Aadhaar / Gate Pass' },
      { key: 'document_number', label: 'Document Number', type: 'text', synonyms: ['number', 'no', 'id'], example: 'XXXX-XXXX-1234' },
      { key: 'expiry_date', label: 'Expiry Date', type: 'date', synonyms: ['expiry', 'valid till'], example: '2027-03-31' },
    ],
    aiHint: 'Extract worker identity or compliance document details (Worker Name, Document Type, Document Number, Expiry Date).',
  },
  measurements: {
    id: 'measurements',
    label: 'Measurement Excel / Sheets',
    canCommit: true,
    commitKind: 'document',
    needsLocation: true,
    fields: [
      { key: 'sheet_title', label: 'Sheet Title', type: 'text', synonyms: ['title', 'sheet', 'description'], example: 'Tank Area Measurement' },
      { key: 'work_type', label: 'Work Type', type: 'text', synonyms: ['work type', 'trade'], example: 'Painting' },
      { key: 'notes', label: 'Notes', type: 'text', synonyms: ['notes', 'remarks'], example: 'Uploaded via Universal Import' },
    ],
    aiHint: 'Extract measurement sheet rows (Item, Description, Length, Width, Area/Sqm, Quantity, Unit, Total).',
  },
  'ration-rent': {
    id: 'ration-rent',
    label: 'Ration & Room Rent Bills',
    canCommit: true,
    commitKind: 'document',
    needsLocation: true,
    fields: [
      { key: 'file_category', label: 'Category', type: 'text', synonyms: ['category', 'type'], example: 'Ration Bill' },
      { key: 'remarks', label: 'Remarks', type: 'text', synonyms: ['remarks', 'notes', 'description'], example: 'Monthly bill' },
    ],
    aiHint: 'Extract ration or room rent bill details (Date, Vendor/Landlord, Item/Room, Amount, Remarks).',
  },
  'document-folders': {
    id: 'document-folders',
    label: 'Document & Folder Manager',
    canCommit: true,
    adminOnlyCommit: true,
    commitKind: 'document',
    fields: [
      { key: 'display_name', label: 'Document Title', type: 'text', synonyms: ['name', 'title'], example: 'Site Document' },
      { key: 'notes', label: 'Notes', type: 'text', synonyms: ['notes', 'remarks'], example: 'Imported document' },
    ],
    aiHint: 'Extract key metadata and summary rows from the uploaded document.',
  },
};

function getModuleSpec(moduleId: string): ModuleIoSpec {
  const found = MODULE_SPECS[moduleId];
  if (found) return found;
  // Generic fallback for any other option/module in GK CMS: supports PDF/JPG/Excel extraction, saving & export!
  return {
    id: moduleId,
    label: moduleId.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    canCommit: true,
    commitKind: 'table',
    fields: [
      { key: 'date', label: 'Date', type: 'date', synonyms: ['date', 'day'], example: '2026-12-10' },
      { key: 'title', label: 'Title / Name', type: 'text', synonyms: ['name', 'title', 'item', 'worker', 'party'], example: 'Record Name' },
      { key: 'reference', label: 'Reference / ID', type: 'text', synonyms: ['id', 'ref', 'code', 'no', 'number'], example: 'REF-001' },
      { key: 'description', label: 'Description / Details', type: 'text', synonyms: ['description', 'details', 'particulars', 'remarks'], example: 'Extracted details' },
      { key: 'amount_or_qty', label: 'Amount / Qty', type: 'number', synonyms: ['amount', 'total', 'qty', 'quantity', 'value'], example: '1000' },
      { key: 'status', label: 'Status / Notes', type: 'text', synonyms: ['status', 'notes', 'category'], example: 'Active' },
    ],
    aiHint: `Extract all structured rows from this ${moduleId} document/image into clean tabular fields (date, title, reference, description, amount_or_qty, status).`,
  };
}

function validateFileMagic(buffer: Buffer, ext: string): boolean {
  if (!buffer || buffer.length < 4) return false;
  if (ext === '.pdf') return buffer.subarray(0, 4).toString('ascii') === '%PDF';
  if (ext === '.jpg' || ext === '.jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (ext === '.png') return buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
  if (ext === '.webp') return buffer.subarray(0, 4).toString('ascii') === 'RIFF';
  if (ext === '.xlsx') return buffer[0] === 0x50 && buffer[1] === 0x4b; // ZIP container
  if (ext === '.xls') return (buffer[0] === 0xd0 && buffer[1] === 0xcf) || (buffer[0] === 0x50 && buffer[1] === 0x4b);
  if (ext === '.csv') return true;
  return false;
}

function normalizeIsoDate(raw: unknown, fallbackToday = true): string {
  const s = String(raw || '').trim();
  const today = new Date().toISOString().slice(0, 10);
  if (!s) return fallbackToday ? today : '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    let y = dmy[3];
    if (y.length === 2) y = Number(y) >= 70 ? `19${y}` : `20${y}`;
    return `${y}-${m}-${d}`;
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  return fallbackToday ? today : '';
}

function parseNumeric(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.round(raw * 100) / 100;
  const cleaned = String(raw || '')
    .replace(/[₹,$\s]/g, '')
    .replace(/inr|rs\.?/gi, '')
    .trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function cellToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined && val.result !== null) return String(val.result).trim();
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || '').join('').trim();
    }
    if ('text' in val && typeof val.text === 'string') return val.text.trim();
  }
  return '';
}

function parseCsvLines(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cur.trim());
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur.trim());
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur.trim());
    if (row.some((c) => c !== '')) rows.push(row);
  }
  return rows;
}

function mapSpreadsheetRowsToSpec(
  rawMatrix: string[][],
  spec: ModuleIoSpec
): { rows: Array<Record<string, unknown>>; warnings: string[] } {
  const warnings: string[] = [];
  if (rawMatrix.length === 0) return { rows: [], warnings: ['No non-empty rows found in uploaded spreadsheet.'] };

  // Find best header row in first 10 rows
  let headerIdx = 0;
  let bestScore = -1;
  const scanLimit = Math.min(10, rawMatrix.length);
  for (let r = 0; r < scanLimit; r++) {
    const cells = rawMatrix[r].map((c) => c.toLowerCase().trim());
    let score = 0;
    for (const field of spec.fields) {
      if (cells.some((h) => h && field.synonyms.some((syn) => h === syn || h.includes(syn)))) {
        score++;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      headerIdx = r;
    }
  }

  const headers = rawMatrix[headerIdx] || [];
  const fieldToCol = new Map<string, number>();
  const usedCols = new Set<number>();

  for (const field of spec.fields) {
    let bestCol = -1;
    let bestMatchWeight = 0;
    for (let c = 0; c < headers.length; c++) {
      if (usedCols.has(c)) continue;
      const h = (headers[c] || '').toLowerCase().trim();
      if (!h) continue;
      for (const syn of field.synonyms) {
        if (h === syn && bestMatchWeight < 3) {
          bestMatchWeight = 3;
          bestCol = c;
        } else if (h.includes(syn) && bestMatchWeight < 2) {
          bestMatchWeight = 2;
          bestCol = c;
        }
      }
    }
    if (bestCol >= 0) {
      fieldToCol.set(field.key, bestCol);
      usedCols.add(bestCol);
    }
  }

  // Fallback positional mapping if headers didn't match well
  if (fieldToCol.size === 0) {
    warnings.push('Column headers did not match standard names; mapped columns left-to-right. Please review before importing.');
    spec.fields.forEach((f, idx) => {
      if (idx < headers.length) fieldToCol.set(f.key, idx);
    });
  }

  const startDataRow = bestScore > 0 ? headerIdx + 1 : 0;
  const rows: Array<Record<string, unknown>> = [];
  for (let r = startDataRow; r < Math.min(rawMatrix.length, startDataRow + 500); r++) {
    const raw = rawMatrix[r];
    if (!raw || raw.every((c) => !c.trim())) continue;
    const obj: Record<string, unknown> = {};
    let hasMeaningful = false;
    for (const field of spec.fields) {
      const col = fieldToCol.get(field.key);
      const val = col !== undefined ? raw[col] ?? '' : '';
      if (val !== '') hasMeaningful = true;
      if (field.type === 'number') obj[field.key] = parseNumeric(val);
      else if (field.type === 'date') obj[field.key] = normalizeIsoDate(val, false);
      else obj[field.key] = String(val || '').trim();
    }
    const firstStr = Object.values(obj).find((v) => typeof v === 'string' && v.trim() !== '') as string | undefined;
    if (firstStr && /^(total|grand\s*total|sub\s*total)$/i.test(firstStr.trim())) continue;
    if (hasMeaningful) rows.push(obj);
  }
  return { rows, warnings };
}

async function extractWithGeminiMultimodal(
  buffer: Buffer,
  mimeType: string,
  spec: ModuleIoSpec
): Promise<{ rows: Array<Record<string, unknown>>; warnings: string[] }> {
  const ai = getGeminiClient();

  const properties: Record<string, { type: Type; description: string }> = {};
  for (const f of spec.fields) {
    properties[f.key] = {
      type: f.type === 'number' ? Type.NUMBER : Type.STRING,
      description: `${f.label}${f.type === 'date' ? ' (YYYY-MM-DD format)' : ''}. Example: ${f.example}`,
    };
  }

  const prompt = [
    `You are an accurate data-extraction engine for M/s Gulshan Kumar Contract Management System (GK CMS), an Indian industrial contractor (painting, blasting, scaffolding, workforce, accounts).`,
    `Target Module: ${spec.label}.`,
    `Task: ${spec.aiHint}`,
    `Rules:`,
    `1. Extract EVERY clear line item / record row visible in this PDF or image.`,
    `2. Format dates strictly as YYYY-MM-DD (if year is omitted, infer from document header or current year).`,
    `3. Format numbers cleanly as numeric values without commas or ₹ symbols (except phone numbers, bank account numbers, IFSC codes, Aadhaar/PAN, and Worker IDs which must remain exact strings).`,
    `4. Never invent fake rows. If a field is not visible, return empty string "" for text/date or 0 for number.`,
    `5. Ignore grand total/subtotal summary rows.`,
  ].join('\n');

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
        { text: prompt },
      ],
    },
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          rows: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties,
            },
          },
          warnings: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
        },
      },
    },
  });

  const rawText = (response.text || '{}').trim();
  const parsed = JSON.parse(rawText) as { rows?: Array<Record<string, unknown>>; warnings?: string[] };
  const cleanRows = (Array.isArray(parsed.rows) ? parsed.rows : []).slice(0, 300).map((row) => {
    const out: Record<string, unknown> = {};
    for (const f of spec.fields) {
      const v = row?.[f.key];
      if (f.type === 'number') out[f.key] = parseNumeric(v);
      else if (f.type === 'date') out[f.key] = normalizeIsoDate(v, false);
      else out[f.key] = String(v ?? '').trim();
    }
    return out;
  });

  return {
    rows: cleanRows,
    warnings: Array.isArray(parsed.warnings) ? parsed.warnings.map(String) : [],
  };
}

function resolveWorkerByIdOrName(
  user: AuthUser,
  staffCodeRaw: string,
  nameRaw: string
): { id: number; staff_code: string; name: string; location_id: number; contract_id: number | null; daily_wage: number } | null {
  const params: unknown[] = [];
  const scope = user.role === 'admin' ? '1=1' : buildWorkOrderScopeSql(user, 'w.contract_id', params);
  const code = String(staffCodeRaw || '').trim().toUpperCase();
  if (code) {
    const byCode = db
      .prepare(
        `SELECT w.id, w.staff_code, w.name, w.location_id, w.contract_id, w.daily_wage
         FROM workers w WHERE w.is_deleted = 0 AND UPPER(TRIM(w.staff_code)) = ? AND ${scope} LIMIT 1`
      )
      .get(code, ...params) as
      | { id: number; staff_code: string; name: string; location_id: number; contract_id: number | null; daily_wage: number }
      | undefined;
    if (byCode) return byCode;
  }
  const cleanName = String(nameRaw || '').trim().toLowerCase();
  if (cleanName) {
    const matches = db
      .prepare(
        `SELECT w.id, w.staff_code, w.name, w.location_id, w.contract_id, w.daily_wage
         FROM workers w WHERE w.is_deleted = 0 AND LOWER(TRIM(w.name)) = ? AND ${scope} LIMIT 2`
      )
      .all(cleanName, ...params) as Array<{
      id: number;
      staff_code: string;
      name: string;
      location_id: number;
      contract_id: number | null;
      daily_wage: number;
    }>;
    if (matches.length === 1) return matches[0];
  }
  return null;
}

function generateNextStaffCode(): string {
  const year = new Date().getFullYear();
  const prefix = `SL-${year}-`;
  const existing = db
    .prepare(`SELECT staff_code FROM workers WHERE staff_code LIKE ?`)
    .all(`${prefix}%`) as Array<{ staff_code: string }>;
  let maxSeq = 0;
  for (const r of existing) {
    const m = String(r.staff_code || '').match(/(\d+)$/);
    if (m) maxSeq = Math.max(maxSeq, Number(m[1]));
  }
  return `${prefix}${String(maxSeq + 1).padStart(4, '0')}`;
}

function generateNextVoucher(): string {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const rnd = Math.floor(1000 + Math.random() * 9000);
  return `VCH-${ym}-${rnd}`;
}

// ==================== 1. MODULE METADATA ====================

universalImportExportRouter.get('/universal-io/meta/:moduleId', (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const moduleId = String(req.params.moduleId || '').trim();
  const spec = getModuleSpec(moduleId);
  const canCommitForUser =
    spec.canCommit &&
    user.role !== 'staff' &&
    (!spec.adminOnlyCommit || user.role === 'admin') &&
    !(spec.id === 'bank-accounts' && isSupervisorUser(user));

  res.json({
    ok: true,
    id: spec.id,
    module_id: spec.id,
    label: spec.label,
    module_label: spec.label,
    canCommit: canCommitForUser,
    can_commit: canCommitForUser,
    commitKind: spec.commitKind || 'table',
    commit_kind: spec.commitKind || 'table',
    needsLocation: Boolean(spec.needsLocation),
    needs_location: Boolean(spec.needsLocation),
    needsContract: Boolean(spec.needsContract),
    needs_contract: Boolean(spec.needsContract),
    accepted_formats: ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.xlsx', '.xls', '.csv'],
    fields: spec.fields.map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      required: Boolean(f.required),
      example: f.example,
    })),
  });
});

// ==================== 2. EXTRACT FROM PDF / JPG / PNG / EXCEL / CSV ====================

universalImportExportRouter.post(
  '/universal-io/extract',
  (req, res, next) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'File upload failed' });
        return;
      }
      next();
    });
  },
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const file = req.file;
    const moduleId = String(req.body?.module_id || 'dashboard').trim();
    if (!file) {
      res.status(400).json({ error: 'Please select a PDF, JPG/PNG image, Excel (.xlsx/.xls), or CSV file.' });
      return;
    }

    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!validateFileMagic(file.buffer, ext)) {
      res.status(400).json({ error: 'File contents do not match the declared file type.' });
      return;
    }

    const spec = getModuleSpec(moduleId);
    if (spec.id === 'bank-accounts' && (user.role === 'staff' || isSupervisorUser(user))) {
      res.status(403).json({ error: 'Access denied: Only authorized Admin or Manager accounts can import worker bank accounts.' });
      return;
    }
    const canCommitForUser =
      spec.canCommit &&
      user.role !== 'staff' &&
      (!spec.adminOnlyCommit || user.role === 'admin') &&
      !(spec.id === 'bank-accounts' && isSupervisorUser(user));

    try {
      let sourceType: 'excel' | 'csv' | 'pdf' | 'image' = 'excel';
      let extracted: { rows: Array<Record<string, unknown>>; warnings: string[] };

      if (ext === '.xlsx' || ext === '.xls') {
        sourceType = 'excel';
        const wb = new ExcelJS.Workbook();
        const ab = new ArrayBuffer(file.buffer.byteLength);
        new Uint8Array(ab).set(file.buffer);
        await wb.xlsx.load(ab);
        const ws = wb.worksheets[0];
        if (!ws) {
          res.status(400).json({ error: 'Excel workbook contains no worksheets.' });
          return;
        }
        const matrix: string[][] = [];
        const maxRows = Math.min(ws.rowCount || 0, 600);
        const maxCols = Math.min(ws.columnCount || 20, 40);
        for (let r = 1; r <= maxRows; r++) {
          const row = ws.getRow(r);
          const vals: string[] = [];
          for (let c = 1; c <= maxCols; c++) {
            vals.push(cellToString(row.getCell(c).value));
          }
          if (vals.some((v) => v !== '')) matrix.push(vals);
        }
        extracted = mapSpreadsheetRowsToSpec(matrix, spec);
      } else if (ext === '.csv') {
        sourceType = 'csv';
        const matrix = parseCsvLines(file.buffer.toString('utf8'));
        extracted = mapSpreadsheetRowsToSpec(matrix, spec);
      } else {
        sourceType = ext === '.pdf' ? 'pdf' : 'image';
        const mime =
          ext === '.pdf'
            ? 'application/pdf'
            : ext === '.png'
            ? 'image/png'
            : ext === '.webp'
            ? 'image/webp'
            : 'image/jpeg';
        extracted = await extractWithGeminiMultimodal(file.buffer, mime, spec);
      }

      // Dedicated strict INSERT-only Bank Account Import preview with duplicate/manual-review detection & IFSC branch auto-detect
      if (spec.id === 'bank-accounts') {
        const bankPreview = await previewBankAccountImportRows(user, extracted.rows);
        res.json({
          ok: true,
          module_id: spec.id,
          module_label: spec.label,
          source_type: sourceType,
          filename: file.originalname,
          can_commit: canCommitForUser,
          commit_kind: spec.commitKind || 'table',
          strict_insert_only: true,
          needs_location: false,
          needs_contract: false,
          fields: spec.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: Boolean(f.required) })),
          rows: bankPreview.rows,
          import_summary: bankPreview.summary,
          warnings: [...extracted.warnings, ...bankPreview.warnings],
        });
        return;
      }

      // Enrich worker-based modules with matched existing worker IDs, and run smart duplicate check for manpower
      const workerModules = new Set(['attendance', 'labour-payments', 'leave-management']);
      const seenSheetWorkers: Array<{ rowNum: number; name: string; date_of_birth: string; mobile: string }> = [];
      const enrichedRows = extracted.rows.map((row, idx) => {
        let matchNote = '';
        let duplicateStatus: string | undefined;
        let warningLabel: string | null | undefined;
        let defaultSelected = true;

        if (workerModules.has(spec.id)) {
          const code = String(row.staff_code || row.worker_id_or_code || '');
          const name = String(row.worker_name || '');
          const matched = resolveWorkerByIdOrName(user, code, name);
          if (matched) {
            if ('staff_code' in row) row.staff_code = matched.staff_code;
            if ('worker_id_or_code' in row) row.worker_id_or_code = matched.staff_code;
            matchNote = `Matched existing worker ${matched.staff_code} (${matched.name})`;
          } else {
            matchNote = 'Worker not matched — verify Worker ID or exact Name before importing';
          }
        } else if (spec.id === 'manpower') {
          const cleanName = String(row.name || '').trim();
          const cleanDob = normalizeWorkerDob(row.date_of_birth);
          const cleanMob = String(row.mobile || '').replace(/\D/g, '').slice(-10);
          if (cleanDob) row.date_of_birth = cleanDob;

          const dbEval = evaluateWorkerDuplicateAgainstDb({ name: cleanName });
          duplicateStatus = dbEval.status;
          warningLabel = dbEval.warning_label;

          const notes: string[] = [];
          if (dbEval.matches.length > 0) {
            const summaryList = dbEval.matches
              .map(
                (m) =>
                  `${m.staff_code} | ${m.name} | DOB: ${m.date_of_birth || '—'} | Mobile: ${m.mobile || '—'} | ${m.location_name}`
              )
              .join('; ');
            notes.push(`${dbEval.warning_label} (${dbEval.matches.length} match): ${summaryList}`);
          }

          for (const prev of seenSheetWorkers) {
            const cmp = compareWorkerIdentity({ name: cleanName }, prev);
            if (cmp.match_type !== 'NONE') {
              duplicateStatus = cmp.match_type;
              warningLabel = cmp.warning_label;
              notes.push(`${cmp.warning_label}: Matches Sheet Row #${prev.rowNum} (${prev.name})`);
              break;
            }
          }

          seenSheetWorkers.push({ rowNum: idx + 1, name: cleanName, date_of_birth: cleanDob, mobile: cleanMob });
          if (notes.length > 0) {
            matchNote = notes.join(' | ');
          }
          if (duplicateStatus === 'POSSIBLE_DUPLICATE') {
            defaultSelected = false;
          }
        }

        return {
          _rowId: `row-${idx + 1}`,
          _selected: defaultSelected,
          _note: matchNote,
          ...(duplicateStatus ? { _duplicate_status: duplicateStatus, _warning_label: warningLabel ?? null } : {}),
          ...row,
        };
      });

      res.json({
        ok: true,
        module_id: spec.id,
        module_label: spec.label,
        source_type: sourceType,
        filename: file.originalname,
        can_commit: canCommitForUser,
        commit_kind: spec.commitKind || 'preview_only',
        needs_location: Boolean(spec.needsLocation),
        needs_contract: Boolean(spec.needsContract),
        fields: spec.fields.map((f) => ({ key: f.key, label: f.label, type: f.type, required: Boolean(f.required) })),
        rows: enrichedRows,
        warnings: extracted.warnings,
      });
    } catch (err: unknown) {
      const detail = extractGeminiErrorDetails(err);
      res.status(detail.status).json({ error: detail.message });
    }
  }
);

// ==================== 2B. RE-VALIDATE EDITED BANK ACCOUNT IMPORT PREVIEW ====================

universalImportExportRouter.post(
  '/universal-io/bank-accounts/preview-rows',
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    if (isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot import worker bank accounts.' });
      return;
    }
    const rows = Array.isArray(req.body?.rows) ? (req.body.rows as Array<Record<string, unknown>>) : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'No rows provided for preview validation.' });
      return;
    }
    if (rows.length > 500) {
      res.status(400).json({ error: 'Maximum 500 rows can be validated in one batch.' });
      return;
    }
    try {
      const bankPreview = await previewBankAccountImportRows(user, rows);
      res.json({
        ok: true,
        rows: bankPreview.rows,
        import_summary: bankPreview.summary,
        warnings: bankPreview.warnings,
      });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to validate bank import preview' });
    }
  }
);

// ==================== 3. DIRECT DOCUMENT FILE IMPORT (PDF / JPG / EXCEL) ====================

universalImportExportRouter.post(
  '/universal-io/upload-document',
  requireRole('admin', 'manager'),
  (req, res, next) => {
    upload.single('file')(req, res, (err: unknown) => {
      if (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Upload failed' });
        return;
      }
      next();
    });
  },
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const file = req.file;
    const moduleId = String(req.body?.module_id || '').trim();
    const spec = getModuleSpec(moduleId);

    if (!file) {
      res.status(400).json({ error: 'Select a PDF, JPG/PNG, or Excel file to upload.' });
      return;
    }
    if (spec.adminOnlyCommit && user.role !== 'admin') {
      res.status(403).json({ error: 'Only Admin can upload directly to this module.' });
      return;
    }

    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!validateFileMagic(file.buffer, ext)) {
      res.status(400).json({ error: 'File contents do not match the declared file type.' });
      return;
    }

    let locId = req.body?.location_id ? Number(req.body.location_id) : null;
    const conId = req.body?.contract_id ? Number(req.body.contract_id) : null;
    if (user.role === 'manager') {
      if (conId && !canAccessContract(user, conId)) {
        res.status(403).json({ error: 'You do not have access to this work order.' });
        return;
      }
      if (conId) locId = resolveContractLocationId(conId) ?? locId;
      const mgrLocs = getManagerLocationIds(user.id);
      if (locId && !mgrLocs.includes(locId)) {
        res.status(403).json({ error: 'You do not have access to this site location.' });
        return;
      }
      if (!locId && mgrLocs[0]) locId = mgrLocs[0];
    } else if (conId && !locId) {
      locId = resolveContractLocationId(conId);
    }

    if (!locId) {
      const firstLoc = db.prepare(`SELECT id FROM locations WHERE is_deleted = 0 ORDER BY id ASC LIMIT 1`).get() as { id: number } | undefined;
      locId = firstLoc?.id || null;
    }

    const storageModule: 'hr_document' | 'ration_file' | 'measurement' | 'admin_folder_doc' =
      moduleId === 'hr-documents' && ['.pdf', '.jpg', '.jpeg', '.png', '.xls', '.xlsx'].includes(ext)
        ? 'hr_document'
        : moduleId === 'ration-rent'
        ? 'ration_file'
        : moduleId === 'measurements' && ['.xls', '.xlsx'].includes(ext)
        ? 'measurement'
        : 'admin_folder_doc';

    const saved = savePrivateFile({
      file,
      module: storageModule,
      uploadedBy: user.id,
      locationId: locId,
      contractId: conId,
    });

    const now = new Date();
    const curMonth = now.getMonth() + 1;
    const curYear = now.getFullYear();
    const today = now.toISOString().slice(0, 10);
    const title = String(req.body?.title || path.basename(file.originalname, ext)).trim().slice(0, 160);
    const remarks = String(req.body?.remarks || 'Imported via Universal PDF/JPG/Excel Import').trim().slice(0, 240);

    try {
      if (moduleId === 'hr-documents' && locId) {
        db.prepare(
          `INSERT INTO hr_documents (location_id, contract_id, doc_month, doc_year, document_type, file_id, status, remarks, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, 'Submitted', ?, ?)`
        ).run(locId, conId, curMonth, curYear, title || 'Compliance Document', saved.id, remarks, user.id);
      } else if (moduleId === 'ration-rent' && locId) {
        db.prepare(
          `INSERT INTO ration_files (location_id, contract_id, file_month, file_year, file_category, file_id, remarks, status, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'Submitted', ?)`
        ).run(locId, conId, curMonth, curYear, title || 'Ration / Rent Bill', saved.id, remarks, user.id);
      } else if (moduleId === 'measurements' && locId) {
        const woNo = conId
          ? ((db.prepare(`SELECT work_order_number FROM contracts WHERE id = ?`).get(conId) as { work_order_number?: string } | undefined)?.work_order_number || '')
          : '';
        db.prepare(
          `INSERT INTO measurement_files (location_id, contract_id, work_order_number, measurement_date, work_type, sheet_title, version_number, file_id, notes, uploaded_by)
           VALUES (?, ?, ?, ?, 'Painting', ?, 1, ?, ?, ?)`
        ).run(locId, conId, woNo, today, title || file.originalname, saved.id, remarks, user.id);
      } else if (moduleId === 'document-folders' && user.role === 'admin') {
        const defaultFolder = db.prepare(`SELECT id FROM admin_folders WHERE is_deleted = 0 ORDER BY id ASC LIMIT 1`).get() as { id: number } | undefined;
        if (defaultFolder) {
          db.prepare(
            `INSERT INTO admin_folder_files (folder_id, file_id, display_name, file_ext, mime_type, size_bytes, tags, notes, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, 'imported', ?, ?)`
          ).run(defaultFolder.id, saved.id, title || file.originalname, ext, file.mimetype || 'application/octet-stream', file.size, remarks, user.id);
        }
      }

      checkpointDatabase();
      logActivity(user, 'UNIVERSAL_DOCUMENT_IMPORTED', spec.label, saved.id, `Uploaded "${file.originalname}" into ${spec.label}`);
      res.status(201).json({ ok: true, file_id: saved.id, filename: file.originalname });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save uploaded document' });
    }
  }
);

// ==================== 4. COMMIT REVIEWED ROWS INTO TARGET MODULE ====================

universalImportExportRouter.post(
  '/universal-io/commit',
  requireRole('admin', 'manager'),
  async (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const moduleId = String(req.body?.module_id || '').trim();
    const spec = getModuleSpec(moduleId);

    if (!spec.canCommit) {
      res.status(400).json({ error: `Saving imported rows is not enabled for "${spec.label}".` });
      return;
    }
    if (spec.adminOnlyCommit && user.role !== 'admin') {
      res.status(403).json({ error: `Only Admin can save imported records into ${spec.label}.` });
      return;
    }
    if (moduleId === 'bank-accounts' && isSupervisorUser(user)) {
      res.status(403).json({ error: 'Access denied: Supervisors cannot import worker bank accounts.' });
      return;
    }
    if (req.body?.confirm_import !== true) {
      res.status(400).json({ error: 'Explicit confirmation is required before saving imported rows.' });
      return;
    }

    const rows = Array.isArray(req.body?.rows) ? (req.body.rows as Array<Record<string, unknown>>) : [];
    if (rows.length === 0) {
      res.status(400).json({ error: 'Select at least one row to import.' });
      return;
    }
    if (rows.length > 500) {
      res.status(400).json({ error: 'Maximum 500 rows can be imported in one batch.' });
      return;
    }

    // Strict INSERT-only Bank Account Import path (never overwrites, updates, or deletes existing bank records)
    if (moduleId === 'bank-accounts') {
      try {
        const bankResult = await commitBankAccountImportRows(user, rows, {
          source_filename: String(req.body?.source_filename || '').trim(),
          source_type: String(req.body?.source_type || '').trim(),
        });
        if (bankResult.added_count > 0) {
          checkpointDatabase();
        }
        logActivity(
          user,
          'BANK_ACCOUNT_IMPORT_COMPLETED',
          'Worker Bank Accounts',
          undefined,
          `Bank Account Import (INSERT-only): ${bankResult.added_count} added, ${bankResult.skipped_existing_count} existing skipped, ${bankResult.manual_review_count} manual review, ${bankResult.invalid_count} invalid, ${bankResult.failed_count} failed`
        );
        const combinedIssues = [
          ...bankResult.failed_rows.map((r) => `Row #${r.row_no} (Failed): ${r.reason}`),
          ...bankResult.invalid_rows.map((r) => `Row #${r.row_no} (Invalid): ${r.reason}`),
          ...bankResult.manual_review_rows.map((r) => `Row #${r.row_no} (Manual Review): ${r.reason}`),
        ];
        res.status(bankResult.added_count > 0 ? 201 : 200).json({
          ok: true,
          strict_insert_only: true,
          inserted: bankResult.added_count,
          skipped: bankResult.skipped_existing_count + bankResult.manual_review_count + bankResult.invalid_count,
          errors: combinedIssues,
          import_result: bankResult,
        });
      } catch (err: unknown) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Bank account import failed safely' });
      }
      return;
    }

    let locId = req.body?.location_id ? Number(req.body.location_id) : null;
    const conId = req.body?.contract_id ? Number(req.body.contract_id) : null;

    if (user.role === 'manager') {
      if (conId && !canAccessContract(user, conId)) {
        res.status(403).json({ error: 'You do not have permission for the selected Work Order.' });
        return;
      }
      if (conId) locId = resolveContractLocationId(conId) ?? locId;
      const allowedLocs = getManagerLocationIds(user.id);
      if (locId && !allowedLocs.includes(locId)) {
        res.status(403).json({ error: 'You do not have permission for the selected Site Location.' });
        return;
      }
      if (!locId && allowedLocs[0]) locId = allowedLocs[0];
    } else if (conId && !locId) {
      locId = resolveContractLocationId(conId);
    }

    if (spec.needsLocation && !locId) {
      res.status(400).json({ error: 'Please select a Site Location before importing.' });
      return;
    }
    if (spec.needsContract && !conId && user.role === 'manager') {
      res.status(400).json({ error: 'Please select an assigned Work Order before importing.' });
      return;
    }

    let inserted = 0;
    let skipped = 0;
    const errors: string[] = [];

    try {
      db.transaction(() => {
        for (let idx = 0; idx < rows.length; idx++) {
          const r = rows[idx];
          const rowNo = idx + 1;

          if (moduleId === 'locations') {
            const name = String(r.name || '').trim();
            if (!name) { skipped++; continue; }
            const locDups = findTableDuplicates({ table: 'locations', column: 'name', value: name });
            if (locDups.length > 0) { skipped++; continue; }
            db.prepare(`INSERT INTO locations (name, address, work_type, is_active, created_by) VALUES (?, ?, ?, 1, ?)`)
              .run(name, String(r.address || '').trim(), String(r.work_type || 'Both').trim() || 'Both', user.id);
            inserted++;
          } else if (moduleId === 'contracts') {
            const wo = String(r.work_order_number || '').trim();
            const client = String(r.client_name || '').trim();
            if (!wo || !client) { skipped++; continue; }
            const woDups = findTableDuplicates({ table: 'contracts', column: 'work_order_number', value: wo, mode: 'code' });
            if (woDups.length > 0) { skipped++; continue; }
            const today = new Date().toISOString().slice(0, 10);
            db.prepare(
              `INSERT INTO contracts (location_id, work_order_number, client_name, contract_value, start_date, end_date, description, status, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'Active', ?)`
            ).run(
              locId,
              wo,
              client,
              parseNumeric(r.contract_value),
              normalizeIsoDate(r.start_date, true) || today,
              normalizeIsoDate(r.end_date, true) || today,
              String(r.description || '').trim(),
              user.id
            );
            inserted++;
          } else if (moduleId === 'painting') {
            const desc = String(r.work_description || '').trim();
            if (!desc) { skipped++; continue; }
            const area = parseNumeric(r.area);
            const rate = parseNumeric(r.rate);
            const amt = parseNumeric(r.amount) || Math.round(area * rate * 100) / 100;
            db.prepare(
              `INSERT INTO painting_works (location_id, contract_id, work_date, work_description, measurement_details, area, unit, quantity, rate, amount, progress_percent, daily_progress_notes, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
            ).run(
              locId,
              conId,
              normalizeIsoDate(r.work_date, true),
              desc,
              String(r.measurement_details || '').trim(),
              area,
              String(r.unit || 'Sqm').trim() || 'Sqm',
              area,
              rate,
              amt,
              Math.min(100, Math.max(0, parseNumeric(r.progress_percent))),
              user.id
            );
            inserted++;
          } else if (moduleId === 'scaffolding') {
            const mat = String(r.material_name || '').trim();
            if (!mat) { skipped++; continue; }
            const rTypeRaw = String(r.record_type || 'Erection').trim();
            const rType = ['Erection', 'Dismantling', 'Material'].includes(rTypeRaw) ? rTypeRaw : 'Erection';
            db.prepare(
              `INSERT INTO scaffolding_records (location_id, contract_id, record_date, record_type, material_name, measurement, quantity, unit, challan_number, expense_amount, progress_notes, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`
            ).run(
              locId,
              conId,
              normalizeIsoDate(r.record_date, true),
              rType,
              mat,
              String(r.measurement || '').trim(),
              parseNumeric(r.quantity),
              String(r.unit || 'Nos').trim() || 'Nos',
              String(r.challan_number || '').trim(),
              parseNumeric(r.expense_amount),
              user.id
            );
            inserted++;
          } else if (moduleId === 'materials') {
            const name = String(r.material_name || '').trim();
            const qty = parseNumeric(r.quantity);
            if (!name || qty <= 0) { skipped++; continue; }
            const unit = String(r.unit || 'Nos').trim() || 'Nos';
            const cat = String(r.category || 'General').trim() || 'General';
            const txRaw = String(r.transaction_type || 'Received').trim();
            const txType = ['Received', 'Issued', 'Returned'].includes(txRaw) ? txRaw : 'Received';
            const existingMatMatches = findTableDuplicates({
              table: 'material_items',
              column: 'name',
              value: name,
              extraWhere: [{ sql: 'location_id = ?', params: [locId] }],
              selectCols: ['unit'],
            });
            let item =
              existingMatMatches.length > 0
                ? (db
                    .prepare(`SELECT id, unit FROM material_items WHERE id = ? LIMIT 1`)
                    .get(Number(existingMatMatches[0].id)) as { id: number; unit: string } | undefined)
                : undefined;
            if (!item && normalizeEntityName(name)) {
              const code = `MAT-${Date.now().toString().slice(-5)}-${idx + 1}`;
              const ins = db
                .prepare(
                  `INSERT INTO material_items (material_code, name, category, location_id, contract_id, opening_stock, min_stock_level, unit, remarks, created_by)
                   VALUES (?, ?, ?, ?, ?, 0, 5, ?, 'Imported via Universal Import', ?)`
                )
                .run(code, name, cat, locId, conId, unit, user.id);
              item = { id: Number(ins.lastInsertRowid), unit };
            }
            if (!item) { skipped++; continue; }
            const rate = parseNumeric(r.unit_rate);
            const amt = parseNumeric(r.amount) || Math.round(qty * rate * 100) / 100;
            db.prepare(
              `INSERT INTO material_stock_transactions (material_item_id, location_id, contract_id, transaction_type, quantity, unit, unit_rate, amount, supplier_name, invoice_number, transaction_date, remarks, approval_status, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Universal Import', 'Approved', ?)`
            ).run(
              item.id,
              locId,
              conId,
              txType,
              qty,
              item.unit || unit,
              rate,
              amt,
              String(r.supplier_name || '').trim(),
              String(r.invoice_number || '').trim(),
              normalizeIsoDate(r.transaction_date, true),
              user.id
            );
            inserted++;
          } else if (moduleId === 'manpower') {
            const name = String(r.name || '').trim();
            if (!name) { skipped++; continue; }
            const dob = normalizeWorkerDob(r.date_of_birth);
            const mobile = String(r.mobile || '').replace(/\D/g, '').slice(-10);
            const dupEval = evaluateWorkerDuplicateAgainstDb({ name });
            // Only Admin is allowed to explicitly approve importing duplicate worker names; non-Admin can never override.
            const allowFlagged =
              user.role === 'admin' &&
              (Boolean(req.body?.confirm_duplicates) ||
                Boolean(r._confirm_duplicate) ||
                isAdminDuplicateOverrideAuthorized(req));
            if (dupEval.status !== 'NONE' && !allowFlagged) {
              const top = dupEval.matches[0];
              errors.push(
                `Row #${rowNo}: ${dupEval.warning_label} — "${name}" matches ${dupEval.matches.length} existing worker(s) (e.g. ${top?.staff_code || `#${top?.worker_id}`} · ${top?.location_name || 'Site'}). Skipped safely — only Admin can approve duplicate entries.`
              );
              skipped++;
              continue;
            }
            const staffCode = generateNextStaffCode();
            const ins = db.prepare(
              `INSERT INTO workers (staff_code, name, date_of_birth, mobile, father_name, work_type, designation, daily_wage, location_id, contract_id, joining_date, gate_pass_number, is_active, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
            ).run(
              staffCode,
              name,
              dob,
              mobile,
              String(r.father_name || '').trim(),
              String(r.work_type || 'General').trim() || 'General',
              String(r.designation || 'Helper').trim() || 'Helper',
              parseNumeric(r.daily_wage),
              locId,
              conId,
              normalizeIsoDate(r.joining_date, true),
              String(r.gate_pass_number || '').trim(),
              user.id
            );
            const createdWorkerId = Number(ins.lastInsertRowid);
            if (dupEval.status !== 'NONE' && dupEval.matches.length > 0) {
              for (const m of dupEval.matches) {
                upsertWorkerDuplicateReview({
                  worker_a_id: createdWorkerId,
                  worker_b_id: m.worker_id,
                  match_type: m.match_type,
                  match_reason: m.reason,
                  review_status: 'Pending',
                  review_notes: `Flagged during Universal Import (${m.reason})`,
                  reviewer: user,
                });
              }
            }
            inserted++;
          } else if (moduleId === 'attendance') {
            const worker = resolveWorkerByIdOrName(user, String(r.staff_code || ''), String(r.worker_name || ''));
            if (!worker) { errors.push(`Row #${rowNo}: Worker "${r.worker_name || r.staff_code}" not found`); skipped++; continue; }
            const attDate = normalizeIsoDate(r.attendance_date, true);
            const stRaw = String(r.status || 'Present').trim().toLowerCase();
            const status = stRaw.startsWith('h') ? 'Half-Day' : stRaw.startsWith('a') ? 'Absent' : stRaw.startsWith('l') ? 'Leave' : 'Present';
            const dup = db.prepare(`SELECT id FROM attendance WHERE worker_id = ? AND attendance_date = ? LIMIT 1`).get(worker.id, attDate);
            if (dup) { skipped++; continue; }
            const targetConId = conId || worker.contract_id;
            const woNo = targetConId
              ? ((db.prepare(`SELECT work_order_number FROM contracts WHERE id = ?`).get(targetConId) as { work_order_number?: string } | undefined)?.work_order_number || '')
              : '';
            const isApproved = user.role === 'admin' ? 1 : 0;
            db.prepare(
              `INSERT INTO attendance (worker_id, location_id, contract_id, work_order_number, attendance_date, status, working_hours, overtime_hours, wage_snapshot, remarks, is_approved, approval_status, marked_by, attendance_source)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UniversalImport')`
            ).run(
              worker.id,
              locId || worker.location_id,
              targetConId,
              woNo,
              attDate,
              status,
              parseNumeric(r.working_hours) || (status === 'Present' ? 8 : status === 'Half-Day' ? 4 : 0),
              parseNumeric(r.overtime_hours),
              worker.daily_wage || 0,
              String(r.remarks || '').trim(),
              isApproved,
              isApproved ? 'Approved' : 'Pending Approval',
              user.id
            );
            inserted++;
          } else if (moduleId === 'leave-management') {
            const worker = resolveWorkerByIdOrName(user, String(r.staff_code || ''), String(r.worker_name || ''));
            if (!worker) { errors.push(`Row #${rowNo}: Worker "${r.worker_name || r.staff_code}" not found`); skipped++; continue; }
            const fDate = normalizeIsoDate(r.from_date, true);
            const tDate = normalizeIsoDate(r.to_date, true) || fDate;
            const days = Math.max(1, Math.round((new Date(tDate).getTime() - new Date(fDate).getTime()) / 86400000) + 1);
            db.prepare(
              `INSERT INTO worker_leave_requests (worker_id, location_id, leave_type, from_date, to_date, total_days, is_half_day, reason, status, created_by)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'Pending', ?)`
            ).run(worker.id, worker.location_id, String(r.leave_type || 'Casual Leave').trim(), fDate, tDate, days, String(r.reason || '').trim(), user.id);
            inserted++;
          } else if (moduleId === 'labour-payments') {
            const worker = resolveWorkerByIdOrName(user, String(r.staff_code || ''), String(r.worker_name || ''));
            const amt = parseNumeric(r.amount);
            if (!worker || amt <= 0) { errors.push(`Row #${rowNo}: Valid worker & positive amount required`); skipped++; continue; }
            const ptRaw = String(r.payment_type || 'Wage').trim();
            const pType = ['Wage', 'Advance', 'Recovery'].includes(ptRaw) ? ptRaw : 'Wage';
            db.prepare(
              `INSERT INTO labour_payments (worker_id, location_id, contract_id, payment_date, amount, payment_mode, payment_type, reference_no, remarks, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              worker.id,
              locId || worker.location_id,
              conId || worker.contract_id,
              normalizeIsoDate(r.payment_date, true),
              amt,
              String(r.payment_mode || 'Cash').trim() || 'Cash',
              pType,
              String(r.reference_no || '').trim(),
              String(r.remarks || '').trim(),
              user.id
            );
            inserted++;
          } else if (moduleId === 'expenses') {
            const desc = String(r.description || '').trim();
            const amt = parseNumeric(r.amount);
            const expDate = normalizeIsoDate(r.expense_date, true);
            if (!desc || amt <= 0) { skipped++; continue; }
            const vendor = String(r.vendor_name || '').trim();
            const fp = buildExpenseFingerprint({ locationId: locId, expenseDate: expDate, amount: amt, vendorName: vendor, description: desc });
            const dup = db.prepare(`SELECT id FROM expenses WHERE fingerprint = ? AND is_deleted = 0 AND status != 'Reversed' LIMIT 1`).get(fp);
            if (dup) { skipped++; continue; }
            const status = user.role === 'admin' ? 'Approved' : 'Pending';
            db.prepare(
              `INSERT INTO expenses (voucher_number, location_id, contract_id, expense_date, category, vendor_name, spent_by, description, amount, payment_mode, deduct_from_salary, status, source, fingerprint, approved_by, approved_at, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'UniversalImport', ?, ?, ?, ?)`
            ).run(
              String(r.voucher_number || '').trim() || generateNextVoucher(),
              locId,
              conId,
              expDate,
              String(r.category || 'Site Expenses').trim() || 'Site Expenses',
              vendor,
              user.full_name,
              desc,
              amt,
              String(r.payment_mode || 'Cash').trim() || 'Cash',
              status,
              fp,
              status === 'Approved' ? user.id : null,
              status === 'Approved' ? new Date().toISOString() : null,
              user.id
            );
            inserted++;
          } else if (moduleId === 'site-financials') {
            if (user.role !== 'admin') { errors.push('Only Admin can import Customer Receipts'); skipped++; continue; }
            const rNo = String(r.receipt_number || '').trim();
            const amt = parseNumeric(r.amount);
            if (!rNo || amt <= 0 || !conId) { errors.push(`Row #${rowNo}: Receipt No, positive amount & Work Order required`); skipped++; continue; }
            const dup = db.prepare(`SELECT id FROM customer_receipts WHERE LOWER(TRIM(receipt_number)) = LOWER(?) AND is_deleted = 0 LIMIT 1`).get(rNo);
            if (dup) { skipped++; continue; }
            db.prepare(
              `INSERT INTO customer_receipts (receipt_number, receipt_date, location_id, contract_id, amount, payment_mode, bank_reference, remarks, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              rNo,
              normalizeIsoDate(r.receipt_date, true),
              locId,
              conId,
              amt,
              String(r.payment_mode || 'Bank Transfer').trim(),
              String(r.bank_reference || '').trim(),
              String(r.remarks || '').trim(),
              user.id
            );
            inserted++;
          } else if (moduleId === 'ra-bills') {
            const billNo = String(r.bill_number || '').trim();
            const billAmt = parseNumeric(r.bill_amount);
            if (!billNo || billAmt <= 0 || !conId) { errors.push(`Row #${rowNo}: Bill No, amount & Work Order required`); skipped++; continue; }
            const dup = db.prepare(`SELECT id FROM ra_bills WHERE LOWER(TRIM(bill_number)) = LOWER(?) AND is_deleted = 0 LIMIT 1`).get(billNo);
            if (dup) { skipped++; continue; }
            const apprAmt = parseNumeric(r.approved_amount);
            const recAmt = parseNumeric(r.received_amount);
            const status = recAmt >= (apprAmt || billAmt) ? 'Received' : recAmt > 0 ? 'Partially Received' : 'Submitted';
            db.prepare(
              `INSERT INTO ra_bills (contract_id, location_id, bill_number, bill_period, submission_date, bill_amount, approved_amount, received_amount, status, remarks, created_by)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              conId,
              locId,
              billNo,
              String(r.bill_period || '').trim(),
              normalizeIsoDate(r.submission_date, true),
              billAmt,
              apprAmt,
              recAmt,
              status,
              String(r.remarks || '').trim(),
              user.id
            );
            inserted++;
          } else if (moduleId === 'acc-rooms') {
            const roomCode = String(r.room_code || '').trim();
            if (!roomCode) { skipped++; continue; }
            const dup = db.prepare(`SELECT id FROM accommodation_rooms WHERE is_deleted = 0 AND location_id = ? AND LOWER(TRIM(room_code)) = LOWER(?) LIMIT 1`).get(locId, roomCode);
            if (dup) { skipped++; continue; }
            db.prepare(
              `INSERT INTO accommodation_rooms (room_code, room_name, location_id, contract_id, address, capacity, status, monthly_rent, landlord_name, landlord_contact, created_by, created_by_name)
               VALUES (?, ?, ?, ?, ?, ?, 'Active', ?, ?, ?, ?, ?)`
            ).run(
              roomCode,
              String(r.room_name || roomCode).trim(),
              locId,
              conId,
              String(r.address || '').trim(),
              Math.max(1, Math.round(parseNumeric(r.capacity) || 4)),
              parseNumeric(r.monthly_rent),
              String(r.landlord_name || '').trim(),
              String(r.landlord_contact || '').trim(),
              user.id,
              user.full_name
            );
            inserted++;
          } else if (moduleId === 'acc-rent') {
            const roomCode = String(r.room_code || '').trim();
            const room = db.prepare(`SELECT id, landlord_name, landlord_contact FROM accommodation_rooms WHERE is_deleted = 0 AND location_id = ? AND LOWER(TRIM(room_code)) = LOWER(?) LIMIT 1`).get(locId, roomCode) as
              | { id: number; landlord_name: string; landlord_contact: string }
              | undefined;
            if (!room) { errors.push(`Row #${rowNo}: Room "${roomCode}" not found at selected site`); skipped++; continue; }
            const month = Math.min(12, Math.max(1, Math.round(parseNumeric(r.rent_month) || new Date().getMonth() + 1)));
            const year = Math.round(parseNumeric(r.rent_year) || new Date().getFullYear());
            const rent = parseNumeric(r.monthly_rent);
            const paid = parseNumeric(r.amount_paid);
            const bal = Math.max(0, Math.round((rent - paid) * 100) / 100);
            const status = bal <= 0 && rent > 0 ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Pending';
            const dueDate = `${year}-${String(month).padStart(2, '0')}-05`;
            db.prepare(
              `INSERT INTO accommodation_rent_records (room_id, location_id, contract_id, rent_month, rent_year, monthly_rent, due_date, payment_date, status, amount_paid, balance_due, landlord_name, landlord_contact, remarks, created_by, created_by_name)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              room.id,
              locId,
              conId,
              month,
              year,
              rent,
              dueDate,
              normalizeIsoDate(r.payment_date, false),
              status,
              paid,
              bal,
              room.landlord_name || '',
              room.landlord_contact || '',
              String(r.remarks || '').trim(),
              user.id,
              user.full_name
            );
            inserted++;
          } else if (moduleId === 'acc-kitchen') {
            const itemName = String(r.item_name || '').trim();
            const qty = parseNumeric(r.quantity);
            if (!itemName) { skipped++; continue; }
            const existing = db.prepare(`SELECT id, current_stock, purchased_qty FROM kitchen_inventory_items WHERE is_deleted = 0 AND location_id = ? AND LOWER(TRIM(item_name)) = LOWER(?) LIMIT 1`).get(locId, itemName) as
              | { id: number; current_stock: number; purchased_qty: number }
              | undefined;
            if (existing) {
              db.prepare(
                `UPDATE kitchen_inventory_items
                 SET purchased_qty = purchased_qty + ?, current_stock = current_stock + ?, last_unit_price = CASE WHEN ? > 0 THEN ? ELSE last_unit_price END,
                     updated_by = ?, updated_by_name = ?, updated_at = datetime('now')
                 WHERE id = ?`
              ).run(qty, qty, parseNumeric(r.last_unit_price), parseNumeric(r.last_unit_price), user.id, user.full_name, existing.id);
            } else {
              db.prepare(
                `INSERT INTO kitchen_inventory_items (location_id, contract_id, item_name, category, unit, opening_stock, purchased_qty, consumed_qty, current_stock, min_stock_level, last_unit_price, default_supplier, notes, created_by, created_by_name)
                 VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 5, ?, ?, ?, ?, ?)`
              ).run(
                locId,
                conId,
                itemName,
                String(r.category || 'Ration & Groceries').trim(),
                String(r.unit || 'KG').trim(),
                qty,
                qty,
                parseNumeric(r.last_unit_price),
                String(r.default_supplier || '').trim(),
                String(r.notes || '').trim(),
                user.id,
                user.full_name
              );
            }
            inserted++;
          } else if (moduleId === 'acc-cylinders') {
            const cylType = String(r.cylinder_type || '19 KG Commercial LPG').trim();
            const fullC = Math.max(0, Math.round(parseNumeric(r.full_count)));
            const useC = Math.max(0, Math.round(parseNumeric(r.in_use_count)));
            const emptyC = Math.max(0, Math.round(parseNumeric(r.empty_count)));
            db.prepare(
              `INSERT INTO lpg_cylinders (location_id, contract_id, cylinder_type, full_count, in_use_count, empty_count, refill_pending_count, min_full_alert, last_cost, supplier, notes, created_by, created_by_name)
               VALUES (?, ?, ?, ?, ?, ?, 0, 2, ?, ?, ?, ?, ?)`
            ).run(
              locId,
              conId,
              cylType,
              fullC,
              useC,
              emptyC,
              parseNumeric(r.last_cost),
              String(r.supplier || '').trim(),
              String(r.notes || '').trim(),
              user.id,
              user.full_name
            );
            inserted++;
          } else {
            // Save imported rows for document/report/overview/custom modules into universal_imported_records
            ensureUniversalImportedRecordsTable();
            const sourceFilename = String(req.body?.source_filename || '').trim().slice(0, 200);
            const sourceType = String(req.body?.source_type || '').trim().slice(0, 30);
            const recDate = normalizeIsoDate(
              r.date || r.expiry_date || r.work_date || r.expense_date || r.attendance_date || '',
              true
            );
            const titleVal = String(
              r.title || r.worker_name || r.document_type || r.sheet_title || r.file_category || r.display_name || r.name || ''
            )
              .trim()
              .slice(0, 200);
            const refVal = String(r.reference || r.document_number || r.work_type || '').trim().slice(0, 120);
            const descVal = String(r.description || r.remarks || r.notes || '').trim().slice(0, 500);
            const amtVal = parseNumeric(r.amount_or_qty ?? r.amount ?? 0);
            const statusVal = String(r.status || 'Imported').trim().slice(0, 80);
            const rowJson = JSON.stringify(r);
            const fp = `${moduleId}|${locId || 0}|${conId || 0}|${recDate}|${titleVal.toLowerCase()}|${refVal.toLowerCase()}|${descVal.toLowerCase()}|${amtVal}`;
            if (!titleVal && !descVal && !refVal && amtVal === 0) {
              skipped++;
              continue;
            }
            const dup = db
              .prepare(
                `SELECT id FROM universal_imported_records WHERE module_id = ? AND row_fingerprint = ? AND is_deleted = 0 LIMIT 1`
              )
              .get(moduleId, fp);
            if (dup) {
              skipped++;
              continue;
            }
            db.prepare(
              `INSERT INTO universal_imported_records
                 (module_id, module_label, location_id, contract_id, source_filename, source_type, record_date, title, reference_no, description, amount_or_qty, status, row_json, row_fingerprint, imported_by, imported_by_name)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(
              moduleId,
              spec.label,
              locId,
              conId,
              sourceFilename,
              sourceType,
              recDate,
              titleVal || spec.label,
              refVal,
              descVal,
              amtVal,
              statusVal,
              rowJson,
              fp,
              user.id,
              user.full_name
            );
            inserted++;
          }
        }
      })();

      checkpointDatabase();
      logActivity(
        user,
        'UNIVERSAL_ROWS_IMPORTED',
        spec.label,
        moduleId,
        `Saved ${inserted} imported row(s) (${skipped} skipped) into ${spec.label} via Universal PDF/JPG/Excel Import`
      );
      res.status(201).json({ ok: true, inserted, skipped, errors: errors.slice(0, 15) });
    } catch (err: unknown) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save imported rows' });
    }
  }
);

// ==================== 4B. VIEW & MANAGE SAVED IMPORTED RECORDS ====================

universalImportExportRouter.get('/universal-io/saved/:moduleId', (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const moduleId = String(req.params.moduleId || '').trim();
  const reqConId = req.query.contract_id ? Number(req.query.contract_id) : null;
  if (user.role === 'staff') {
    res.json({ ok: true, records: [] });
    return;
  }
  if (user.role !== 'admin' && reqConId && !canAccessContract(user, reqConId)) {
    res.status(403).json({ error: 'Access denied to this work order.' });
    return;
  }

  ensureUniversalImportedRecordsTable();
  const params: unknown[] = [moduleId];
  let where = `r.module_id = ? AND r.is_deleted = 0`;
  if (user.role !== 'admin') {
    const allowedLocs = getManagerLocationIds(user.id);
    if (allowedLocs.length > 0) {
      where += ` AND (r.location_id IS NULL OR r.location_id IN (${allowedLocs.map(() => '?').join(',')}))`;
      params.push(...allowedLocs);
    } else {
      where += ` AND r.imported_by = ?`;
      params.push(user.id);
    }
  }
  if (reqConId) {
    where += ` AND (r.contract_id = ? OR r.contract_id IS NULL)`;
    params.push(reqConId);
  }

  const records = db
    .prepare(
      `SELECT r.id, r.module_id, r.module_label, r.location_id, l.name as location_name,
              r.contract_id, c.work_order_number, r.source_filename, r.source_type,
              r.record_date, r.title, r.reference_no, r.description, r.amount_or_qty,
              r.status, r.row_json, r.imported_by_name, r.created_at
       FROM universal_imported_records r
       LEFT JOIN locations l ON l.id = r.location_id
       LEFT JOIN contracts c ON c.id = r.contract_id
       WHERE ${where}
       ORDER BY r.id DESC
       LIMIT 300`
    )
    .all(...params);

  res.json({ ok: true, records });
});

universalImportExportRouter.delete(
  '/universal-io/saved/:id',
  requireRole('admin'),
  (req: AuthedRequest, res: Response) => {
    const user = req.user!;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid record ID.' });
      return;
    }
    ensureUniversalImportedRecordsTable();
    const row = db
      .prepare(`SELECT id, module_label, title FROM universal_imported_records WHERE id = ? AND is_deleted = 0`)
      .get(id) as { id: number; module_label: string; title: string } | undefined;
    if (!row) {
      res.status(404).json({ error: 'Imported record not found.' });
      return;
    }
    db.prepare(`UPDATE universal_imported_records SET is_deleted = 1 WHERE id = ?`).run(id);
    checkpointDatabase();
    logActivity(user, 'UNIVERSAL_IMPORT_DELETED', row.module_label || 'Import', id, `Deleted saved import "${row.title}"`);
    res.json({ ok: true });
  }
);

// ==================== 5. UNIVERSAL MODULE EXPORT (EVERY SINGLE MODULE IN GK CMS) ====================

universalImportExportRouter.get('/universal-io/export/:moduleId', (req: AuthedRequest, res: Response) => {
  const user = req.user!;
  const isAdmin = user.role === 'admin';
  const moduleId = String(req.params.moduleId || '').trim();
  const reqConId = req.query.contract_id ? Number(req.query.contract_id) : null;

  if (!isAdmin && reqConId && !canAccessContract(user, reqConId)) {
    res.status(403).json({ error: 'Access denied to this work order.' });
    return;
  }

  const adminOnlyModules = new Set([
    'users',
    'supervisors',
    'permissions-assignments',
    'audit-backup',
    'archived-files',
    'system-health',
    'document-folders',
    'attendance-approval',
    'attendance-suite',
    'biometric-attendance',
    'wo-attendance-assignment',
  ]);
  if (adminOnlyModules.has(moduleId) && !isAdmin) {
    res.status(403).json({ error: 'Admin access required to export this module.' });
    return;
  }

  const woFilter = (col: string, params: unknown[]) => {
    let clause = isAdmin ? '1=1' : buildWorkOrderScopeSql(user, col, params);
    if (reqConId) {
      clause += ` AND ${col} = ?`;
      params.push(reqConId);
    }
    return clause;
  };

  const today = new Date().toISOString().slice(0, 10);
  let title = `M/s Gulshan Kumar — ${getModuleSpec(moduleId).label}`;
  let subtitle = `Exported on ${today} by ${user.full_name}`;
  let filenameBase = `gk-cms-${moduleId}-${today}`;
  let sheetName = getModuleSpec(moduleId).label.slice(0, 30);
  let columns: string[] = [];
  let rows: Array<Array<string | number>> = [];

  try {
    if (moduleId === 'locations') {
      const params: unknown[] = [];
      const locScope = isAdmin ? '1=1' : (() => {
        const ids = getManagerLocationIds(user.id);
        if (ids.length === 0) return '1=0';
        params.push(...ids);
        return `l.id IN (${ids.map(() => '?').join(',')})`;
      })();
      const data = db.prepare(`SELECT l.id, l.name, l.address, l.work_type, l.is_active, l.created_at FROM locations l WHERE l.is_deleted = 0 AND ${locScope} ORDER BY l.name`).all(...params) as Array<Record<string, unknown>>;
      columns = ['ID', 'Site Name', 'Address', 'Work Type', 'Status', 'Created At'];
      rows = data.map((r) => [Number(r.id), String(r.name || ''), String(r.address || ''), String(r.work_type || ''), r.is_active ? 'Active' : 'Inactive', String(r.created_at || '')]);
    } else if (moduleId === 'contracts') {
      const params: unknown[] = [];
      const clause = woFilter('c.id', params);
      const data = db.prepare(
        `SELECT c.work_order_number, c.client_name, l.name as location_name, c.contract_value, c.start_date, c.end_date, c.status, c.description
         FROM contracts c JOIN locations l ON l.id = c.location_id
         WHERE c.is_deleted = 0 AND ${clause} ORDER BY c.id DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = isAdmin
        ? ['Work Order No', 'Client', 'Site', 'Contract Value (INR)', 'Start Date', 'End Date', 'Status', 'Description']
        : ['Work Order No', 'Client', 'Site', 'Start Date', 'End Date', 'Status', 'Description'];
      rows = data.map((r) =>
        isAdmin
          ? [String(r.work_order_number || ''), String(r.client_name || ''), String(r.location_name || ''), Number(r.contract_value || 0), String(r.start_date || ''), String(r.end_date || ''), String(r.status || ''), String(r.description || '')]
          : [String(r.work_order_number || ''), String(r.client_name || ''), String(r.location_name || ''), String(r.start_date || ''), String(r.end_date || ''), String(r.status || ''), String(r.description || '')]
      );
    } else if (moduleId === 'painting') {
      const params: unknown[] = [];
      const clause = woFilter('p.contract_id', params);
      const data = db.prepare(
        `SELECT p.work_date, l.name as location_name, c.work_order_number, p.work_description, p.measurement_details, p.area, p.unit, p.rate, p.amount, p.progress_percent
         FROM painting_works p LEFT JOIN locations l ON l.id = p.location_id LEFT JOIN contracts c ON c.id = p.contract_id
         WHERE p.is_deleted = 0 AND ${clause} ORDER BY p.work_date DESC, p.id DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Site', 'Work Order', 'Description', 'Measurement', 'Area', 'Unit', 'Rate', 'Amount (INR)', 'Progress %'];
      rows = data.map((r) => [String(r.work_date || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.work_description || ''), String(r.measurement_details || ''), Number(r.area || 0), String(r.unit || ''), Number(r.rate || 0), Number(r.amount || 0), Number(r.progress_percent || 0)]);
    } else if (moduleId === 'scaffolding') {
      const params: unknown[] = [];
      const clause = woFilter('s.contract_id', params);
      const data = db.prepare(
        `SELECT s.record_date, l.name as location_name, c.work_order_number, s.record_type, s.material_name, s.measurement, s.quantity, s.unit, s.challan_number, s.expense_amount
         FROM scaffolding_records s LEFT JOIN locations l ON l.id = s.location_id LEFT JOIN contracts c ON c.id = s.contract_id
         WHERE s.is_deleted = 0 AND ${clause} ORDER BY s.record_date DESC, s.id DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Site', 'Work Order', 'Type', 'Material', 'Measurement', 'Qty', 'Unit', 'Challan', 'Amount (INR)'];
      rows = data.map((r) => [String(r.record_date || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.record_type || ''), String(r.material_name || ''), String(r.measurement || ''), Number(r.quantity || 0), String(r.unit || ''), String(r.challan_number || ''), Number(r.expense_amount || 0)]);
    } else if (moduleId === 'materials') {
      const params: unknown[] = [];
      const clause = woFilter('mi.contract_id', params);
      const data = db.prepare(
        `SELECT mi.material_code, mi.name, mi.category, l.name as location_name, mi.opening_stock, mi.min_stock_level, mi.unit,
                COALESCE((SELECT SUM(CASE WHEN t.transaction_type IN ('Received','Returned','Transfer In') THEN t.quantity WHEN t.transaction_type IN ('Issued','Transfer Out') THEN -t.quantity WHEN t.transaction_type='Adjustment' THEN t.quantity ELSE 0 END) FROM material_stock_transactions t WHERE t.material_item_id = mi.id AND t.is_deleted = 0), 0) as delta
         FROM material_items mi JOIN locations l ON l.id = mi.location_id
         WHERE mi.is_deleted = 0 AND ${clause} ORDER BY l.name, mi.name`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Code', 'Material Name', 'Category', 'Site', 'Opening Stock', 'Available Balance', 'Min Stock', 'Unit'];
      rows = data.map((r) => {
        const avail = Math.round((Number(r.opening_stock || 0) + Number(r.delta || 0)) * 100) / 100;
        return [String(r.material_code || ''), String(r.name || ''), String(r.category || ''), String(r.location_name || ''), Number(r.opening_stock || 0), avail, Number(r.min_stock_level || 0), String(r.unit || '')];
      });
    } else if (moduleId === 'manpower') {
      const params: unknown[] = [];
      const clause = user.role === 'staff' ? (() => { params.push(user.worker_id || -1); return 'w.id = ?'; })() : woFilter('w.contract_id', params);
      const data = db.prepare(
        `SELECT w.staff_code, w.name, w.mobile, w.work_type, w.designation, w.daily_wage, l.name as location_name, c.work_order_number, w.joining_date, w.gate_pass_number, w.is_active
         FROM workers w LEFT JOIN locations l ON l.id = w.location_id LEFT JOIN contracts c ON c.id = w.contract_id
         WHERE w.is_deleted = 0 AND ${clause} ORDER BY w.staff_code ASC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Worker ID', 'Name', 'Mobile', 'Work Type', 'Designation', 'Daily Wage (INR)', 'Site', 'Work Order', 'Joining Date', 'Gate Pass', 'Status'];
      rows = data.map((r) => [String(r.staff_code || ''), String(r.name || ''), String(r.mobile || ''), String(r.work_type || ''), String(r.designation || ''), Number(r.daily_wage || 0), String(r.location_name || ''), String(r.work_order_number || ''), String(r.joining_date || ''), String(r.gate_pass_number || ''), r.is_active ? 'Active' : 'Inactive']);
    } else if (moduleId === 'bank-accounts') {
      const params: unknown[] = [];
      const clause = user.role === 'staff' ? (() => { params.push(user.worker_id || -1); return 'w.id = ?'; })() : woFilter('w.contract_id', params);
      const data = db.prepare(
        `SELECT w.staff_code, w.name as worker_name, b.account_holder_name, b.bank_name, b.account_number_masked, b.ifsc_code, b.branch_name, b.verification_status, l.name as location_name
         FROM worker_bank_accounts b JOIN workers w ON w.id = b.worker_id LEFT JOIN locations l ON l.id = b.location_id
         WHERE b.is_deleted = 0 AND w.is_deleted = 0 AND ${clause} ORDER BY w.staff_code`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Worker ID', 'Worker Name', 'Account Holder', 'Bank Name', 'Account (Masked)', 'IFSC', 'Branch', 'Verification', 'Site'];
      rows = data.map((r) => [String(r.staff_code || ''), String(r.worker_name || ''), String(r.account_holder_name || ''), String(r.bank_name || ''), String(r.account_number_masked || ''), String(r.ifsc_code || ''), String(r.branch_name || ''), String(r.verification_status || ''), String(r.location_name || '')]);
    } else if (moduleId === 'attendance' || moduleId === 'attendance-approval' || moduleId === 'attendance-suite' || moduleId === 'selfie-punch' || moduleId === 'biometric-attendance' || moduleId === 'wo-attendance-assignment') {
      const params: unknown[] = [];
      const clause = user.role === 'staff' ? (() => { params.push(user.worker_id || -1); return 'a.worker_id = ?'; })() : woFilter('a.contract_id', params);
      const data = db.prepare(
        `SELECT a.attendance_date, w.staff_code, w.name as worker_name, l.name as location_name, a.work_order_number, a.status, a.working_hours, a.overtime_hours, a.wage_snapshot, a.approval_status, a.attendance_source
         FROM attendance a JOIN workers w ON w.id = a.worker_id LEFT JOIN locations l ON l.id = a.location_id
         WHERE ${clause} ORDER BY a.attendance_date DESC, w.staff_code ASC LIMIT 1000`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Worker ID', 'Worker Name', 'Site', 'Work Order', 'Status', 'Hours', 'OT Hours', 'Wage Rate', 'Approval', 'Source'];
      rows = data.map((r) => [String(r.attendance_date || ''), String(r.staff_code || ''), String(r.worker_name || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.status || ''), Number(r.working_hours || 0), Number(r.overtime_hours || 0), Number(r.wage_snapshot || 0), String(r.approval_status || ''), String(r.attendance_source || '')]);
    } else if (moduleId === 'leave-management') {
      const params: unknown[] = [];
      const clause = user.role === 'staff' ? (() => { params.push(user.worker_id || -1); return 'lr.worker_id = ?'; })() : woFilter('w.contract_id', params);
      const data = db.prepare(
        `SELECT w.staff_code, w.name as worker_name, lr.leave_type, lr.from_date, lr.to_date, lr.total_days, lr.status, lr.reason
         FROM worker_leave_requests lr LEFT JOIN workers w ON w.id = lr.worker_id
         WHERE lr.is_deleted = 0 AND ${clause} ORDER BY lr.from_date DESC LIMIT 500`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Worker ID', 'Worker Name', 'Leave Type', 'From Date', 'To Date', 'Days', 'Status', 'Reason'];
      rows = data.map((r) => [String(r.staff_code || ''), String(r.worker_name || ''), String(r.leave_type || ''), String(r.from_date || ''), String(r.to_date || ''), Number(r.total_days || 0), String(r.status || ''), String(r.reason || '')]);
    } else if (moduleId === 'labour-payments') {
      const params: unknown[] = [];
      const clause = user.role === 'staff' ? (() => { params.push(user.worker_id || -1); return 'lp.worker_id = ?'; })() : woFilter('COALESCE(lp.contract_id, w.contract_id)', params);
      const data = db.prepare(
        `SELECT lp.payment_date, w.staff_code, w.name as worker_name, lp.payment_type, lp.amount, lp.payment_mode, lp.reference_no, l.name as location_name, lp.remarks
         FROM labour_payments lp JOIN workers w ON w.id = lp.worker_id LEFT JOIN locations l ON l.id = lp.location_id
         WHERE lp.is_deleted = 0 AND ${clause} ORDER BY lp.payment_date DESC LIMIT 1000`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Worker ID', 'Worker Name', 'Type', 'Amount (INR)', 'Mode', 'Reference', 'Site', 'Remarks'];
      rows = data.map((r) => [String(r.payment_date || ''), String(r.staff_code || ''), String(r.worker_name || ''), String(r.payment_type || ''), Number(r.amount || 0), String(r.payment_mode || ''), String(r.reference_no || ''), String(r.location_name || ''), String(r.remarks || '')]);
    } else if (moduleId === 'payroll') {
      const params: unknown[] = [];
      const clause = woFilter('pr.contract_id', params);
      const data = db.prepare(
        `SELECT pr.payroll_month, l.name as location_name, c.work_order_number, pr.status, pr.total_workers, pr.total_gross, pr.total_pf_employee, pr.total_esi_employee, pr.total_net_payable
         FROM payroll_runs pr LEFT JOIN locations l ON l.id = pr.location_id LEFT JOIN contracts c ON c.id = pr.contract_id
         WHERE pr.is_deleted = 0 AND ${clause} ORDER BY pr.payroll_month DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Month', 'Site', 'Work Order', 'Status', 'Workers', 'Total Gross (INR)', 'PF (Emp)', 'ESI (Emp)', 'Net Payable (INR)'];
      rows = data.map((r) => [String(r.payroll_month || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.status || ''), Number(r.total_workers || 0), Number(r.total_gross || 0), Number(r.total_pf_employee || 0), Number(r.total_esi_employee || 0), Number(r.total_net_payable || 0)]);
    } else if (moduleId === 'expenses') {
      const params: unknown[] = [];
      const clause = woFilter('e.contract_id', params);
      const data = db.prepare(
        `SELECT e.expense_date, e.voucher_number, l.name as location_name, c.work_order_number, e.category, e.vendor_name, e.description, e.amount, e.payment_mode, e.status
         FROM expenses e LEFT JOIN locations l ON l.id = e.location_id LEFT JOIN contracts c ON c.id = e.contract_id
         WHERE e.is_deleted = 0 AND ${clause} ORDER BY e.expense_date DESC LIMIT 1000`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Voucher', 'Site', 'Work Order', 'Category', 'Vendor', 'Description', 'Amount (INR)', 'Mode', 'Status'];
      rows = data.map((r) => [String(r.expense_date || ''), String(r.voucher_number || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.category || ''), String(r.vendor_name || ''), String(r.description || ''), Number(r.amount || 0), String(r.payment_mode || ''), String(r.status || '')]);
    } else if (moduleId === 'ra-bills') {
      const params: unknown[] = [];
      const clause = woFilter('rb.contract_id', params);
      const data = db.prepare(
        `SELECT rb.bill_number, rb.bill_period, rb.submission_date, l.name as location_name, c.work_order_number, rb.bill_amount, rb.approved_amount, rb.received_amount, rb.status
         FROM ra_bills rb LEFT JOIN locations l ON l.id = rb.location_id LEFT JOIN contracts c ON c.id = rb.contract_id
         WHERE rb.is_deleted = 0 AND ${clause} ORDER BY rb.submission_date DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Bill No', 'Period', 'Submission Date', 'Site', 'Work Order', 'Bill Amount (INR)', 'Approved (INR)', 'Received (INR)', 'Status'];
      rows = data.map((r) => [String(r.bill_number || ''), String(r.bill_period || ''), String(r.submission_date || ''), String(r.location_name || ''), String(r.work_order_number || ''), Number(r.bill_amount || 0), Number(r.approved_amount || 0), Number(r.received_amount || 0), String(r.status || '')]);
    } else if (moduleId === 'bank-statements') {
      const params: unknown[] = [];
      const clause = woFilter('bt.contract_id', params);
      const data = db.prepare(
        `SELECT bt.tx_date, bt.bank_account, bt.tx_reference, bt.description, bt.debit, bt.credit, bt.tx_type, bt.suggested_category, bt.status, l.name as location_name
         FROM bank_transactions bt LEFT JOIN locations l ON l.id = bt.location_id
         WHERE bt.is_deleted = 0 AND ${clause} ORDER BY bt.tx_date DESC LIMIT 1000`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Bank Account', 'Reference', 'Description', 'Debit (INR)', 'Credit (INR)', 'Type', 'Category', 'Status', 'Site'];
      rows = data.map((r) => [String(r.tx_date || ''), String(r.bank_account || ''), String(r.tx_reference || ''), String(r.description || ''), Number(r.debit || 0), Number(r.credit || 0), String(r.tx_type || ''), String(r.suggested_category || ''), String(r.status || ''), String(r.location_name || '')]);
    } else if (moduleId === 'site-financials' || moduleId === 'dashboard' || moduleId === 'reports' || moduleId === 'supervisor-dashboard') {
      const params: unknown[] = [];
      const clause = woFilter('c.id', params);
      const data = db.prepare(
        `SELECT c.work_order_number, c.client_name, l.name as location_name, c.status,
                COALESCE((SELECT SUM(rb.received_amount) FROM ra_bills rb WHERE rb.contract_id = c.id AND rb.is_deleted = 0 AND rb.status != 'Reversed'), 0) +
                COALESCE((SELECT SUM(cr.amount) FROM customer_receipts cr WHERE cr.contract_id = c.id AND cr.is_deleted = 0 AND cr.ra_bill_id IS NULL), 0) as total_income,
                COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.contract_id = c.id AND e.is_deleted = 0 AND e.status = 'Approved'), 0) as expenses,
                COALESCE((SELECT SUM(lp.amount) FROM labour_payments lp JOIN workers w ON w.id = lp.worker_id WHERE COALESCE(lp.contract_id, w.contract_id) = c.id AND lp.is_deleted = 0 AND lp.payment_type IN ('Wage','Advance')), 0) as labour_paid,
                COALESCE((SELECT SUM(pr.total_net_payable) FROM payroll_runs pr WHERE pr.contract_id = c.id AND pr.is_deleted = 0 AND pr.status IN ('Approved','Paid')), 0) as payroll_paid
         FROM contracts c JOIN locations l ON l.id = c.location_id
         WHERE c.is_deleted = 0 AND l.is_deleted = 0 AND ${clause} ORDER BY l.name, c.work_order_number`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Work Order', 'Client', 'Site', 'Status', 'Total Income (INR)', 'Approved Expenses (INR)', 'Labour Paid (INR)', 'Payroll Paid (INR)', 'Net P&L (INR)'];
      rows = data.map((r) => {
        const inc = Number(r.total_income || 0);
        const exp = Number(r.expenses || 0);
        const lab = Number(r.labour_paid || 0);
        const pay = Number(r.payroll_paid || 0);
        return [String(r.work_order_number || ''), String(r.client_name || ''), String(r.location_name || ''), String(r.status || ''), inc, exp, lab, pay, Math.round((inc - exp - lab - pay) * 100) / 100];
      });
    } else if (moduleId === 'acc-rooms' || moduleId === 'acc-reports') {
      const params: unknown[] = [];
      const locIds = isAdmin ? [] : getManagerLocationIds(user.id);
      const locClause = isAdmin ? '1=1' : locIds.length > 0 ? (() => { params.push(...locIds); return `ar.location_id IN (${locIds.map(() => '?').join(',')})`; })() : '1=0';
      const conClause = reqConId ? (() => { params.push(reqConId); return ' AND ar.contract_id = ?'; })() : '';
      const data = db.prepare(
        `SELECT ar.room_code, ar.room_name, l.name as location_name, ar.capacity, ar.monthly_rent, ar.landlord_name, ar.landlord_contact, ar.status
         FROM accommodation_rooms ar JOIN locations l ON l.id = ar.location_id
         WHERE ar.is_deleted = 0 AND ${locClause}${conClause} ORDER BY l.name, ar.room_code`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Room Code', 'Room Name', 'Site', 'Capacity', 'Monthly Rent (INR)', 'Landlord', 'Contact', 'Status'];
      rows = data.map((r) => [String(r.room_code || ''), String(r.room_name || ''), String(r.location_name || ''), Number(r.capacity || 0), Number(r.monthly_rent || 0), String(r.landlord_name || ''), String(r.landlord_contact || ''), String(r.status || '')]);
    } else if (moduleId === 'acc-rent') {
      const params: unknown[] = [];
      const locIds = isAdmin ? [] : getManagerLocationIds(user.id);
      const locClause = isAdmin ? '1=1' : locIds.length > 0 ? (() => { params.push(...locIds); return `rr.location_id IN (${locIds.map(() => '?').join(',')})`; })() : '1=0';
      const conClause = reqConId ? (() => { params.push(reqConId); return ' AND rr.contract_id = ?'; })() : '';
      const data = db.prepare(
        `SELECT ar.room_code, l.name as location_name, rr.rent_month, rr.rent_year, rr.monthly_rent, rr.amount_paid, rr.balance_due, rr.due_date, rr.status
         FROM accommodation_rent_records rr JOIN accommodation_rooms ar ON ar.id = rr.room_id JOIN locations l ON l.id = rr.location_id
         WHERE rr.is_deleted = 0 AND ${locClause}${conClause} ORDER BY rr.rent_year DESC, rr.rent_month DESC LIMIT 500`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Room', 'Site', 'Month', 'Year', 'Monthly Rent', 'Paid', 'Balance Due', 'Due Date', 'Status'];
      rows = data.map((r) => [String(r.room_code || ''), String(r.location_name || ''), Number(r.rent_month || 0), Number(r.rent_year || 0), Number(r.monthly_rent || 0), Number(r.amount_paid || 0), Number(r.balance_due || 0), String(r.due_date || ''), String(r.status || '')]);
    } else if (moduleId === 'acc-kitchen') {
      const params: unknown[] = [];
      const locIds = isAdmin ? [] : getManagerLocationIds(user.id);
      const locClause = isAdmin ? '1=1' : locIds.length > 0 ? (() => { params.push(...locIds); return `ki.location_id IN (${locIds.map(() => '?').join(',')})`; })() : '1=0';
      const conClause = reqConId ? (() => { params.push(reqConId); return ' AND ki.contract_id = ?'; })() : '';
      const data = db.prepare(
        `SELECT l.name as location_name, ki.item_name, ki.category, ki.current_stock, ki.min_stock_level, ki.unit, ki.last_unit_price, ki.default_supplier
         FROM kitchen_inventory_items ki JOIN locations l ON l.id = ki.location_id
         WHERE ki.is_deleted = 0 AND ${locClause}${conClause} ORDER BY l.name, ki.item_name`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Site', 'Item Name', 'Category', 'Current Stock', 'Min Level', 'Unit', 'Last Rate', 'Supplier'];
      rows = data.map((r) => [String(r.location_name || ''), String(r.item_name || ''), String(r.category || ''), Number(r.current_stock || 0), Number(r.min_stock_level || 0), String(r.unit || ''), Number(r.last_unit_price || 0), String(r.default_supplier || '')]);
    } else if (moduleId === 'acc-cylinders') {
      const params: unknown[] = [];
      const locIds = isAdmin ? [] : getManagerLocationIds(user.id);
      const locClause = isAdmin ? '1=1' : locIds.length > 0 ? (() => { params.push(...locIds); return `lc.location_id IN (${locIds.map(() => '?').join(',')})`; })() : '1=0';
      const conClause = reqConId ? (() => { params.push(reqConId); return ' AND lc.contract_id = ?'; })() : '';
      const data = db.prepare(
        `SELECT l.name as location_name, lc.cylinder_type, lc.full_count, lc.in_use_count, lc.empty_count, lc.min_full_alert, lc.last_cost, lc.supplier
         FROM lpg_cylinders lc JOIN locations l ON l.id = lc.location_id
         WHERE lc.is_deleted = 0 AND ${locClause}${conClause} ORDER BY l.name, lc.cylinder_type`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Site', 'Cylinder Type', 'Full', 'In Use', 'Empty', 'Min Full Alert', 'Last Cost', 'Supplier'];
      rows = data.map((r) => [String(r.location_name || ''), String(r.cylinder_type || ''), Number(r.full_count || 0), Number(r.in_use_count || 0), Number(r.empty_count || 0), Number(r.min_full_alert || 0), Number(r.last_cost || 0), String(r.supplier || '')]);
    } else if (moduleId === 'hr-documents') {
      const params: unknown[] = [];
      const clause = woFilter('h.contract_id', params);
      const data = db.prepare(
        `SELECT h.doc_month, h.doc_year, h.document_type, l.name as location_name, h.status, h.remarks, h.uploaded_at
         FROM hr_documents h LEFT JOIN locations l ON l.id = h.location_id
         WHERE h.is_deleted = 0 AND ${clause} ORDER BY h.uploaded_at DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Month', 'Year', 'Document Type', 'Site', 'Status', 'Remarks', 'Uploaded At'];
      rows = data.map((r) => [Number(r.doc_month || 0), Number(r.doc_year || 0), String(r.document_type || ''), String(r.location_name || ''), String(r.status || ''), String(r.remarks || ''), String(r.uploaded_at || '')]);
    } else if (moduleId === 'worker-documents') {
      const params: unknown[] = [];
      const clause = woFilter('w.contract_id', params);
      const data = db.prepare(
        `SELECT w.staff_code, w.name as worker_name, wd.document_type, wd.document_number, wd.expiry_date, wd.verification_status, wd.upload_date
         FROM worker_documents wd JOIN workers w ON w.id = wd.worker_id
         WHERE wd.is_deleted = 0 AND w.is_deleted = 0 AND ${clause} ORDER BY wd.upload_date DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Worker ID', 'Worker Name', 'Document Type', 'Doc Number', 'Expiry Date', 'Status', 'Upload Date'];
      rows = data.map((r) => [String(r.staff_code || ''), String(r.worker_name || ''), String(r.document_type || ''), String(r.document_number || ''), String(r.expiry_date || ''), String(r.verification_status || ''), String(r.upload_date || '')]);
    } else if (moduleId === 'measurements') {
      const params: unknown[] = [];
      const clause = woFilter('m.contract_id', params);
      const data = db.prepare(
        `SELECT m.measurement_date, l.name as location_name, m.work_order_number, m.work_type, m.sheet_title, m.version_number, m.notes
         FROM measurement_files m LEFT JOIN locations l ON l.id = m.location_id
         WHERE m.is_deleted = 0 AND ${clause} ORDER BY m.measurement_date DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Date', 'Site', 'Work Order', 'Work Type', 'Sheet Title', 'Version', 'Notes'];
      rows = data.map((r) => [String(r.measurement_date || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.work_type || ''), String(r.sheet_title || ''), Number(r.version_number || 1), String(r.notes || '')]);
    } else if (moduleId === 'ration-rent') {
      const params: unknown[] = [];
      const clause = woFilter('rf.contract_id', params);
      const data = db.prepare(
        `SELECT rf.file_month, rf.file_year, l.name as location_name, rf.file_category, rf.status, rf.remarks, rf.uploaded_at
         FROM ration_files rf LEFT JOIN locations l ON l.id = rf.location_id
         WHERE rf.is_deleted = 0 AND ${clause} ORDER BY rf.uploaded_at DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Month', 'Year', 'Site', 'Category', 'Status', 'Remarks', 'Uploaded At'];
      rows = data.map((r) => [Number(r.file_month || 0), Number(r.file_year || 0), String(r.location_name || ''), String(r.file_category || ''), String(r.status || ''), String(r.remarks || ''), String(r.uploaded_at || '')]);
    } else if (moduleId === 'online-documents') {
      const params: unknown[] = [];
      const locIds = isAdmin ? [] : getManagerLocationIds(user.id);
      const scopeClause = isAdmin
        ? '1=1'
        : user.role === 'staff'
        ? '1=0'
        : locIds.length > 0
        ? (() => { params.push(...locIds); return `(od.location_id IS NULL OR od.location_id IN (${locIds.map(() => '?').join(',')}))`; })()
        : 'od.uploaded_by = ' + Number(user.id);
      const data = db.prepare(
        `SELECT od.display_name, od.doc_type, od.file_ext, od.category, od.current_version, od.last_edited_at, l.name as location_name
         FROM office_documents od LEFT JOIN locations l ON l.id = od.location_id
         WHERE od.is_deleted = 0 AND ${scopeClause} ORDER BY od.last_edited_at DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Document Name', 'Type', 'Format', 'Category', 'Version', 'Last Edited', 'Site'];
      rows = data.map((r) => [String(r.display_name || ''), String(r.doc_type || ''), String(r.file_ext || ''), String(r.category || ''), Number(r.current_version || 1), String(r.last_edited_at || ''), String(r.location_name || '')]);
    } else if (moduleId === 'document-folders') {
      const data = db.prepare(
        `SELECT af.name as folder_name, f.display_name, f.file_ext, f.size_bytes, f.tags, f.created_at
         FROM admin_folder_files f JOIN admin_folders af ON af.id = f.folder_id
         WHERE f.is_deleted = 0 ORDER BY f.created_at DESC`
      ).all() as Array<Record<string, unknown>>;
      columns = ['Folder', 'Document Name', 'Ext', 'Size (Bytes)', 'Tags', 'Uploaded At'];
      rows = data.map((r) => [String(r.folder_name || ''), String(r.display_name || ''), String(r.file_ext || ''), Number(r.size_bytes || 0), String(r.tags || ''), String(r.created_at || '')]);
    } else if (moduleId === 'iocl-forms') {
      const params: unknown[] = [];
      const clause = woFilter('i.contract_id', params);
      const data = db.prepare(
        `SELECT i.form_type, i.period_month, l.name as location_name, c.work_order_number, i.status, i.worker_count, i.total_wages, i.confirmed_at
         FROM iocl_form_submissions i LEFT JOIN locations l ON l.id = i.location_id LEFT JOIN contracts c ON c.id = i.contract_id
         WHERE i.is_deleted = 0 AND ${clause} ORDER BY i.created_at DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Form Type', 'Period', 'Site', 'Work Order', 'Status', 'Workers', 'Total Wages', 'Confirmed At'];
      rows = data.map((r) => [String(r.form_type || ''), String(r.period_month || ''), String(r.location_name || ''), String(r.work_order_number || ''), String(r.status || ''), Number(r.worker_count || 0), Number(r.total_wages || 0), String(r.confirmed_at || '')]);
    } else if (moduleId === 'staff-registrations') {
      const params: unknown[] = [];
      const locIds = isAdmin ? [] : getManagerLocationIds(user.id);
      const scopeClause = isAdmin
        ? '1=1'
        : user.role === 'staff'
        ? (() => { params.push(user.mobile || ''); return 'sr.mobile = ?'; })()
        : locIds.length > 0
        ? (() => { params.push(...locIds); return `(sr.location_id IS NULL OR sr.location_id IN (${locIds.map(() => '?').join(',')}))`; })()
        : '1=0';
      const data = db.prepare(
        `SELECT sr.full_name, sr.mobile, sr.work_type, sr.designation, sr.status, sr.approved_staff_code, sr.created_at
         FROM staff_registrations sr WHERE sr.is_deleted = 0 AND ${scopeClause} ORDER BY sr.created_at DESC`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Full Name', 'Mobile', 'Work Type', 'Designation', 'Status', 'Approved Worker ID', 'Submitted At'];
      rows = data.map((r) => [String(r.full_name || ''), String(r.mobile || ''), String(r.work_type || ''), String(r.designation || ''), String(r.status || ''), String(r.approved_staff_code || ''), String(r.created_at || '')]);
    } else if (moduleId === 'email-center') {
      const params: unknown[] = [];
      const scopeClause = isAdmin
        ? '1=1'
        : (() => { params.push(user.id); return 'el.sent_by = ?'; })();
      const data = db.prepare(
        `SELECT el.sent_at, el.sender_name, el.recipient_emails, el.subject, el.status, el.location_name
         FROM email_logs el WHERE el.is_deleted = 0 AND ${scopeClause} ORDER BY el.created_at DESC LIMIT 300`
      ).all(...params) as Array<Record<string, unknown>>;
      columns = ['Sent At', 'Sender', 'Recipients', 'Subject', 'Status', 'Site'];
      rows = data.map((r) => [String(r.sent_at || ''), String(r.sender_name || ''), String(r.recipient_emails || ''), String(r.subject || ''), String(r.status || ''), String(r.location_name || '')]);
    } else if (moduleId === 'users' || moduleId === 'supervisors' || moduleId === 'permissions-assignments') {
      // Strictly Admin-only, NEVER export password hashes or MFA secrets
      const data = db.prepare(
        `SELECT id, full_name, email, mobile, role, sub_role, is_active, created_at FROM users ORDER BY id ASC`
      ).all() as Array<Record<string, unknown>>;
      columns = ['User ID', 'Full Name', 'Email', 'Mobile', 'Role', 'Sub-Role', 'Status', 'Created At'];
      rows = data.map((r) => [Number(r.id), String(r.full_name || ''), String(r.email || ''), String(r.mobile || ''), String(r.role || ''), String(r.sub_role || ''), r.is_active ? 'Active' : 'Inactive', String(r.created_at || '')]);
    } else if (moduleId === 'audit-backup' || moduleId === 'system-health' || moduleId === 'archived-files') {
      const data = db.prepare(
        `SELECT id, created_at, user_name, user_role, action, module, entity_id, details FROM activity_logs ORDER BY id DESC LIMIT 300`
      ).all() as Array<Record<string, unknown>>;
      columns = ['Log ID', 'Timestamp', 'User', 'Role', 'Action', 'Module', 'Entity ID', 'Details'];
      rows = data.map((r) => [Number(r.id), String(r.created_at || ''), String(r.user_name || ''), String(r.user_role || ''), String(r.action || ''), String(r.module || ''), String(r.entity_id || ''), String(r.details || '')]);
    } else {
      // Staff portal, notifications, pdf-tools, android-app fallback: export user's recent activity / summary cleanly
      const data = db.prepare(
        `SELECT created_at, action, module, details FROM activity_logs WHERE user_id = ? ORDER BY id DESC LIMIT 200`
      ).all(user.id) as Array<Record<string, unknown>>;
      columns = ['Timestamp', 'Action', 'Module', 'Details'];
      rows = data.map((r) => [String(r.created_at || ''), String(r.action || ''), String(r.module || ''), String(r.details || '')]);
    }

    res.json({ ok: true, title, subtitle, filenameBase, sheetName, columns, rows });
  } catch (err: unknown) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to prepare export dataset' });
  }
});
