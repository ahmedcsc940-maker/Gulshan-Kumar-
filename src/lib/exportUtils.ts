import ExcelJS from 'exceljs';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';

export type ExportFormat = 'pdf' | 'excel' | 'csv';

export interface ReportCompanyHeader {
  companyName: string;
  brandName: string;
  companyAddress?: string;
  contractorPfCode?: string;
  contractorEsicCode?: string;
  labourLicenseNo?: string;
  ioclVendorCode?: string;
}

const DEFAULT_COMPANY_HEADER: ReportCompanyHeader = {
  companyName: 'M/s Gulshan Kumar',
  brandName: 'Contractor Management System',
};

const COMPANY_TAGLINE = 'Trust • Service • Growth';

let activeCompanyHeader: ReportCompanyHeader = { ...DEFAULT_COMPANY_HEADER };

export function setReportCompanyHeader(partial: {
  company_name?: string;
  companyName?: string;
  company_address?: string;
  companyAddress?: string;
  contractor_pf_code?: string;
  contractorPfCode?: string;
  contractor_esic_code?: string;
  contractorEsicCode?: string;
  labour_license_no?: string;
  labourLicenseNo?: string;
  iocl_vendor_code?: string;
  ioclVendorCode?: string;
}): void {
  const name = (partial.companyName || partial.company_name || '').trim();
  activeCompanyHeader = {
    companyName: name || DEFAULT_COMPANY_HEADER.companyName,
    brandName: DEFAULT_COMPANY_HEADER.brandName,
    companyAddress: (partial.companyAddress ?? partial.company_address ?? '').trim() || undefined,
    contractorPfCode: (partial.contractorPfCode ?? partial.contractor_pf_code ?? '').trim() || undefined,
    contractorEsicCode: (partial.contractorEsicCode ?? partial.contractor_esic_code ?? '').trim() || undefined,
    labourLicenseNo: (partial.labourLicenseNo ?? partial.labour_license_no ?? '').trim() || undefined,
    ioclVendorCode: (partial.ioclVendorCode ?? partial.iocl_vendor_code ?? '').trim() || undefined,
  };
}

export function getReportCompanyHeader(override?: {
  company_name?: string;
  companyName?: string;
  company_address?: string;
  companyAddress?: string;
  contractor_pf_code?: string;
  contractorPfCode?: string;
  contractor_esic_code?: string;
  contractorEsicCode?: string;
  labour_license_no?: string;
  labourLicenseNo?: string;
  iocl_vendor_code?: string;
  ioclVendorCode?: string;
}): ReportCompanyHeader {
  if (!override) return { ...activeCompanyHeader };
  const name = (override.companyName || override.company_name || '').trim();
  return {
    companyName: name || activeCompanyHeader.companyName,
    brandName: activeCompanyHeader.brandName,
    companyAddress:
      (override.companyAddress ?? override.company_address ?? activeCompanyHeader.companyAddress ?? '').trim() ||
      undefined,
    contractorPfCode:
      (override.contractorPfCode ?? override.contractor_pf_code ?? activeCompanyHeader.contractorPfCode ?? '').trim() ||
      undefined,
    contractorEsicCode:
      (override.contractorEsicCode ?? override.contractor_esic_code ?? activeCompanyHeader.contractorEsicCode ?? '').trim() ||
      undefined,
    labourLicenseNo:
      (override.labourLicenseNo ?? override.labour_license_no ?? activeCompanyHeader.labourLicenseNo ?? '').trim() ||
      undefined,
    ioclVendorCode:
      (override.ioclVendorCode ?? override.iocl_vendor_code ?? activeCompanyHeader.ioclVendorCode ?? '').trim() ||
      undefined,
  };
}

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

export const TODAY_ISO = () => new Date().toISOString().slice(0, 10);
export const CURRENT_MONTH_ISO = () => new Date().toISOString().slice(0, 7);
