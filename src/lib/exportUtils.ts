import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

import {
  getReportCompanyHeader,
  setReportCompanyHeader,
  type ExportFormat,
  type ReportCompanyHeader,
} from './reportHeader';

export { getReportCompanyHeader, setReportCompanyHeader, type ExportFormat, type ReportCompanyHeader };

const COMPANY_TAGLINE = 'Trust • Service • Growth';

export function formatExportTimestamp(date: Date = new Date()): string {
  const datePart = date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const timePart = date.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  });
  return `${datePart}, ${timePart}`;
}

function buildStatutoryLine(header: ReportCompanyHeader): string {
  const parts: string[] = [];
  if (header.contractorPfCode) parts.push(`PF Code: ${header.contractorPfCode}`);
  if (header.contractorEsicCode) parts.push(`ESIC Code: ${header.contractorEsicCode}`);
  if (header.labourLicenseNo) parts.push(`Labour License: ${header.labourLicenseNo}`);
  if (header.ioclVendorCode) parts.push(`IOCL Vendor: ${header.ioclVendorCode}`);
  return parts.join('  |  ');
}

function columnNumberToLetter(colNum: number): string {
  let num = colNum;
  let letters = '';
  while (num > 0) {
    const rem = (num - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    num = Math.floor((num - 1) / 26);
  }
  return letters || 'A';
}

export function formatINR(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return '₹0';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
  }).format(num);
}

export function formatINRPlain(value: number | string | null | undefined): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return 'INR 0';
  return `INR ${new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 2,
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
  }).format(num)}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export interface ExportMetaOptions {
  title?: string;
  subtitle?: string;
  company?: Parameters<typeof getReportCompanyHeader>[0];
  generatedAt?: Date;
}

export async function exportRowsToExcel(
  filename: string,
  sheetName: string,
  rows: Record<string, string | number | boolean | null | undefined>[],
  meta?: ExportMetaOptions
): Promise<void> {
  const header = getReportCompanyHeader(meta?.company);
  const timestamp = formatExportTimestamp(meta?.generatedAt);
  const reportTitle = meta?.title || sheetName || 'Report';
  const statutoryLine = buildStatutoryLine(header);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = `${header.companyName} (${header.brandName})`;
  workbook.created = meta?.generatedAt || new Date();

  const sheet = workbook.addWorksheet(sheetName.slice(0, 31) || 'Report');
  const safeRows = rows.length > 0 ? rows : [{ Message: 'No records available' }];
  const headers = Object.keys(safeRows[0]);
  const colCount = Math.max(headers.length, 2);
  const lastCol = columnNumberToLetter(colCount);

  // Row 1: Branded Company Header Banner (#0B4EA2 Corporate Blue)
  const brandTitle =
    header.companyName.toLowerCase().includes(header.brandName.toLowerCase())
      ? `${header.companyName}  |  ${COMPANY_TAGLINE}`
      : `${header.companyName}  —  ${header.brandName}  |  ${COMPANY_TAGLINE}`;

  let currentRow = 1;
  sheet.mergeCells(`A${currentRow}:${lastCol}${currentRow}`);
  const r1 = sheet.getRow(currentRow);
  r1.getCell(1).value = brandTitle;
  r1.getCell(1).font = { name: 'Calibri', size: 13, bold: true, color: { argb: 'FFFFFFFF' } };
  r1.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B4EA2' } };
  r1.getCell(1).border = { bottom: { style: 'medium', color: { argb: 'FFD32F2F' } } };
  r1.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  r1.height = 28;
  currentRow++;

  // Row 2: Company Address / Statutory Codes (if configured)
  const orgDetails = [header.companyAddress, statutoryLine].filter(Boolean).join('  |  ');
  if (orgDetails) {
    sheet.mergeCells(`A${currentRow}:${lastCol}${currentRow}`);
    const rOrg = sheet.getRow(currentRow);
    rOrg.getCell(1).value = orgDetails;
    rOrg.getCell(1).font = { name: 'Calibri', size: 9, color: { argb: 'FF334155' } };
    rOrg.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    rOrg.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
    rOrg.height = 18;
    currentRow++;
  }

  // Report Title row
  sheet.mergeCells(`A${currentRow}:${lastCol}${currentRow}`);
  const rTitle = sheet.getRow(currentRow);
  rTitle.getCell(1).value = meta?.subtitle ? `${reportTitle}  —  ${meta.subtitle}` : reportTitle;
  rTitle.getCell(1).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0F172A' } };
  rTitle.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  rTitle.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  rTitle.height = 22;
  currentRow++;

  // Timestamp & Metadata row
  sheet.mergeCells(`A${currentRow}:${lastCol}${currentRow}`);
  const rMeta = sheet.getRow(currentRow);
  rMeta.getCell(1).value = `Generated: ${timestamp}  |  Records: ${rows.length}  |  Currency: INR`;
  rMeta.getCell(1).font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF64748B' } };
  rMeta.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
  rMeta.getCell(1).alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  rMeta.getCell(1).border = { bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } } };
  rMeta.height = 18;
  currentRow++;

  // Blank spacer row
  sheet.getRow(currentRow).height = 8;
  currentRow++;

  // Table header row
  const headerRowIdx = currentRow;
  const headerRow = sheet.getRow(headerRowIdx);
  headers.forEach((h, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = h;
    cell.font = { name: 'Calibri', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B4EA2' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF0B4EA2' } },
      bottom: { style: 'thin', color: { argb: 'FF0B4EA2' } },
      left: { style: 'hair', color: { argb: 'FF3B78C2' } },
      right: { style: 'hair', color: { argb: 'FF3B78C2' } },
    };
  });
  headerRow.height = 22;
  currentRow++;

  // Data rows with subtle zebra fill and crisp borders
  safeRows.forEach((r, rowIdx) => {
    const dataRow = sheet.getRow(currentRow);
    const isAlt = rowIdx % 2 === 1;
    headers.forEach((h, colIdx) => {
      const cell = dataRow.getCell(colIdx + 1);
      const val = r[h];
      cell.value = val === null || val === undefined ? '' : val;
      cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF0F172A' } };
      if (isAlt) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.border = {
        bottom: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        left: { style: 'hair', color: { argb: 'FFE2E8F0' } },
        right: { style: 'hair', color: { argb: 'FFE2E8F0' } },
      };
      if (typeof val === 'number') {
        cell.alignment = { vertical: 'middle', horizontal: 'right' };
      } else {
        cell.alignment = { vertical: 'middle', horizontal: 'left' };
      }
    });
    dataRow.height = 19;
    currentRow++;
  });

  // Auto-size columns cleanly based on header and data lengths
  headers.forEach((h, idx) => {
    let maxLen = h.length + 4;
    for (const r of safeRows.slice(0, 200)) {
      const s = r[h] === null || r[h] === undefined ? '' : String(r[h]);
      if (s.length + 3 > maxLen) maxLen = s.length + 3;
    }
    sheet.getColumn(idx + 1).width = Math.min(Math.max(14, maxLen), 46);
  });

  // Freeze pane right below the column headers for effortless scrolling
  sheet.views = [{ state: 'frozen', ySplit: headerRowIdx }];

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function exportRowsToCSV(
  filename: string,
  headers: string[],
  rows: (string | number | boolean | null | undefined)[][],
  meta?: ExportMetaOptions
): void {
  const companyHeader = getReportCompanyHeader(meta?.company);
  const timestamp = formatExportTimestamp(meta?.generatedAt);
  const statutoryLine = buildStatutoryLine(companyHeader);

  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    const s = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };

  const brandLabel = companyHeader.companyName.toLowerCase().includes(companyHeader.brandName.toLowerCase())
    ? companyHeader.companyName
    : `${companyHeader.companyName} (${companyHeader.brandName})`;

  const preamble: string[][] = [
    ['Company', brandLabel],
  ];
  if (companyHeader.companyAddress) {
    preamble.push(['Address', companyHeader.companyAddress]);
  }
  if (statutoryLine) {
    preamble.push(['Statutory Registration', statutoryLine]);
  }
  if (meta?.title) {
    preamble.push(['Report', meta.title]);
  }
  if (meta?.subtitle) {
    preamble.push(['Scope', meta.subtitle]);
  }
  preamble.push(['Generated At', timestamp]);
  preamble.push(['Currency', 'INR']);
  preamble.push(['Total Records', String(rows.length)]);
  preamble.push([]);

  const lines = [
    ...preamble.map((r) => r.map(escapeCell).join(',')),
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function drawGkPdfEmblem(doc: jsPDF, x: number, y: number, size: number): void {
  // Crisp corporate GK emblem in Corporate Blue (#0B4EA2) and Crimson Red (#D32F2F)
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(11, 78, 162);
  doc.setLineWidth(0.55);
  doc.roundedRect(x, y, size, size, 1.8, 1.8, 'FD');

  // Top crimson accent bar
  doc.setFillColor(211, 47, 47);
  doc.rect(x + size * 0.2, y + size * 0.12, size * 0.6, size * 0.08, 'F');

  // Monogram GK letters
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(size * 1.15);
  doc.setTextColor(11, 78, 162);
  doc.text('G', x + size * 0.17, y + size * 0.67);
  doc.setTextColor(211, 47, 47);
  doc.text('K', x + size * 0.52, y + size * 0.67);

  // Bottom dual accent rule
  doc.setFillColor(11, 78, 162);
  doc.rect(x + size * 0.2, y + size * 0.82, size * 0.38, size * 0.07, 'F');
  doc.setFillColor(211, 47, 47);
  doc.rect(x + size * 0.61, y + size * 0.82, size * 0.19, size * 0.07, 'F');
}

function drawPdfBrandHeader(
  doc: jsPDF,
  opts: {
    title: string;
    subtitle?: string;
    company?: Parameters<typeof getReportCompanyHeader>[0];
    recordCount?: number;
    generatedAt?: Date;
    extraLines?: string[];
  }
): { startY: number; timestamp: string; header: ReportCompanyHeader } {
  const header = getReportCompanyHeader(opts.company);
  const timestamp = formatExportTimestamp(opts.generatedAt);
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 14;

  // Dual-tone Corporate Blue (#0B4EA2) & Crimson Red (#D32F2F) Top Stripe
  doc.setFillColor(11, 78, 162);
  doc.rect(0, 0, pageWidth * 0.72, 4.2, 'F');
  doc.setFillColor(211, 47, 47);
  doc.rect(pageWidth * 0.72, 0, pageWidth * 0.28, 4.2, 'F');

  // Subtle Header Surface Band
  const statutoryLine = buildStatutoryLine(header);
  const extraCount = (header.companyAddress ? 1 : 0) + (statutoryLine ? 1 : 0) + (opts.extraLines?.length || 0);
  const bandHeight = 29 + extraCount * 4.5 + (opts.subtitle ? 4.5 : 0);

  doc.setFillColor(248, 250, 252);
  doc.rect(0, 4.2, pageWidth, bandHeight, 'F');
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(0, 4.2 + bandHeight, pageWidth, 4.2 + bandHeight);

  // GK Vector Emblem + Company Identity
  const logoSize = 11.5;
  drawGkPdfEmblem(doc, marginX, 7.2, logoSize);
  const textX = marginX + logoSize + 3.5;

  let y = 11.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(11, 78, 162);
  doc.text(header.companyName, textX, y);

  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(211, 47, 47);
  doc.text(`${header.brandName.toUpperCase()}  |  ${COMPANY_TAGLINE.toUpperCase()}`, textX, y);

  // Right: Timestamp + Currency
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(`Generated: ${timestamp}`, pageWidth - marginX, 11.2, { align: 'right' });
  const rightSub =
    opts.recordCount !== undefined
      ? `Currency: INR  |  Records: ${opts.recordCount}`
      : 'Currency: INR';
  doc.text(rightSub, pageWidth - marginX, 15.6, { align: 'right' });

  y = 21.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  if (header.companyAddress) {
    doc.text(header.companyAddress.slice(0, 115), marginX, y);
    y += 4.3;
  }
  if (statutoryLine) {
    doc.text(statutoryLine, marginX, y);
    y += 4.3;
  }

  // Report Title
  y += 1.5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(15, 23, 42);
  doc.text(opts.title, marginX, y);

  if (opts.subtitle) {
    y += 4.8;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(opts.subtitle, marginX, y);
  }

  if (opts.extraLines && opts.extraLines.length > 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    for (const line of opts.extraLines) {
      y += 4.5;
      doc.text(line, marginX, y);
    }
  }

  return { startY: 4.2 + bandHeight + 5, timestamp, header };
}

function drawPdfPageFooters(
  doc: jsPDF,
  header: ReportCompanyHeader,
  timestamp: string,
  officialStatutory = false
): void {
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(marginX, pageHeight - 11, pageWidth - marginX, pageHeight - 11);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    const leftText = officialStatutory
      ? `Contractor: ${header.companyName}  |  Generated: ${timestamp}`
      : `${header.companyName} — ${header.brandName} (${COMPANY_TAGLINE})  |  Generated: ${timestamp}`;
    doc.text(leftText, marginX, pageHeight - 6.5);
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6.5, { align: 'right' });
  }
}

export function exportTableToPDF(params: {
  title: string;
  subtitle?: string;
  filename: string;
  columns: string[];
  rows: (string | number)[][];
  company?: Parameters<typeof getReportCompanyHeader>[0];
}): void {
  const doc = new jsPDF({ orientation: params.columns.length > 6 ? 'landscape' : 'portrait' });
  const { startY, timestamp, header } = drawPdfBrandHeader(doc, {
    title: params.title,
    subtitle: params.subtitle,
    company: params.company,
    recordCount: params.rows.length,
  });

  autoTable(doc, {
    startY,
    margin: { left: 14, right: 14, bottom: 16 },
    head: [params.columns],
    body: params.rows.length > 0 ? params.rows : [params.columns.map((_, i) => (i === 0 ? 'No records available' : ''))],
    styles: {
      fontSize: 8.5,
      cellPadding: 3,
      textColor: [15, 23, 42],
      lineColor: [226, 232, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [11, 78, 162],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
  });

  drawPdfPageFooters(doc, header, timestamp);
  doc.save(params.filename.endsWith('.pdf') ? params.filename : `${params.filename}.pdf`);
}

export async function exportStructuredReport(params: {
  format: ExportFormat;
  filenameBase: string;
  title: string;
  subtitle?: string;
  sheetName?: string;
  columns: string[];
  rows: (string | number | boolean | null | undefined)[][];
  pdfColumns?: string[];
  pdfRows?: (string | number)[][];
  company?: Parameters<typeof getReportCompanyHeader>[0];
}): Promise<void> {
  const safeBase = params.filenameBase.replace(/\.(pdf|xlsx|csv)$/i, '');
  const meta: ExportMetaOptions = {
    title: params.title,
    subtitle: params.subtitle,
    company: params.company,
  };

  if (params.format === 'pdf') {
    const pdfCols = params.pdfColumns || params.columns;
    const pdfBody =
      params.pdfRows ||
      params.rows.map((r) => r.map((cell) => (cell === null || cell === undefined ? '' : typeof cell === 'boolean' ? (cell ? 'Yes' : 'No') : cell)));
    exportTableToPDF({
      title: params.title,
      subtitle: params.subtitle,
      filename: `${safeBase}.pdf`,
      columns: pdfCols,
      rows: pdfBody,
      company: params.company,
    });
    return;
  }

  if (params.format === 'csv') {
    exportRowsToCSV(`${safeBase}.csv`, params.columns, params.rows, meta);
    return;
  }

  const objects = params.rows.map((r) => {
    const obj: Record<string, string | number | boolean | null | undefined> = {};
    params.columns.forEach((col, i) => {
      obj[col] = r[i] ?? '';
    });
    return obj;
  });
  await exportRowsToExcel(`${safeBase}.xlsx`, params.sheetName || params.title.slice(0, 31), objects, meta);
}

export function exportPayslipPDF(
  payslip: {
    payslip_number: string;
    payroll_month: string;
    worker_name: string;
    father_name?: string;
    designation?: string;
    skill_category?: string;
    staff_code?: string;
    mobile?: string;
    work_type?: string;
    location_name?: string;
    work_order_number?: string;
    uan_number?: string;
    esic_ip_number?: string;
    pan_number?: string;
    bank_account_number?: string;
    bank_ifsc?: string;
    bank_name?: string;
    present_days: number;
    half_days: number;
    absent_days: number;
    paid_days: number;
    daily_wage: number;
    gross_wages: number;
    overtime_hours?: number;
    overtime_wages?: number;
    allowances?: number;
    pf_wages: number;
    pf_employee: number;
    pf_employer: number;
    esi_wages: number;
    esi_employee: number;
    esi_employer: number;
    ration_deduction: number;
    advance_recovery: number;
    loan_recovery?: number;
    other_deduction: number;
    net_payable: number;
    status: string;
    payment_date?: string;
    payment_reference?: string;
  },
  company?: {
    company_name?: string;
    company_address?: string;
    contractor_pf_code?: string;
    contractor_esic_code?: string;
    iocl_vendor_code?: string;
  }
): void {
  const doc = new jsPDF({ orientation: 'portrait' });
  const { startY, timestamp, header } = drawPdfBrandHeader(doc, {
    title: 'Confidential Monthly Wage & Statutory Payslip',
    subtitle: `Payslip No: ${payslip.payslip_number}  |  Wage Month: ${payslip.payroll_month}  |  Status: ${payslip.status}`,
    company,
  });

  autoTable(doc, {
    startY,
    margin: { left: 14, right: 14, bottom: 16 },
    head: [['Worker Details', 'Value', 'Statutory & Bank Details', 'Value']],
    body: [
      ['Worker Name', payslip.worker_name, 'UAN Number', payslip.uan_number || '—'],
      ["Father's Name", payslip.father_name || '—', 'ESIC IP Number', payslip.esic_ip_number || '—'],
      ['Worker ID', payslip.staff_code || '—', 'PAN Number', payslip.pan_number || '—'],
      ['Designation / Skill', `${payslip.designation || payslip.work_type || 'Manpower'}${payslip.skill_category ? ` (${payslip.skill_category})` : ''}`, 'Bank Name', payslip.bank_name || '—'],
      ['Site / Location', payslip.location_name || '—', 'Bank A/C & IFSC', payslip.bank_account_number ? `${payslip.bank_account_number} (${payslip.bank_ifsc || ''})` : '—'],
      ['Work Order', payslip.work_order_number || 'General Site', 'Daily Wage Rate', formatINRPlain(payslip.daily_wage)],
      [
        'Attendance (P/H/A)',
        `${payslip.present_days} P / ${payslip.half_days} H / ${payslip.absent_days} A (${payslip.paid_days} Paid Days)`,
        'Overtime Hours',
        `${payslip.overtime_hours || 0} hrs`,
      ],
    ],
    styles: { fontSize: 8.5, cellPadding: 2.5, textColor: [15, 23, 42] },
    headStyles: { fillColor: [11, 78, 162], textColor: [255, 255, 255] },
    theme: 'grid',
  });

  const afterInfoY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 108;
  const otWages = Number(payslip.overtime_wages || 0);
  const allowances = Number(payslip.allowances || 0);
  const baseWages = Math.max(0, Number(payslip.gross_wages || 0) - otWages - allowances);
  const loanRec = Number(payslip.loan_recovery || 0);
  const totalDed =
    (payslip.pf_employee || 0) +
    (payslip.esi_employee || 0) +
    (payslip.ration_deduction || 0) +
    (payslip.advance_recovery || 0) +
    loanRec +
    (payslip.other_deduction || 0);

  autoTable(doc, {
    startY: afterInfoY + 6,
    margin: { left: 14, right: 14, bottom: 16 },
    head: [['Earnings', 'Amount (INR)', 'Deductions', 'Amount (INR)']],
    body: [
      ['Basic Earned Wages', formatINRPlain(baseWages), 'PF Employee Contribution', formatINRPlain(payslip.pf_employee)],
      ['(Paid Days x Daily Rate)', `${payslip.paid_days} x ${formatINRPlain(payslip.daily_wage)}`, 'ESIC Employee Contribution', formatINRPlain(payslip.esi_employee)],
      [`Overtime Wages (${payslip.overtime_hours || 0} hrs)`, formatINRPlain(otWages), 'Monthly Ration Deduction', formatINRPlain(payslip.ration_deduction)],
      ['Allowances', formatINRPlain(allowances), 'Advance Recovery', formatINRPlain(payslip.advance_recovery)],
      ['', '', 'Loan Recovery', formatINRPlain(loanRec)],
      ['', '', 'Other Approved Deductions', formatINRPlain(payslip.other_deduction)],
      ['Total Gross Earnings', formatINRPlain(payslip.gross_wages), 'Total Deductions', formatINRPlain(totalDed)],
    ],
    styles: { fontSize: 8.5, cellPadding: 2.6, textColor: [15, 23, 42] },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255] },
    theme: 'grid',
  });

  const afterEarnY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 160;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(11, 78, 162);
  doc.text(`NET PAYABLE: ${formatINRPlain(payslip.net_payable)}`, 14, afterEarnY + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Employer Statutory Contribution (Informational): PF Employer ${formatINRPlain(payslip.pf_employer)}  |  ESIC Employer ${formatINRPlain(payslip.esi_employer)}`,
    14,
    afterEarnY + 17
  );
  if (payslip.payment_date || payslip.payment_reference) {
    doc.text(
      `Disbursement Date: ${payslip.payment_date || '—'}   |   Bank / UTR Reference: ${payslip.payment_reference || '—'}`,
      14,
      afterEarnY + 23
    );
  }
  doc.text(
    `System-generated confidential payslip from validated Wage Register on ${timestamp}.`,
    14,
    afterEarnY + 32
  );

  drawPdfPageFooters(doc, header, timestamp);
  doc.save(`${payslip.payslip_number || `payslip-${payslip.payroll_month}`}.pdf`);
}

export function exportIoclFormPDF(params: {
  formType: string;
  periodMonth: string;
  locationName: string;
  workOrderNumber?: string;
  clientName?: string;
  companyConfig: {
    company_name?: string;
    company_address?: string;
    contractor_pf_code?: string;
    contractor_esic_code?: string;
    labour_license_no?: string;
    iocl_vendor_code?: string;
  };
  validationPassed: boolean;
  columns: string[];
  rows: (string | number)[][];
}): void {
  // Keep mandatory IOCL statutory forms strictly in official compliant layout (no decorative branding overlays)
  const doc = new jsPDF({ orientation: 'landscape' });
  const header = getReportCompanyHeader(params.companyConfig);
  const timestamp = formatExportTimestamp();
  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 14;
  const statutoryLine = buildStatutoryLine(header);

  let y = 13;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(`IOCL STATUTORY COMPLIANCE — ${params.formType.toUpperCase()}`, marginX, y);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(`Period: ${params.periodMonth}  |  Records: ${params.rows.length}`, pageWidth - marginX, y, {
    align: 'right',
  });

  y += 5;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Name of Contractor: ${header.companyName}`, marginX, y);

  y += 4.3;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(51, 65, 85);
  if (header.companyAddress) {
    doc.text(`Address: ${header.companyAddress.slice(0, 120)}`, marginX, y);
    y += 4.2;
  }
  if (statutoryLine) {
    doc.text(statutoryLine, marginX, y);
    y += 4.2;
  }
  doc.text(
    `Site / Location: ${params.locationName || '—'}  |  Work Order: ${params.workOrderNumber || 'All Site WOs'}${
      params.clientName ? `  |  Principal Employer / Client: ${params.clientName}` : ''
    }`,
    marginX,
    y
  );
  y += 4.2;
  doc.text(
    `Source Validation Status: ${
      params.validationPassed ? 'VALIDATED FROM APPROVED RECORDS' : 'DRAFT / PENDING VALIDATION'
    }`,
    marginX,
    y
  );

  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.35);
  doc.line(marginX, y + 2.5, pageWidth - marginX, y + 2.5);

  autoTable(doc, {
    startY: y + 5.5,
    margin: { left: 14, right: 14, bottom: 26 },
    head: [params.columns],
    body: params.rows.length > 0 ? params.rows : [params.columns.map((_, i) => (i === 0 ? 'No records' : ''))],
    styles: { fontSize: 7.5, cellPadding: 2.2, textColor: [15, 23, 42], lineColor: [203, 213, 225], lineWidth: 0.2 },
    headStyles: { fillColor: [30, 41, 59], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    theme: 'grid',
  });

  const endY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 165;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(
    'Certified that the particulars above are compiled from verified attendance, wage register, and statutory records.',
    14,
    Math.min(endY + 10, 184)
  );
  doc.text(
    'Contractor Authorised Signatory: _______________________     IOCL / EIC Verification: _______________________',
    14,
    Math.min(endY + 18, 192)
  );

  drawPdfPageFooters(doc, header, timestamp, true);
  const safeSlug = params.formType.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  doc.save(`iocl-${safeSlug}-${params.periodMonth}.pdf`);
}

export interface AnnexureIVMetaPayload {
  contractorName: string;
  principalEmployer: string;
  workOrderNo: string;
  workOrderDate: string;
  natureAndLocationOfWork: string;
  natureOfJob: string;
  wagePeriodText: string;
  forMonthText: string;
  statutoryAllowancePct: number;
  nonStatutoryAllowancePct: number;
  pfEmployeePct: number;
  pfAdminPct: number;
  esicEmployeePct: number;
  esicEmployerPct: number;
  dataSourceMode?: string;
  totals?: {
    basicWages?: number;
    overtimeHours?: number;
    overtimeWages?: number;
    statutoryAllowance?: number;
    nonStatutoryAllowance?: number;
    shiftAllowance?: number;
    grossWages?: number;
    wagesForPf?: number;
    pfDeduction?: number;
    esicDeduction?: number;
    finalDeduction?: number;
    totalDeductions?: number;
    netWagesPayable?: number;
    pfAdminCharge?: number;
    esicContribution?: number;
  };
}

export interface AnnexureIVExportParams {
  periodMonth: string;
  columns: string[];
  rows: (string | number)[][];
  meta: AnnexureIVMetaPayload;
  validationPassed?: boolean;
}

function fmtNum2(v: string | number | undefined): string {
  if (v === '' || v === null || v === undefined) return '';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

export async function exportAnnexureIVExcel(params: AnnexureIVExportParams): Promise<void> {
  const { periodMonth, columns, rows, meta } = params;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = meta.contractorName || 'M/s Gulshan Kumar';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Annexure IV', {
    pageSetup: {
      paperSize: 9, // A4
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      margins: { left: 0.25, right: 0.25, top: 0.35, bottom: 0.35, header: 0.2, footer: 0.2 },
    },
  });

  const colCount = 24;
  const lastCol = columnNumberToLetter(colCount); // X
  const fontBase = 'Times New Roman';

  // Row 1: Centered Official Title
  sheet.mergeCells(`A1:${lastCol}1`);
  const r1 = sheet.getRow(1);
  r1.getCell(1).value = 'MONTHLY WAGE SHEET FOR CONTRACT WORKERS (Annexure iv)';
  r1.getCell(1).font = { name: fontBase, size: 12, bold: true, color: { argb: 'FF000000' } };
  r1.getCell(1).alignment = { horizontal: 'center', vertical: 'middle' };
  r1.height = 20;

  // Row 2: Contractor Name
  sheet.mergeCells('A2:B2');
  sheet.getCell('A2').value = 'Name & address of the Contractor:';
  sheet.getCell('A2').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.mergeCells(`C2:${lastCol}2`);
  sheet.getCell('C2').value = meta.contractorName || 'M/s Gulshan Kumar';
  sheet.getCell('C2').font = { name: fontBase, size: 10, bold: true, color: { argb: 'FF000000' } };
  sheet.getRow(2).height = 17;

  // Row 3: Principal Employer
  sheet.mergeCells('A3:B3');
  sheet.getCell('A3').value = 'Name of the principal employer:';
  sheet.getCell('A3').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.mergeCells(`C3:${lastCol}3`);
  sheet.getCell('C3').value = meta.principalEmployer || 'IOCL ,Guwahati Refinery';
  sheet.getCell('C3').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.getRow(3).height = 17;

  // Row 4: Work Order No. & Date
  sheet.mergeCells(`A4:${lastCol}4`);
  sheet.getCell('A4').value = `Work Order No.: ${meta.workOrderNo || '—'}   Work Order Dt.: ${meta.workOrderDate || '—'}`;
  sheet.getCell('A4').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.getRow(4).height = 17;

  // Row 5: Nature and location of work
  sheet.mergeCells(`A5:${lastCol}5`);
  sheet.getCell('A5').value = `Nature and location of work :- ${meta.natureAndLocationOfWork || '—'}`;
  sheet.getCell('A5').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.getRow(5).height = 17;

  // Row 6: Nature of job
  sheet.mergeCells(`A6:${lastCol}6`);
  sheet.getCell('A6').value = `Nature of job :  ${meta.natureOfJob || 'Civil job'}`;
  sheet.getCell('A6').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.getRow(6).height = 17;

  // Row 7: Wage Period & For the month of
  sheet.mergeCells('A7:C7');
  sheet.getCell('A7').value = `Wage Period: ${meta.wagePeriodText}`;
  sheet.getCell('A7').font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
  sheet.mergeCells('D7:M7');
  sheet.getCell('D7').value = `For the month of : ${meta.forMonthText}`;
  sheet.getCell('D7').font = { name: fontBase, size: 10, bold: true, color: { argb: 'FF000000' } };
  sheet.getRow(7).height = 17;

  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: 'FF000000' } },
    bottom: { style: 'thin', color: { argb: 'FF000000' } },
    left: { style: 'thin', color: { argb: 'FF000000' } },
    right: { style: 'thin', color: { argb: 'FF000000' } },
  };

  // Row 8: Rotated Vertical Headers (Cols 1-23 rotated 90°, Col 24 UAN NO horizontal)
  const headerRowIdx = 8;
  const headerRow = sheet.getRow(headerRowIdx);
  headerRow.height = 132;
  columns.slice(0, colCount).forEach((title, idx) => {
    const cell = headerRow.getCell(idx + 1);
    cell.value = title;
    cell.font = { name: fontBase, size: 9, bold: true, color: { argb: 'FF000000' } };
    cell.border = thinBorder;
    cell.alignment =
      idx === colCount - 1
        ? { horizontal: 'center', vertical: 'middle', wrapText: true }
        : { horizontal: 'center', vertical: 'bottom', wrapText: true, textRotation: 90 };
  });

  // Row 9: Column Numbers Row (1 .. 23, blank for UAN NO)
  const numRowIdx = 9;
  const numRow = sheet.getRow(numRowIdx);
  numRow.height = 16;
  for (let i = 1; i <= colCount; i++) {
    const cell = numRow.getCell(i);
    cell.value = i <= 23 ? i : '';
    cell.font = { name: fontBase, size: 9, bold: true, color: { argb: 'FF000000' } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    cell.border = thinBorder;
  }

  // Live Excel formula ratios matching configured percentages
  const statRatio = (meta.statutoryAllowancePct || 13.13) / 100;
  const nonStatRatio = (meta.nonStatutoryAllowancePct || 24) / 100;
  const pfEmpRatio = (meta.pfEmployeePct || 12) / 100;
  const pfAdminRatio = (meta.pfAdminPct || 13.61) / 100;

  const firstDataRow = 10;
  const safeRows = rows.length > 0 ? rows : [];

  safeRows.forEach((r, idx) => {
    const excelRowNum = firstDataRow + idx;
    const dataRow = sheet.getRow(excelRowNum);
    dataRow.height = 18;

    const toNumOrBlank = (val: string | number | undefined): number | '' => {
      if (val === '' || val === null || val === undefined) return '';
      const n = Number(val);
      return Number.isFinite(n) ? n : '';
    };

    const cellValues: Array<string | number | ExcelJS.CellFormulaValue> = [
      idx + 1, // A (1): SL NO
      String(r[1] ?? ''), // B (2): Name
      String(r[2] ?? ''), // C (3): Designation skill/unskill
      Number(r[3] || 0), // D (4): No of Days Payable
      Number(r[4] || 0), // E (5): Rate Of Basic Wages
      { formula: `ROUND(D${excelRowNum}*E${excelRowNum},2)`, result: Number(r[5] || 0) }, // F (6): Basic Wages
      Number(r[6] || 0), // G (7): Total Overtime Hrs
      Number(r[7] || 0), // H (8): Overtime rate of wages
      { formula: `ROUND(G${excelRowNum}*H${excelRowNum},2)`, result: Number(r[8] || 0) }, // I (9): Total Overtime Wages
      { formula: `ROUND(F${excelRowNum}*${statRatio},2)`, result: Number(r[9] || 0) }, // J (10): Statutory Allowance
      { formula: `ROUND(F${excelRowNum}*${nonStatRatio},2)`, result: Number(r[10] || 0) }, // K (11): Non Statutory Allowance
      toNumOrBlank(r[11]), // L (12): Shift Allowance
      {
        formula: `ROUND(F${excelRowNum}+I${excelRowNum}+J${excelRowNum}+K${excelRowNum}+N(L${excelRowNum}),2)`,
        result: Number(r[12] || 0),
      }, // M (13): Gross Wages
      toNumOrBlank(r[13]), // N (14): Wages for PF
      Number(r[13] || 0) > 0
        ? { formula: `ROUND(N${excelRowNum}*${pfEmpRatio},2)`, result: Number(r[14] || 0) }
        : '', // O (15): PF Deduction
      toNumOrBlank(r[15]), // P (16): ESIC Deduction
      toNumOrBlank(r[16]), // Q (17): Final Deduction / Advances
      {
        formula: `ROUND(N(O${excelRowNum})+N(P${excelRowNum})+N(Q${excelRowNum}),2)`,
        result: Number(r[17] || 0),
      }, // R (18): Total Deductions
      { formula: `ROUND(M${excelRowNum}-R${excelRowNum},0)`, result: Number(r[18] || 0) }, // S (19): Net Wages Payable
      '', // T (20): Signature / Thumb Impression
      Number(r[13] || 0) > 0
        ? { formula: `ROUND(N${excelRowNum}*${pfAdminRatio},2)`, result: Number(r[20] || 0) }
        : '', // U (21): PF/EDLI & admin charge
      toNumOrBlank(r[21]), // V (22): ESIC Contribution
      String(r[22] ?? ''), // W (23): Remarks
      String(r[23] ?? ''), // X (24): UAN NO
    ];

    cellValues.forEach((val, ci) => {
      const cell = dataRow.getCell(ci + 1);
      cell.value = val;
      cell.border = thinBorder;
      cell.font = {
        name: fontBase,
        size: 10,
        bold: ci === 1 || ci === 4, // Bold Name & Rate like Image 2
        color: { argb: 'FF000000' },
      };
      if (ci === 0 || ci === 2) {
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      } else if (ci === 1 || ci === 22 || ci === 23) {
        cell.alignment = { horizontal: 'left', vertical: 'middle' };
      } else {
        cell.alignment = { horizontal: 'right', vertical: 'middle' };
      }
      if ([9, 10, 12, 14, 15, 16, 17, 20, 21].includes(ci) && val !== '') {
        cell.numFmt = '0.00';
      }
    });
  });

  const lastDataRow = Math.max(firstDataRow, firstDataRow + safeRows.length - 1);
  const totals = meta.totals || {};

  // Sub-header ESIC / ₹0 bar row + Totals Row matching Image 2 bottom summary
  const summaryTopRowIdx = firstDataRow + safeRows.length;
  const summaryTopRow = sheet.getRow(summaryTopRowIdx);
  summaryTopRow.height = 17;
  // ESIC Contribution / Net Payable box border on S & U..V
  if (safeRows.length > 0) {
    const esicTotalVal = Number(totals.esicContribution || 0);
    summaryTopRow.getCell(20).value = esicTotalVal;
    summaryTopRow.getCell(20).numFmt = '"₹ "#,##0';
    summaryTopRow.getCell(20).font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };
    summaryTopRow.getCell(20).alignment = { horizontal: 'right', vertical: 'middle' };
    summaryTopRow.getCell(20).border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
    summaryTopRow.getCell(21).border = { top: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
    summaryTopRow.getCell(19).border = { left: { style: 'medium' }, right: { style: 'medium' }, top: { style: 'thin' } };
  }

  const totalRowIdx = summaryTopRowIdx + 2;
  const totalRow = sheet.getRow(totalRowIdx);
  totalRow.height = 19;
  if (safeRows.length > 0) {
    totalRow.getCell(2).value = 'TOTAL';
    totalRow.getCell(2).font = { name: fontBase, size: 10, bold: true };
    const sumCols: Array<{ colIdx: number; key: keyof NonNullable<AnnexureIVMetaPayload['totals']>; fmt?: string }> = [
      { colIdx: 6, key: 'basicWages', fmt: '0.00' },
      { colIdx: 7, key: 'overtimeHours', fmt: '0.00' },
      { colIdx: 9, key: 'overtimeWages', fmt: '0.00' },
      { colIdx: 10, key: 'statutoryAllowance', fmt: '0.00' },
      { colIdx: 11, key: 'nonStatutoryAllowance', fmt: '0.00' },
      { colIdx: 13, key: 'grossWages', fmt: '0.00' },
      { colIdx: 14, key: 'wagesForPf', fmt: '0.00' },
      { colIdx: 15, key: 'pfDeduction', fmt: '0.00' },
      { colIdx: 18, key: 'totalDeductions', fmt: '0.00' },
      { colIdx: 19, key: 'netWagesPayable', fmt: '0' },
      { colIdx: 21, key: 'pfAdminCharge', fmt: '0.00' },
    ];
    for (const sc of sumCols) {
      const colLet = columnNumberToLetter(sc.colIdx);
      const cell = totalRow.getCell(sc.colIdx);
      cell.value = { formula: `SUM(${colLet}${firstDataRow}:${colLet}${lastDataRow})`, result: Number(totals[sc.key] || 0) };
      cell.font = { name: fontBase, size: 10, bold: true, color: { argb: 'FF000000' } };
      cell.alignment = { horizontal: 'right', vertical: 'middle' };
      if (sc.fmt) cell.numFmt = sc.fmt;
      cell.border = thinBorder;
    }
    totalRow.getCell(19).border = {
      top: { style: 'thin' },
      bottom: { style: 'medium' },
      left: { style: 'medium' },
      right: { style: 'medium' },
    };
  }
  totalRow.getCell(21).value = totalRow.getCell(21).value;
  totalRow.getCell(22).value = 'Signature of the Contractor';
  totalRow.getCell(22).font = { name: fontBase, size: 10, color: { argb: 'FF000000' } };

  // Bottom Certification Lines (matching Image 2 verbatim)
  const certStart = totalRowIdx + 2;
  sheet.mergeCells(`D${certStart}:U${certStart}`);
  sheet.getCell(`C${certStart}`).value = 1;
  sheet.getCell(`C${certStart}`).alignment = { horizontal: 'right' };
  sheet.getCell(`C${certStart}`).font = { name: fontBase, size: 9.5 };
  sheet.getCell(`D${certStart}`).value =
    'Certified that the amount shown in Columns have been paid to the workmen concern in my presence on ...................';
  sheet.getCell(`D${certStart}`).font = { name: fontBase, size: 9.5 };

  sheet.mergeCells(`D${certStart + 1}:U${certStart + 1}`);
  sheet.getCell(`C${certStart + 1}`).value = 2;
  sheet.getCell(`C${certStart + 1}`).alignment = { horizontal: 'right' };
  sheet.getCell(`C${certStart + 1}`).font = { name: fontBase, size: 9.5 };
  sheet.getCell(`D${certStart + 1}`).value =
    'Certified that the amount shown in col. 21 have been deposited in the respective bank account of the worker and the copy the bank statement duly endorsed by the bank has been enclosed.';
  sheet.getCell(`D${certStart + 1}`).font = { name: fontBase, size: 9.5 };

  sheet.mergeCells(`D${certStart + 2}:U${certStart + 2}`);
  sheet.getCell(`D${certStart + 2}`).value = '* Strike out whichever is not applicable.';
  sheet.getCell(`D${certStart + 2}`).font = { name: fontBase, size: 9.5 };

  // Exact column widths matching Image 2 proportions
  const colWidths = [
    5.5, // SL NO
    22, // Name
    9, // Designation
    7, // Days
    7, // Rate
    10, // Basic Wages
    7, // OT Hrs
    8, // OT Rate
    9, // Total OT
    10, // Statutory Allowance
    10, // Non Statutory Allowance
    7, // Shift Allowance
    11, // Gross Wages
    10, // Wages for PF
    10, // PF Ded
    7.5, // ESIC Ded
    8.5, // Final Ded
    10, // Total Ded
    11, // Net Wages
    16, // Signature / Thumb Impression
    10.5, // PF/EDLI Admin
    8.5, // ESIC Cont
    10, // Remarks
    15.5, // UAN NO
  ];
  colWidths.forEach((w, idx) => {
    sheet.getColumn(idx + 1).width = w;
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `IOCL-Annexure-IV-${periodMonth}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function exportAnnexureIVPDF(params: AnnexureIVExportParams): void {
  const { periodMonth, columns, rows, meta } = params;
  // A3 landscape (420mm x 297mm) fits all 24 columns of IOCL Annexure IV cleanly and legibly
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a3' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 420
  const marginX = 8;
  const usableWidth = pageWidth - marginX * 2; // 404mm

  let y = 11;
  doc.setFont('times', 'bold');
  doc.setFontSize(12.5);
  doc.setTextColor(0, 0, 0);
  doc.text('MONTHLY WAGE SHEET FOR CONTRACT WORKERS (Annexure iv)', pageWidth / 2, y, { align: 'center' });

  y += 6;
  doc.setFont('times', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Name & address of the Contractor:   ${meta.contractorName || 'M/s Gulshan Kumar'}`, marginX, y);
  y += 4.5;
  doc.text(`Name of the principal employer:   ${meta.principalEmployer || 'IOCL ,Guwahati Refinery'}`, marginX, y);
  y += 4.5;
  doc.text(`Work Order No.: ${meta.workOrderNo || '—'}     Work Order Dt.: ${meta.workOrderDate || '—'}`, marginX, y);
  y += 4.5;
  doc.text(`Nature and location of work :- ${meta.natureAndLocationOfWork || '—'}`, marginX, y);
  y += 4.5;
  doc.text(`Nature of job :   ${meta.natureOfJob || 'Civil job'}`, marginX, y);
  y += 4.8;
  doc.text(`Wage Period: ${meta.wagePeriodText}`, marginX, y);
  doc.setFont('times', 'bold');
  doc.text(`For the month of : ${meta.forMonthText}`, marginX + 95, y);

  const colNumRow = Array.from({ length: 24 }, (_, i) => (i < 23 ? String(i + 1) : ''));
  const formattedBody = (rows.length > 0 ? rows : [columns.map((_, i) => (i === 1 ? 'No payroll or attendance records found for this month' : ''))]).map(
    (r) =>
      r.map((cell, ci) => {
        if (ci === 0 || ci === 1 || ci === 2 || ci === 19 || ci === 22 || ci === 23) return String(cell ?? '');
        return fmtNum2(cell);
      })
  );

  const totals = meta.totals || {};
  if (rows.length > 0) {
    formattedBody.push([
      '',
      'TOTAL',
      '',
      '',
      '',
      fmtNum2(totals.basicWages ?? 0),
      fmtNum2(totals.overtimeHours ?? 0),
      '',
      fmtNum2(totals.overtimeWages ?? 0),
      fmtNum2(totals.statutoryAllowance ?? 0),
      fmtNum2(totals.nonStatutoryAllowance ?? 0),
      totals.shiftAllowance ? fmtNum2(totals.shiftAllowance) : '',
      fmtNum2(totals.grossWages ?? 0),
      fmtNum2(totals.wagesForPf ?? 0),
      fmtNum2(totals.pfDeduction ?? 0),
      totals.esicDeduction ? fmtNum2(totals.esicDeduction) : '',
      totals.finalDeduction ? fmtNum2(totals.finalDeduction) : '',
      fmtNum2(totals.totalDeductions ?? 0),
      String(Math.round(Number(totals.netWagesPayable ?? 0))),
      '',
      fmtNum2(totals.pfAdminCharge ?? 0),
      totals.esicContribution ? fmtNum2(totals.esicContribution) : '',
      '',
      '',
    ]);
  }

  const pdfColumns = columns.map((c) =>
    c
      .replace('skill/unskill', 'skill / unskill')
      .replace('Worker(Col13-Col18)', 'Worker (Col 13 - Col 18)')
      .replace('(Col 4XCol 5)', '(Col 4 x Col 5)')
      .replace('Col7 x Col 8', 'Col 7 x Col 8')
      .replace('Col 6+Col 9+Col 10+Col 11+Col 12', 'Col 6 + 9 + 10 + 11 + 12')
      .replace('Col 15+Col 16+Col17', 'Col 15 + 16 + 17')
      .replace('Signature /Thumb', 'Signature / Thumb')
      .replace('PF/EDLI& other admn charge@', 'PF / EDLI & admin charge @ ')
      .replace('/Advances', ' / Advances')
  );

  autoTable(doc, {
    startY: y + 3,
    tableWidth: usableWidth,
    margin: { left: marginX, right: marginX, bottom: 26 },
    head: [pdfColumns, colNumRow],
    body: formattedBody,
    theme: 'grid',
    styles: {
      font: 'times',
      fontSize: 6.4,
      cellPadding: 0.75,
      textColor: [0, 0, 0],
      lineColor: [0, 0, 0],
      lineWidth: 0.2,
      valign: 'middle',
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [255, 255, 255],
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      fontSize: 5.5,
      cellPadding: 0.7,
      halign: 'center',
      valign: 'middle',
    },
    columnStyles: {
      0: { halign: 'center', cellWidth: 8 },
      1: { halign: 'left', fontStyle: 'bold', cellWidth: 28 },
      2: { halign: 'center' },
      3: { halign: 'right' },
      4: { halign: 'right', fontStyle: 'bold' },
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right' },
      9: { halign: 'right' },
      10: { halign: 'right' },
      11: { halign: 'right' },
      12: { halign: 'right' },
      13: { halign: 'right' },
      14: { halign: 'right' },
      15: { halign: 'right' },
      16: { halign: 'right' },
      17: { halign: 'right' },
      18: { halign: 'right', fontStyle: 'bold' },
      19: { halign: 'center', cellWidth: 22 },
      20: { halign: 'right' },
      21: { halign: 'right' },
      22: { halign: 'left' },
      23: { halign: 'left', cellWidth: 22 },
    },
    didParseCell: (hookData) => {
      if (rows.length > 0 && hookData.section === 'body' && hookData.row.index === formattedBody.length - 1) {
        hookData.cell.styles.fontStyle = 'bold';
        hookData.cell.styles.fillColor = [248, 250, 252];
      }
    },
  });

  const endY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY || 220;
  let fy = Math.min(endY + 10, doc.internal.pageSize.getHeight() - 28);
  doc.setFont('times', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(0, 0, 0);
  doc.text('Signature of the Contractor', pageWidth - marginX - 5, fy, { align: 'right' });

  fy += 7;
  doc.text(
    '1  Certified that the amount shown in Columns have been paid to the workmen concern in my presence on ...................',
    marginX + 18,
    fy
  );
  fy += 4.5;
  doc.text(
    '2  Certified that the amount shown in col. 21 have been deposited in the respective bank account of the worker and the copy the bank statement duly endorsed by the bank has been enclosed.',
    marginX + 18,
    fy
  );
  fy += 4.5;
  doc.text('* Strike out whichever is not applicable.', marginX + 18, fy);

  doc.save(`IOCL-Annexure-IV-${periodMonth}.pdf`);
}

export const TODAY_ISO = () => new Date().toISOString().slice(0, 10);
export const CURRENT_MONTH_ISO = () => new Date().toISOString().slice(0, 7);
