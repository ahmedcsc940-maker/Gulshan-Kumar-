import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from '@cantoo/pdf-lib';

export interface ResidenceHistoryEntry {
  from_date: string;
  to_date: string;
  address: string;
  police_station_district: string;
}

export interface ReferencePerson {
  name: string;
  address: string;
  mobile: string;
}

export interface GatePassSensitivePii {
  aadhaar_number: string;
  pan_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  contractor_pan: string;
  contractor_aadhaar: string;
}

export interface GatePassFormData {
  // Application metadata
  refinery_unit: string;
  category_type: 'General' | 'TT Crew' | 'Security Guard';
  application_date: string;
  location_name: string;
  work_order_number: string;

  // 1-3: Worker Personal Particulars
  full_name: string;
  father_name: string;
  date_of_birth: string;
  age: string;
  blood_group: string;
  identification_mark: string;

  // 4-7: Addresses & Contact
  present_address: string;
  present_period_of_stay: string;
  past_address: string;
  village_town: string;
  post_office: string;
  police_station: string;
  district: string;
  pin_code: string;
  state: string;
  mobile_number: string;
  permanent_address: string;

  // 8-10: ID & Employment Background
  id_proof_type: string;
  other_govt_id_number: string;
  place_of_birth: string;
  previous_contract_employment: string;

  // 11: Last 5 Years Residence History
  residence_history: ResidenceHistoryEntry[];

  // 12: Character / Antecedent Criminal Declaration
  arrest_prosecution_flag: 'No' | 'Yes' | '';
  arrest_prosecution_details: string;

  // 13: Two References
  references: [ReferencePerson, ReferencePerson];

  // 14: Statutory, Banking & Previous Pass
  uan_number: string;
  previous_pf_number: string;
  bank_name: string;
  bank_branch: string;
  previous_pass_reference: string;

  // 15: TT Crew Specific
  tt_driving_licence_no: string;
  tt_dl_validity: string;
  tt_issuing_authority: string;
  tt_vehicle_reg_no: string;

  // 16: Security Guard Specific
  sg_esm_status: '' | 'ESM' | 'Non-ESM';
  sg_service_book_ref: string;
  sg_rank_unit: string;

  // 17: Worker Declaration
  declaration_place: string;
  declaration_date: string;

  // 18: Contractor Details
  contractor_name: string;
  contractor_father_name: string;
  contractor_mobile: string;
  contractor_address: string;
  work_order_date: string;
  name_of_work: string;
  work_order_completion_date: string;
  contractor_pf_code: string;
  contractor_esi_code: string;
}

export interface GatePassFullPayload extends GatePassFormData, GatePassSensitivePii {}

export interface MissingFieldItem {
  key: string;
  label: string;
  section: string;
}

export function createEmptyGatePassData(): GatePassFullPayload {
  return {
    refinery_unit: 'IOCL Guwahati Refinery',
    category_type: 'General',
    application_date: new Date().toISOString().slice(0, 10),
    location_name: '',
    work_order_number: '',

    full_name: '',
    father_name: '',
    date_of_birth: '',
    age: '',
    blood_group: '',
    identification_mark: '',

    present_address: '',
    present_period_of_stay: '',
    past_address: '',
    village_town: '',
    post_office: '',
    police_station: '',
    district: '',
    pin_code: '',
    state: '',
    mobile_number: '',
    permanent_address: '',

    id_proof_type: 'Aadhaar Card',
    other_govt_id_number: '',
    aadhaar_number: '',
    pan_number: '',
    place_of_birth: '',
    previous_contract_employment: '',

    residence_history: [
      { from_date: '', to_date: '', address: '', police_station_district: '' },
      { from_date: '', to_date: '', address: '', police_station_district: '' },
      { from_date: '', to_date: '', address: '', police_station_district: '' },
    ],

    arrest_prosecution_flag: '',
    arrest_prosecution_details: '',

    references: [
      { name: '', address: '', mobile: '' },
      { name: '', address: '', mobile: '' },
    ],

    uan_number: '',
    previous_pf_number: '',
    bank_name: '',
    bank_branch: '',
    bank_account_number: '',
    bank_ifsc: '',
    previous_pass_reference: '',

    tt_driving_licence_no: '',
    tt_dl_validity: '',
    tt_issuing_authority: '',
    tt_vehicle_reg_no: '',

    sg_esm_status: '',
    sg_service_book_ref: '',
    sg_rank_unit: '',

    declaration_place: 'Guwahati',
    declaration_date: new Date().toISOString().slice(0, 10),

    contractor_name: 'M/s Gulshan Kumar',
    contractor_father_name: '',
    contractor_mobile: '',
    contractor_address: '',
    contractor_pan: '',
    contractor_aadhaar: '',
    work_order_date: '',
    name_of_work: '',
    work_order_completion_date: '',
    contractor_pf_code: '',
    contractor_esi_code: '',
  };
}

export function calculateAgeFromDob(dob: string): string {
  const clean = String(dob || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const birth = new Date(`${clean}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return '';
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) {
    age--;
  }
  return age >= 14 && age <= 100 ? String(age) : '';
}

export function computeMissingRequiredFields(
  data: GatePassFullPayload,
  hasPhoto: boolean
): MissingFieldItem[] {
  const missing: MissingFieldItem[] = [];
  const req = (val: string | undefined | null, key: string, label: string, section: string) => {
    if (!String(val || '').trim()) {
      missing.push({ key, label, section });
    }
  };

  req(data.full_name, 'full_name', 'Worker Full Name', 'Worker Personal Particulars');
  req(data.father_name, 'father_name', "Father's / Husband's Name", 'Worker Personal Particulars');
  req(data.date_of_birth, 'date_of_birth', 'Date of Birth', 'Worker Personal Particulars');
  req(data.blood_group, 'blood_group', 'Blood Group', 'Worker Personal Particulars');
  req(data.identification_mark, 'identification_mark', 'Identification Mark', 'Worker Personal Particulars');
  req(data.present_address, 'present_address', 'Present Address', 'Address & Contact');
  req(data.present_period_of_stay, 'present_period_of_stay', 'Period of Stay at Present Address', 'Address & Contact');
  req(data.police_station, 'police_station', 'Police Station', 'Address & Contact');
  req(data.district, 'district', 'District', 'Address & Contact');
  req(data.pin_code, 'pin_code', 'PIN Code', 'Address & Contact');
  req(data.state, 'state', 'State', 'Address & Contact');
  req(data.mobile_number, 'mobile_number', 'Mobile Number', 'Address & Contact');
  req(data.permanent_address, 'permanent_address', 'Permanent Address', 'Address & Contact');

  if (!String(data.aadhaar_number || '').trim() && !String(data.other_govt_id_number || '').trim()) {
    missing.push({ key: 'aadhaar_number', label: 'Aadhaar Number or Other Govt. ID', section: 'Identity & Background' });
  }
  req(data.place_of_birth, 'place_of_birth', 'Place of Birth', 'Identity & Background');
  req(data.arrest_prosecution_flag, 'arrest_prosecution_flag', 'Arrest / Prosecution Declaration (Yes/No)', 'Character Verification');
  if (data.arrest_prosecution_flag === 'Yes') {
    req(data.arrest_prosecution_details, 'arrest_prosecution_details', 'Arrest / Prosecution Details', 'Character Verification');
  }
  req(data.references?.[0]?.name, 'ref_1_name', 'Reference 1 Name', 'References');
  req(data.references?.[0]?.mobile, 'ref_1_mobile', 'Reference 1 Mobile', 'References');
  req(data.references?.[1]?.name, 'ref_2_name', 'Reference 2 Name', 'References');
  req(data.references?.[1]?.mobile, 'ref_2_mobile', 'Reference 2 Mobile', 'References');

  if (data.category_type === 'TT Crew') {
    req(data.tt_driving_licence_no, 'tt_driving_licence_no', 'Driving Licence Number', 'TT Crew Particulars');
    req(data.tt_dl_validity, 'tt_dl_validity', 'Driving Licence Validity', 'TT Crew Particulars');
    req(data.tt_issuing_authority, 'tt_issuing_authority', 'DL Issuing Authority', 'TT Crew Particulars');
    req(data.tt_vehicle_reg_no, 'tt_vehicle_reg_no', 'Vehicle Registration Number', 'TT Crew Particulars');
  }
  if (data.category_type === 'Security Guard') {
    req(data.sg_esm_status, 'sg_esm_status', 'ESM / Non-ESM Status', 'Security Guard Particulars');
    if (data.sg_esm_status === 'ESM') {
      req(data.sg_service_book_ref, 'sg_service_book_ref', 'Service Book Reference', 'Security Guard Particulars');
    }
  }

  req(data.contractor_name, 'contractor_name', 'Contractor / Firm Name', 'Contractor Details');
  req(data.contractor_mobile, 'contractor_mobile', 'Contractor Mobile Number', 'Contractor Details');
  req(data.contractor_address, 'contractor_address', 'Contractor Full Address', 'Contractor Details');
  req(data.work_order_number, 'work_order_number', 'Work Order Number', 'Contractor Details');
  req(data.name_of_work, 'name_of_work', 'Name of Work', 'Contractor Details');
  req(data.work_order_completion_date, 'work_order_completion_date', 'Work Order Completion Date', 'Contractor Details');

  if (!hasPhoto) {
    missing.push({ key: 'photo_file_id', label: 'Recent Colour Passport-Size Photograph', section: 'Photograph' });
  }

  return missing;
}

/**
 * Sanitize text so Helvetica WinAnsi encoding never throws on special unicode characters.
 */
function pdfSafe(input: unknown): string {
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u20B9/g, 'Rs.')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDisplayDate(iso: string): string {
  const s = pdfSafe(iso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-');
    return `${d}-${m}-${y}`;
  }
  return s;
}

function wrapTextToLines(text: string, font: PDFFont, fontSize: number, maxWidth: number, maxLines: number): string[] {
  const clean = pdfSafe(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  const pushWordHard = (word: string) => {
    let chunk = '';
    for (const ch of word) {
      if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
        chunk += ch;
      } else {
        if (chunk) lines.push(chunk);
        chunk = ch;
        if (lines.length >= maxLines) return '';
      }
    }
    return chunk;
  };

  for (const w of words) {
    if (lines.length >= maxLines) break;
    const candidate = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else if (!current) {
      current = pushWordHard(w);
    } else {
      lines.push(current);
      if (lines.length >= maxLines) {
        current = '';
        break;
      }
      if (font.widthOfTextAtSize(w, fontSize) <= maxWidth) {
        current = w;
      } else {
        current = pushWordHard(w);
      }
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines) {
    // Ensure final line stays strictly inside maxWidth
    let last = lines[maxLines - 1];
    while (last.length > 3 && font.widthOfTextAtSize(last, fontSize) > maxWidth) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = last;
  }
  return lines;
}

const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN = 26;
const CONTENT_W = A4_WIDTH - MARGIN * 2; // 543.28 pt
const BLACK = rgb(0.08, 0.09, 0.12);
const DARK_NAVY = rgb(0.04, 0.24, 0.52);
const MUTED = rgb(0.32, 0.36, 0.42);
const BORDER = rgb(0.18, 0.2, 0.24);
const SHADE = rgb(0.94, 0.96, 0.98);
const HEADER_BG = rgb(0.9, 0.93, 0.97);

interface DrawCtx {
  page: PDFPage;
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
}

function drawBoxCell(
  ctx: DrawCtx,
  x: number,
  topY: number,
  w: number,
  h: number,
  opts: {
    fill?: ReturnType<typeof rgb>;
    borderWidth?: number;
    label?: string;
    value?: string;
    labelSize?: number;
    valueSize?: number;
    valueBold?: boolean;
    alignCenter?: boolean;
    inlineLabel?: boolean;
    padX?: number;
    padY?: number;
  }
) {
  const {
    fill,
    borderWidth = 0.6,
    label = '',
    value = '',
    labelSize = 7,
    valueSize = 8.2,
    valueBold = false,
    alignCenter = false,
    inlineLabel = false,
    padX = 4,
    padY = 3,
  } = opts;

  const bottomY = topY - h;
  ctx.page.drawRectangle({
    x,
    y: bottomY,
    width: w,
    height: h,
    color: fill,
    borderColor: BORDER,
    borderWidth,
  });

  const innerW = Math.max(10, w - padX * 2);

  if (inlineLabel && label) {
    const labelStr = pdfSafe(label);
    const valStr = pdfSafe(value);
    const lw = ctx.bold.widthOfTextAtSize(labelStr + ' ', labelSize);
    const baselineY = topY - padY - labelSize - 1;
    ctx.page.drawText(labelStr, {
      x: x + padX,
      y: baselineY,
      size: labelSize,
      font: ctx.bold,
      color: MUTED,
    });
    if (valStr) {
      const remW = Math.max(16, innerW - lw);
      const vFont = valueBold ? ctx.bold : ctx.regular;
      const lines = wrapTextToLines(valStr, vFont, valueSize, remW, Math.max(1, Math.floor((h - padY * 2) / (valueSize + 2))));
      lines.forEach((line, idx) => {
        ctx.page.drawText(line, {
          x: idx === 0 ? x + padX + lw : x + padX,
          y: baselineY - idx * (valueSize + 2),
          size: valueSize,
          font: vFont,
          color: BLACK,
        });
      });
    }
    return;
  }

  let cursorY = topY - padY;
  if (label) {
    const labelLines = wrapTextToLines(label, ctx.bold, labelSize, innerW, 2);
    for (const ln of labelLines) {
      cursorY -= labelSize + 1.5;
      if (cursorY < bottomY + 1) break;
      const drawX = alignCenter
        ? x + Math.max(padX, (w - ctx.bold.widthOfTextAtSize(ln, labelSize)) / 2)
        : x + padX;
      ctx.page.drawText(ln, {
        x: drawX,
        y: cursorY,
        size: labelSize,
        font: ctx.bold,
        color: MUTED,
      });
    }
    cursorY -= 2;
  }

  if (value) {
    const vFont = valueBold ? ctx.bold : ctx.regular;
    const availH = Math.max(valueSize + 2, cursorY - bottomY - 2);
    const maxLines = Math.max(1, Math.floor(availH / (valueSize + 2.2)));
    const valLines = wrapTextToLines(value, vFont, valueSize, innerW, maxLines);
    for (const ln of valLines) {
      cursorY -= valueSize + 2;
      if (cursorY < bottomY + 2) break;
      const drawX = alignCenter
        ? x + Math.max(padX, (w - vFont.widthOfTextAtSize(ln, valueSize)) / 2)
        : x + padX;
      ctx.page.drawText(ln, {
        x: drawX,
        y: cursorY,
        size: valueSize,
        font: vFont,
        color: BLACK,
      });
    }
  }
}

function drawSectionBanner(ctx: DrawCtx, x: number, topY: number, w: number, h: number, title: string) {
  ctx.page.drawRectangle({
    x,
    y: topY - h,
    width: w,
    height: h,
    color: HEADER_BG,
    borderColor: BORDER,
    borderWidth: 0.75,
  });
  ctx.page.drawText(pdfSafe(title), {
    x: x + 5,
    y: topY - h + 4.5,
    size: 8.2,
    font: ctx.bold,
    color: DARK_NAVY,
  });
}

function drawNumberedRow(
  ctx: DrawCtx,
  x: number,
  topY: number,
  w: number,
  h: number,
  slNo: string,
  label: string,
  value: string,
  opts?: { labelW?: number; valueBold?: boolean; valueSize?: number }
) {
  const slW = 24;
  const labelW = opts?.labelW ?? 172;
  const valW = w - slW - labelW;

  // Sl. No. cell
  ctx.page.drawRectangle({
    x,
    y: topY - h,
    width: slW,
    height: h,
    color: SHADE,
    borderColor: BORDER,
    borderWidth: 0.6,
  });
  const slStr = pdfSafe(slNo);
  ctx.page.drawText(slStr, {
    x: x + (slW - ctx.bold.widthOfTextAtSize(slStr, 7.8)) / 2,
    y: topY - 12,
    size: 7.8,
    font: ctx.bold,
    color: BLACK,
  });

  // Label cell
  ctx.page.drawRectangle({
    x: x + slW,
    y: topY - h,
    width: labelW,
    height: h,
    borderColor: BORDER,
    borderWidth: 0.6,
  });
  const lLines = wrapTextToLines(label, ctx.bold, 7.6, labelW - 8, Math.max(1, Math.floor((h - 4) / 9.5)));
  lLines.forEach((ln, idx) => {
    ctx.page.drawText(ln, {
      x: x + slW + 4,
      y: topY - 11 - idx * 9.5,
      size: 7.6,
      font: ctx.bold,
      color: BLACK,
    });
  });

  // Value cell
  ctx.page.drawRectangle({
    x: x + slW + labelW,
    y: topY - h,
    width: valW,
    height: h,
    borderColor: BORDER,
    borderWidth: 0.6,
  });
  const vSize = opts?.valueSize ?? 8.2;
  const vFont = opts?.valueBold ? ctx.bold : ctx.regular;
  const vLines = wrapTextToLines(value, vFont, vSize, valW - 8, Math.max(1, Math.floor((h - 4) / (vSize + 2.2))));
  vLines.forEach((ln, idx) => {
    ctx.page.drawText(ln, {
      x: x + slW + labelW + 4,
      y: topY - 11.5 - idx * (vSize + 2.2),
      size: vSize,
      font: vFont,
      color: BLACK,
    });
  });
}

export async function generateIoclGatePassPdfBuffer(params: {
  data: GatePassFullPayload;
  applicationCode: string;
  versionNumber: number;
  workerStaffCode: string;
  photoBuffer?: Buffer | null;
  photoMimeType?: string | null;
}): Promise<Buffer> {
  const { data, applicationCode, versionNumber, workerStaffCode, photoBuffer, photoMimeType } = params;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`IOCL Guwahati Refinery Gate Pass Form — ${pdfSafe(data.full_name || workerStaffCode)}`);
  pdfDoc.setSubject('IOCL Gate Pass & Character / Antecedent Verification Application Form');
  pdfDoc.setCreator('M/s Gulshan Kumar Contract Management System (GK CMS)');

  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const italic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);

  // =========================================================================
  // PAGE 1 — WORKER PARTICULARS, RESIDENCE HISTORY, ANTECEDENTS & REFERENCES
  // =========================================================================
  const page1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  const ctx1: DrawCtx = { page: page1, regular, bold, italic };

  // Outer form frame
  page1.drawRectangle({
    x: MARGIN - 4,
    y: MARGIN - 4,
    width: CONTENT_W + 8,
    height: A4_HEIGHT - (MARGIN - 4) * 2,
    borderColor: BLACK,
    borderWidth: 1.1,
  });

  let y = A4_HEIGHT - MARGIN;
  const photoW = 86;
  const photoH = 104;
  const headerLeftW = CONTENT_W - photoW - 6;

  // Header Title Block (Left of photo)
  page1.drawRectangle({
    x: MARGIN,
    y: y - photoH,
    width: headerLeftW,
    height: photoH,
    color: SHADE,
    borderColor: BORDER,
    borderWidth: 0.75,
  });

  const drawCenteredIn = (text: string, topOffset: number, size: number, font: PDFFont, color = BLACK) => {
    const s = pdfSafe(text);
    const tw = font.widthOfTextAtSize(s, size);
    page1.drawText(s, {
      x: MARGIN + Math.max(4, (headerLeftW - tw) / 2),
      y: y - topOffset,
      size,
      font,
      color,
    });
  };

  drawCenteredIn('INDIAN OIL CORPORATION LIMITED (REFINERIES DIVISION)', 17, 10.5, bold, DARK_NAVY);
  drawCenteredIn(
    `${pdfSafe(data.refinery_unit || 'IOCL Guwahati Refinery').toUpperCase()}, NOONMATI, GUWAHATI - 781020`,
    31,
    8.5,
    bold,
    BLACK
  );
  page1.drawLine({
    start: { x: MARGIN + 18, y: y - 37 },
    end: { x: MARGIN + headerLeftW - 18, y: y - 37 },
    thickness: 0.7,
    color: DARK_NAVY,
  });
  drawCenteredIn('APPLICATION FORM FOR CONTRACTOR WORKER GATE PASS', 51, 9.5, bold, BLACK);
  drawCenteredIn('& CHARACTER / ANTECEDENT VERIFICATION FORM', 64, 9.2, bold, DARK_NAVY);

  // Meta strip inside header box
  const metaY = y - 82;
  page1.drawLine({
    start: { x: MARGIN, y: metaY + 8 },
    end: { x: MARGIN + headerLeftW, y: metaY + 8 },
    thickness: 0.5,
    color: BORDER,
  });
  page1.drawText(
    pdfSafe(`App Ref: ${applicationCode} (v${versionNumber})   |   Worker ID: ${workerStaffCode || '—'}`),
    { x: MARGIN + 8, y: metaY - 2, size: 7.4, font: bold, color: BLACK }
  );
  page1.drawText(
    pdfSafe(
      `Category: ${data.category_type || 'General'}   |   Work Order: ${data.work_order_number || '—'}   |   Date: ${formatDisplayDate(data.application_date) || '—'}`
    ),
    { x: MARGIN + 8, y: metaY - 14, size: 7.3, font: regular, color: MUTED }
  );

  // Right-side Passport Photo Box
  const photoX = MARGIN + headerLeftW + 6;
  const photoBottomY = y - photoH;
  page1.drawRectangle({
    x: photoX,
    y: photoBottomY,
    width: photoW,
    height: photoH,
    color: rgb(1, 1, 1),
    borderColor: BLACK,
    borderWidth: 0.9,
  });

  let photoEmbedded = false;
  if (photoBuffer && photoBuffer.length > 0) {
    try {
      const isPng =
        (photoMimeType || '').includes('png') ||
        (photoBuffer.length >= 8 && photoBuffer[0] === 0x89 && photoBuffer[1] === 0x50);
      const isJpg =
        (photoMimeType || '').includes('jpeg') ||
        (photoMimeType || '').includes('jpg') ||
        (photoBuffer.length >= 3 && photoBuffer[0] === 0xff && photoBuffer[1] === 0xd8);
      if (isPng || isJpg) {
        const img = isPng ? await pdfDoc.embedPng(photoBuffer) : await pdfDoc.embedJpg(photoBuffer);
        const pad = 2.5;
        const maxW = photoW - pad * 2;
        const maxH = photoH - pad * 2;
        const scale = Math.min(maxW / img.width, maxH / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        page1.drawImage(img, {
          x: photoX + (photoW - dw) / 2,
          y: photoBottomY + (photoH - dh) / 2,
          width: dw,
          height: dh,
        });
        photoEmbedded = true;
      }
    } catch {
      photoEmbedded = false;
    }
  }
  if (!photoEmbedded) {
    const phLines = ['AFFIX RECENT', 'COLOUR', 'PASSPORT SIZE', 'PHOTOGRAPH', '(ATTESTED BY', 'CONTRACTOR)'];
    phLines.forEach((ln, idx) => {
      const tw = bold.widthOfTextAtSize(ln, 6.6);
      page1.drawText(ln, {
        x: photoX + (photoW - tw) / 2,
        y: y - 24 - idx * 10.5,
        size: 6.6,
        font: bold,
        color: MUTED,
      });
    });
  }

  y -= photoH + 6;

  // PART I BANNER
  drawSectionBanner(ctx1, MARGIN, y, CONTENT_W, 16, 'PART I — WORKER PERSONAL PARTICULARS, ADDRESSES & ANTECEDENT VERIFICATION');
  y -= 16;

  // Row 1: Full Name
  drawNumberedRow(ctx1, MARGIN, y, CONTENT_W, 20, '1', 'Full Name (in BLOCK LETTERS)', (data.full_name || '').toUpperCase(), {
    valueBold: true,
    valueSize: 8.8,
  });
  y -= 20;

  // Row 2: Father's Name
  drawNumberedRow(ctx1, MARGIN, y, CONTENT_W, 20, '2', "Father's / Husband's Name", (data.father_name || '').toUpperCase());
  y -= 20;

  // Row 3: DOB, Age, Blood Group, Identification Mark (4 sub-cells after Sl. No. 3)
  const r3H = 26;
  const slW = 24;
  drawBoxCell(ctx1, MARGIN, y, slW, r3H, { fill: SHADE, value: '3', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const r3Rem = CONTENT_W - slW;
  const wDob = 96;
  const wAge = 64;
  const wBg = 80;
  const wMark = r3Rem - wDob - wAge - wBg;
  const derivedAge = pdfSafe(data.age) || calculateAgeFromDob(data.date_of_birth);
  drawBoxCell(ctx1, MARGIN + slW, y, wDob, r3H, { label: 'Date of Birth', value: formatDisplayDate(data.date_of_birth) });
  drawBoxCell(ctx1, MARGIN + slW + wDob, y, wAge, r3H, { label: 'Age (Yrs)', value: derivedAge });
  drawBoxCell(ctx1, MARGIN + slW + wDob + wAge, y, wBg, r3H, { label: 'Blood Group', value: data.blood_group });
  drawBoxCell(ctx1, MARGIN + slW + wDob + wAge + wBg, y, wMark, r3H, { label: 'Identification Mark', value: data.identification_mark });
  y -= r3H;

  // Row 4: Present Address + Period of Stay
  const r4H = 30;
  drawBoxCell(ctx1, MARGIN, y, slW, r4H, { fill: SHADE, value: '4', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const wPres = Math.round((CONTENT_W - slW) * 0.72);
  const wPeriod = CONTENT_W - slW - wPres;
  drawBoxCell(ctx1, MARGIN + slW, y, wPres, r4H, { label: 'Present Residential Address', value: data.present_address });
  drawBoxCell(ctx1, MARGIN + slW + wPres, y, wPeriod, r4H, { label: 'Period of Stay', value: data.present_period_of_stay });
  y -= r4H;

  // Row 5: Past Address
  drawNumberedRow(ctx1, MARGIN, y, CONTENT_W, 24, '5', 'Past / Previous Residential Address', data.past_address);
  y -= 24;

  // Row 6: Village/Town, PO, PS, District, PIN, State, Mobile (2-tier grid inside Row 6)
  const r6TopH = 24;
  const r6BotH = 24;
  const r6Total = r6TopH + r6BotH;
  drawBoxCell(ctx1, MARGIN, y, slW, r6Total, { fill: SHADE, value: '6', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const r6W = CONTENT_W - slW;
  const q1 = Math.floor(r6W / 3);
  const q2 = Math.floor(r6W / 3);
  const q3 = r6W - q1 - q2;
  drawBoxCell(ctx1, MARGIN + slW, y, q1, r6TopH, { label: 'Village / Town', value: data.village_town });
  drawBoxCell(ctx1, MARGIN + slW + q1, y, q2, r6TopH, { label: 'Post Office (P.O.)', value: data.post_office });
  drawBoxCell(ctx1, MARGIN + slW + q1 + q2, y, q3, r6TopH, { label: 'Police Station (P.S.)', value: data.police_station });

  const b1 = Math.floor(r6W * 0.28);
  const b2 = Math.floor(r6W * 0.18);
  const b3 = Math.floor(r6W * 0.26);
  const b4 = r6W - b1 - b2 - b3;
  drawBoxCell(ctx1, MARGIN + slW, y - r6TopH, b1, r6BotH, { label: 'District', value: data.district });
  drawBoxCell(ctx1, MARGIN + slW + b1, y - r6TopH, b2, r6BotH, { label: 'PIN Code', value: data.pin_code });
  drawBoxCell(ctx1, MARGIN + slW + b1 + b2, y - r6TopH, b3, r6BotH, { label: 'State', value: data.state });
  drawBoxCell(ctx1, MARGIN + slW + b1 + b2 + b3, y - r6TopH, b4, r6BotH, { label: 'Mobile Number', value: data.mobile_number, valueBold: true });
  y -= r6Total;

  // Row 7: Permanent Address
  drawNumberedRow(ctx1, MARGIN, y, CONTENT_W, 28, '7', 'Permanent Home Address', data.permanent_address);
  y -= 28;

  // Row 8: Aadhaar / Govt ID & PAN
  const r8H = 26;
  drawBoxCell(ctx1, MARGIN, y, slW, r8H, { fill: SHADE, value: '8', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const idW = Math.floor((CONTENT_W - slW) * 0.64);
  const panW = CONTENT_W - slW - idW;
  const govtIdDisplay = data.aadhaar_number
    ? `Aadhaar: ${data.aadhaar_number}${data.other_govt_id_number ? ` | ${data.id_proof_type || 'Govt ID'}: ${data.other_govt_id_number}` : ''}`
    : data.other_govt_id_number
    ? `${data.id_proof_type || 'Govt ID'}: ${data.other_govt_id_number}`
    : '';
  drawBoxCell(ctx1, MARGIN + slW, y, idW, r8H, { label: 'Aadhaar Number / Other Govt.-Approved ID', value: govtIdDisplay, valueBold: true });
  drawBoxCell(ctx1, MARGIN + slW + idW, y, panW, r8H, { label: 'PAN Number', value: (data.pan_number || '').toUpperCase(), valueBold: true });
  y -= r8H;

  // Row 9: Place of Birth
  drawNumberedRow(ctx1, MARGIN, y, CONTENT_W, 20, '9', 'Place of Birth (Village/Town, Dist., State)', data.place_of_birth);
  y -= 20;

  // Row 10: Previous Contract Employment Details
  drawNumberedRow(
    ctx1,
    MARGIN,
    y,
    CONTENT_W,
    28,
    '10',
    'Previous Contract Employment Details (Contractor / Site / Period)',
    data.previous_contract_employment
  );
  y -= 28;

  // Row 11: Residence History for the Last Five Years (Table)
  const r11TitleH = 16;
  const r11HdrH = 15;
  const r11RowH = 22;
  const resEntries: ResidenceHistoryEntry[] = [
    data.residence_history?.[0] || { from_date: '', to_date: '', address: '', police_station_district: '' },
    data.residence_history?.[1] || { from_date: '', to_date: '', address: '', police_station_district: '' },
    data.residence_history?.[2] || { from_date: '', to_date: '', address: '', police_station_district: '' },
  ];
  const r11TotalH = r11TitleH + r11HdrH + r11RowH * 3;
  drawBoxCell(ctx1, MARGIN, y, slW, r11TotalH, { fill: SHADE, value: '11', valueBold: true, alignCenter: true, valueSize: 7.8 });

  const subW = CONTENT_W - slW;
  drawBoxCell(ctx1, MARGIN + slW, y, subW, r11TitleH, {
    fill: SHADE,
    value: 'Details of Places of Residence during the Last Five (5) Years',
    valueBold: true,
    valueSize: 7.6,
  });
  let ry = y - r11TitleH;
  const cFrom = 66;
  const cTo = 66;
  const cAddr = 232;
  const cPs = subW - cFrom - cTo - cAddr;
  drawBoxCell(ctx1, MARGIN + slW, ry, cFrom, r11HdrH, { fill: SHADE, value: 'From', valueBold: true, valueSize: 7, alignCenter: true });
  drawBoxCell(ctx1, MARGIN + slW + cFrom, ry, cTo, r11HdrH, { fill: SHADE, value: 'To', valueBold: true, valueSize: 7, alignCenter: true });
  drawBoxCell(ctx1, MARGIN + slW + cFrom + cTo, ry, cAddr, r11HdrH, { fill: SHADE, value: 'Complete Residential Address', valueBold: true, valueSize: 7 });
  drawBoxCell(ctx1, MARGIN + slW + cFrom + cTo + cAddr, ry, cPs, r11HdrH, { fill: SHADE, value: 'Police Station & District', valueBold: true, valueSize: 7 });
  ry -= r11HdrH;

  for (const row of resEntries) {
    drawBoxCell(ctx1, MARGIN + slW, ry, cFrom, r11RowH, { value: formatDisplayDate(row.from_date), valueSize: 7.4, alignCenter: true });
    drawBoxCell(ctx1, MARGIN + slW + cFrom, ry, cTo, r11RowH, { value: formatDisplayDate(row.to_date), valueSize: 7.4, alignCenter: true });
    drawBoxCell(ctx1, MARGIN + slW + cFrom + cTo, ry, cAddr, r11RowH, { value: row.address, valueSize: 7.4 });
    drawBoxCell(ctx1, MARGIN + slW + cFrom + cTo + cAddr, ry, cPs, r11RowH, { value: row.police_station_district, valueSize: 7.4 });
    ry -= r11RowH;
  }
  y -= r11TotalH;

  // Row 12: Arrest / Prosecution / Conviction Declaration
  const r12H = 38;
  drawBoxCell(ctx1, MARGIN, y, slW, r12H, { fill: SHADE, value: '12', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const r12Text =
    data.arrest_prosecution_flag === 'Yes'
      ? `YES — Details: ${data.arrest_prosecution_details || '(Details required)'}`
      : data.arrest_prosecution_flag === 'No'
      ? 'NO — Never arrested, prosecuted, detained, bound down, fined or convicted by any Court of Law.'
      : '';
  drawBoxCell(ctx1, MARGIN + slW, y, subW, r12H, {
    label: 'Have you ever been arrested, prosecuted, kept under detention, bound down, fined, or convicted by a Court of Law? (Yes / No & Full Details if Yes)',
    value: r12Text,
    valueBold: data.arrest_prosecution_flag === 'Yes',
    valueSize: 7.8,
  });
  y -= r12H;

  // Row 13: Two References
  const r13HdrH = 15;
  const r13RowH = 26;
  const r13Total = r13HdrH + r13RowH * 2;
  drawBoxCell(ctx1, MARGIN, y, slW, r13Total, { fill: SHADE, value: '13', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const refNameW = 148;
  const refMobW = 104;
  const refAddrW = subW - refNameW - refMobW;
  drawBoxCell(ctx1, MARGIN + slW, y, refNameW, r13HdrH, { fill: SHADE, value: 'Two References (Name)', valueBold: true, valueSize: 7.2 });
  drawBoxCell(ctx1, MARGIN + slW + refNameW, y, refAddrW, r13HdrH, { fill: SHADE, value: 'Complete Address of Reference', valueBold: true, valueSize: 7.2 });
  drawBoxCell(ctx1, MARGIN + slW + refNameW + refAddrW, y, refMobW, r13HdrH, { fill: SHADE, value: 'Contact Mobile No.', valueBold: true, valueSize: 7.2 });

  const refs: [ReferencePerson, ReferencePerson] = [
    data.references?.[0] || { name: '', address: '', mobile: '' },
    data.references?.[1] || { name: '', address: '', mobile: '' },
  ];
  refs.forEach((ref, idx) => {
    const rowTop = y - r13HdrH - idx * r13RowH;
    drawBoxCell(ctx1, MARGIN + slW, rowTop, refNameW, r13RowH, { value: ref.name ? `${idx + 1}. ${ref.name}` : `${idx + 1}. `, valueSize: 7.6 });
    drawBoxCell(ctx1, MARGIN + slW + refNameW, rowTop, refAddrW, r13RowH, { value: ref.address, valueSize: 7.5 });
    drawBoxCell(ctx1, MARGIN + slW + refNameW + refAddrW, rowTop, refMobW, r13RowH, { value: ref.mobile, valueSize: 7.8 });
  });
  y -= r13Total;

  // Row 14: UAN, Previous PF No., Bank Account Details, Previous Gate Pass Reference
  const r14TopH = 25;
  const r14BotH = 30;
  const r14Total = r14TopH + r14BotH;
  drawBoxCell(ctx1, MARGIN, y, slW, r14Total, { fill: SHADE, value: '14', valueBold: true, alignCenter: true, valueSize: 7.8 });
  const halfSub = Math.floor(subW / 2);
  drawBoxCell(ctx1, MARGIN + slW, y, halfSub, r14TopH, { label: 'UAN (Universal Account Number)', value: data.uan_number });
  drawBoxCell(ctx1, MARGIN + slW + halfSub, y, subW - halfSub, r14TopH, { label: 'Previous PF Account Number', value: data.previous_pf_number });

  const bankSummary = [
    data.bank_name ? `Bank: ${data.bank_name}` : '',
    data.bank_branch ? `Branch: ${data.bank_branch}` : '',
    data.bank_account_number ? `A/c: ${data.bank_account_number}` : '',
    data.bank_ifsc ? `IFSC: ${data.bank_ifsc.toUpperCase()}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
  const bankW = Math.floor(subW * 0.62);
  drawBoxCell(ctx1, MARGIN + slW, y - r14TopH, bankW, r14BotH, { label: 'Bank Account Details (Bank, Branch, A/c No., IFSC)', value: bankSummary, valueSize: 7.5 });
  drawBoxCell(ctx1, MARGIN + slW + bankW, y - r14TopH, subW - bankW, r14BotH, {
    label: 'Previous Gate Pass Ref. No. & Validity',
    value: data.previous_pass_reference,
    valueSize: 7.5,
  });
  y -= r14Total;

  // Page 1 Footer
  page1.drawText(
    pdfSafe(`Page 1 of 2  |  IOCL Guwahati Refinery Gate Pass & Character Verification Form  |  Ref: ${applicationCode} (v${versionNumber})`),
    { x: MARGIN + 2, y: MARGIN + 4, size: 7, font: italic, color: MUTED }
  );

  // =========================================================================
  // PAGE 2 — TT CREW / SECURITY GUARD, DECLARATION, CONTRACTOR & SIGNATURES
  // =========================================================================
  const page2 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  const ctx2: DrawCtx = { page: page2, regular, bold, italic };

  page2.drawRectangle({
    x: MARGIN - 4,
    y: MARGIN - 4,
    width: CONTENT_W + 8,
    height: A4_HEIGHT - (MARGIN - 4) * 2,
    borderColor: BLACK,
    borderWidth: 1.1,
  });

  let y2 = A4_HEIGHT - MARGIN;

  // Page 2 Header strip
  page2.drawRectangle({
    x: MARGIN,
    y: y2 - 28,
    width: CONTENT_W,
    height: 28,
    color: SHADE,
    borderColor: BORDER,
    borderWidth: 0.75,
  });
  page2.drawText(
    pdfSafe(`INDIAN OIL CORPORATION LIMITED — ${data.refinery_unit || 'IOCL Guwahati Refinery'} (PAGE 2 OF 2)`),
    { x: MARGIN + 6, y: y2 - 12, size: 8.8, font: bold, color: DARK_NAVY }
  );
  page2.drawText(
    pdfSafe(`Worker: ${(data.full_name || '—').toUpperCase()}   |   Worker ID: ${workerStaffCode || '—'}   |   App Ref: ${applicationCode} (v${versionNumber})`),
    { x: MARGIN + 6, y: y2 - 23, size: 7.4, font: regular, color: MUTED }
  );
  y2 -= 34;

  // Section 15: For TT Crew Only
  drawSectionBanner(ctx2, MARGIN, y2, CONTENT_W, 16, '15. ADDITIONAL PARTICULARS FOR TANK TRUCK (TT) CREW ONLY (IF APPLICABLE)');
  y2 -= 16;
  const ttH = 26;
  const tt1 = Math.floor(CONTENT_W * 0.27);
  const tt2 = Math.floor(CONTENT_W * 0.19);
  const tt3 = Math.floor(CONTENT_W * 0.29);
  const tt4 = CONTENT_W - tt1 - tt2 - tt3;
  drawBoxCell(ctx2, MARGIN, y2, tt1, ttH, { label: 'Driving Licence Number', value: data.tt_driving_licence_no });
  drawBoxCell(ctx2, MARGIN + tt1, y2, tt2, ttH, { label: 'DL Validity (Upto)', value: formatDisplayDate(data.tt_dl_validity) });
  drawBoxCell(ctx2, MARGIN + tt1 + tt2, y2, tt3, ttH, { label: 'Issuing Authority (RTO)', value: data.tt_issuing_authority });
  drawBoxCell(ctx2, MARGIN + tt1 + tt2 + tt3, y2, tt4, ttH, { label: 'Vehicle Registration No.', value: (data.tt_vehicle_reg_no || '').toUpperCase() });
  y2 -= ttH + 6;

  // Section 16: For Security Guards Only
  drawSectionBanner(ctx2, MARGIN, y2, CONTENT_W, 16, '16. ADDITIONAL PARTICULARS FOR SECURITY GUARDS ONLY (IF APPLICABLE)');
  y2 -= 16;
  const sgH = 26;
  const sg1 = Math.floor(CONTENT_W * 0.26);
  const sg2 = Math.floor(CONTENT_W * 0.42);
  const sg3 = CONTENT_W - sg1 - sg2;
  drawBoxCell(ctx2, MARGIN, y2, sg1, sgH, { label: 'ESM / Non-ESM Status', value: data.sg_esm_status });
  drawBoxCell(ctx2, MARGIN + sg1, y2, sg2, sgH, { label: 'Service Book / Discharge Book Reference', value: data.sg_service_book_ref });
  drawBoxCell(ctx2, MARGIN + sg1 + sg2, y2, sg3, sgH, { label: 'Rank / Force / Unit (if ESM)', value: data.sg_rank_unit });
  y2 -= sgH + 6;

  // Section 17: Worker Declaration & Signature
  drawSectionBanner(ctx2, MARGIN, y2, CONTENT_W, 16, '17. DECLARATION BY THE APPLICANT / WORKER');
  y2 -= 16;
  const declH = 104;
  page2.drawRectangle({
    x: MARGIN,
    y: y2 - declH,
    width: CONTENT_W,
    height: declH,
    borderColor: BORDER,
    borderWidth: 0.75,
  });
  const declText =
    'I hereby solemnly declare that all particulars furnished by me in this Gate Pass and Character & Antecedent Verification Form are true, complete, and correct to the best of my knowledge and belief. I have not suppressed any material fact. I understand that if any statement or document is found false or incorrect at any stage, my Gate Pass is liable to be cancelled immediately without notice and I shall be liable for legal / disciplinary action as per IOCL Refinery Security & CISF regulations. I undertake to abide strictly by all safety, security, and discipline rules inside the refinery premises and surrender the Gate Pass upon completion of work or termination of engagement.';
  const declLines = wrapTextToLines(declText, regular, 7.6, CONTENT_W - 12, 6);
  declLines.forEach((ln, idx) => {
    page2.drawText(ln, {
      x: MARGIN + 6,
      y: y2 - 13 - idx * 10,
      size: 7.6,
      font: regular,
      color: BLACK,
    });
  });

  // Place / Date / Signature line inside Worker Declaration box
  const sigLineY = y2 - declH + 14;
  page2.drawText(pdfSafe(`Place: ${data.declaration_place || '_________________'}`), {
    x: MARGIN + 8,
    y: sigLineY + 14,
    size: 8,
    font: bold,
    color: BLACK,
  });
  page2.drawText(pdfSafe(`Date:  ${formatDisplayDate(data.declaration_date) || '_________________'}`), {
    x: MARGIN + 8,
    y: sigLineY,
    size: 8,
    font: bold,
    color: BLACK,
  });

  const workerSigX = MARGIN + CONTENT_W - 215;
  page2.drawLine({
    start: { x: workerSigX, y: sigLineY + 12 },
    end: { x: MARGIN + CONTENT_W - 10, y: sigLineY + 12 },
    thickness: 0.6,
    color: BORDER,
  });
  page2.drawText('Signature / Left Thumb Impression (LTI) of Worker', {
    x: workerSigX + 4,
    y: sigLineY,
    size: 7.5,
    font: bold,
    color: MUTED,
  });
  y2 -= declH + 6;

  // Section 18: Contractor Details & Undertaking
  drawSectionBanner(ctx2, MARGIN, y2, CONTENT_W, 16, '18. CONTRACTOR / AGENCY PARTICULARS & CERTIFICATION');
  y2 -= 16;

  const cHalf = Math.floor(CONTENT_W / 2);
  // 18a: Contractor Name & Father's Name
  drawBoxCell(ctx2, MARGIN, y2, cHalf, 24, {
    label: 'Name of Contractor / Contracting Firm',
    value: data.contractor_name,
    valueBold: true,
  });
  drawBoxCell(ctx2, MARGIN + cHalf, y2, CONTENT_W - cHalf, 24, {
    label: "Contractor's Father's Name (Proprietor / Partner)",
    value: data.contractor_father_name,
  });
  y2 -= 24;

  // 18b: Mobile, PAN, Aadhaar
  const cm1 = Math.floor(CONTENT_W * 0.30);
  const cm2 = Math.floor(CONTENT_W * 0.32);
  const cm3 = CONTENT_W - cm1 - cm2;
  drawBoxCell(ctx2, MARGIN, y2, cm1, 24, { label: 'Contractor Mobile Number', value: data.contractor_mobile });
  drawBoxCell(ctx2, MARGIN + cm1, y2, cm2, 24, { label: 'Contractor PAN Number', value: (data.contractor_pan || '').toUpperCase() });
  drawBoxCell(ctx2, MARGIN + cm1 + cm2, y2, cm3, 24, { label: 'Contractor Aadhaar Number', value: data.contractor_aadhaar });
  y2 -= 24;

  // 18c: Full Contractor Address
  drawBoxCell(ctx2, MARGIN, y2, CONTENT_W, 28, {
    label: 'Full Postal Address of Contractor / Firm',
    value: data.contractor_address,
  });
  y2 -= 28;

  // 18d: Work Order No., WO Date, WO Completion Date
  const wo1 = Math.floor(CONTENT_W * 0.44);
  const wo2 = Math.floor(CONTENT_W * 0.28);
  const wo3 = CONTENT_W - wo1 - wo2;
  drawBoxCell(ctx2, MARGIN, y2, wo1, 24, { label: 'Work Order Number', value: data.work_order_number, valueBold: true });
  drawBoxCell(ctx2, MARGIN + wo1, y2, wo2, 24, { label: 'Work Order Date', value: formatDisplayDate(data.work_order_date) });
  drawBoxCell(ctx2, MARGIN + wo1 + wo2, y2, wo3, 24, { label: 'Work Order Completion Date', value: formatDisplayDate(data.work_order_completion_date) });
  y2 -= 24;

  // 18e: Name of Work + Location
  const nwW = Math.floor(CONTENT_W * 0.68);
  drawBoxCell(ctx2, MARGIN, y2, nwW, 28, { label: 'Name of Work / Scope of Contract', value: data.name_of_work });
  drawBoxCell(ctx2, MARGIN + nwW, y2, CONTENT_W - nwW, 28, { label: 'Work Location / Area', value: data.location_name });
  y2 -= 28;

  // 18f: PF Code & ESI Code
  drawBoxCell(ctx2, MARGIN, y2, cHalf, 24, { label: 'Contractor PF Establishment Code', value: data.contractor_pf_code });
  drawBoxCell(ctx2, MARGIN + cHalf, y2, CONTENT_W - cHalf, 24, { label: 'Contractor ESI Establishment Code', value: data.contractor_esi_code });
  y2 -= 24;

  // Contractor Undertaking + Signature & Seal Box
  const cUndH = 82;
  page2.drawRectangle({
    x: MARGIN,
    y: y2 - cUndH,
    width: CONTENT_W,
    height: cUndH,
    borderColor: BORDER,
    borderWidth: 0.75,
  });
  const cUndText =
    'Contractor Certification: Certified that the above worker is genuinely employed by our firm against the above Work Order, the identity documents and recent photograph have been verified against originals, and statutory PF / ESIC / minimum wage compliance is maintained. We undertake full responsibility for the worker\'s conduct inside the refinery and surrender of the Gate Pass on completion or exit.';
  const cUndLines = wrapTextToLines(cUndText, regular, 7.4, CONTENT_W - 12, 4);
  cUndLines.forEach((ln, idx) => {
    page2.drawText(ln, {
      x: MARGIN + 6,
      y: y2 - 12 - idx * 9.5,
      size: 7.4,
      font: regular,
      color: BLACK,
    });
  });

  const cSigY = y2 - cUndH + 10;
  page2.drawText(`Date: ${formatDisplayDate(data.application_date) || '_________________'}`, {
    x: MARGIN + 8,
    y: cSigY + 4,
    size: 7.8,
    font: bold,
    color: BLACK,
  });
  const cSigBoxX = MARGIN + CONTENT_W - 225;
  page2.drawLine({
    start: { x: cSigBoxX, y: cSigY + 14 },
    end: { x: MARGIN + CONTENT_W - 10, y: cSigY + 14 },
    thickness: 0.6,
    color: BORDER,
  });
  page2.drawText('Signature of Contractor with Official Seal & Stamp', {
    x: cSigBoxX + 4,
    y: cSigY + 2,
    size: 7.5,
    font: bold,
    color: DARK_NAVY,
  });
  y2 -= cUndH + 6;

  // Section 19: Official Endorsements & Approval / Stamp Blocks (2 x 2 grid)
  drawSectionBanner(ctx2, MARGIN, y2, CONTENT_W, 16, '19. OFFICIAL ENDORSEMENTS, SECURITY CLEARANCE & PASS ISSUANCE (FOR OFFICE USE ONLY)');
  y2 -= 16;

  const boxW = CONTENT_W / 2;
  const remainingH = Math.max(170, y2 - (MARGIN + 22));
  const boxH = Math.floor(remainingH / 2);

  const stampBlocks = [
    {
      col: 0,
      row: 0,
      title: '1. EIC / SIC (Engineer-in-Charge / Site-in-Charge)',
      sub: 'Recommended for Gate Pass issue for the specified Work Order & validity period.',
      foot: 'Signature, Name, Designation, Date & Official Stamp',
    },
    {
      col: 1,
      row: 0,
      title: '2. HOD / Principal Employer',
      sub: 'Forwarded / Approved for Security & Contract Cell verification.',
      foot: 'Signature, Name, Designation, Date & Official Stamp',
    },
    {
      col: 0,
      row: 1,
      title: '3. HR Department (Security / Contract Cell)',
      sub: 'Work Order, PF/ESIC compliance & Character Verification documents checked.',
      foot: 'Signature, Name, Designation, Date & Official Stamp',
    },
    {
      col: 1,
      row: 1,
      title: '4. CISF Pass Section (IOCL Guwahati Refinery)',
      sub: 'Pass No.: ________________   Valid From: _________ To: _________',
      foot: 'Signature of Authorized CISF Officer, Date & Official Stamp',
    },
  ];

  for (const blk of stampBlocks) {
    const bx = MARGIN + blk.col * boxW;
    const byTop = y2 - blk.row * boxH;
    const byBot = byTop - boxH;
    page2.drawRectangle({
      x: bx,
      y: byBot,
      width: boxW,
      height: boxH,
      borderColor: BORDER,
      borderWidth: 0.75,
    });
    page2.drawRectangle({
      x: bx,
      y: byTop - 16,
      width: boxW,
      height: 16,
      color: SHADE,
      borderColor: BORDER,
      borderWidth: 0.6,
    });
    page2.drawText(pdfSafe(blk.title), {
      x: bx + 5,
      y: byTop - 11.5,
      size: 7.5,
      font: bold,
      color: DARK_NAVY,
    });
    const subLines = wrapTextToLines(blk.sub, regular, 7.1, boxW - 10, 2);
    subLines.forEach((ln, i) => {
      page2.drawText(ln, {
        x: bx + 5,
        y: byTop - 27 - i * 9,
        size: 7.1,
        font: regular,
        color: MUTED,
      });
    });

    page2.drawLine({
      start: { x: bx + 10, y: byBot + 17 },
      end: { x: bx + boxW - 10, y: byBot + 17 },
      thickness: 0.5,
      color: BORDER,
    });
    page2.drawText(pdfSafe(blk.foot), {
      x: bx + 10,
      y: byBot + 6,
      size: 6.7,
      font: bold,
      color: MUTED,
    });
  }

  // Page 2 Footer — explicit non-approval disclaimer
  page2.drawText(
    pdfSafe(
      `Page 2 of 2  |  Application Ref: ${applicationCode} (v${versionNumber})  |  Generated application form — NOT officially approved or police-verified until signed & stamped by competent authorities.`
    ),
    { x: MARGIN + 2, y: MARGIN + 4, size: 6.5, font: italic, color: MUTED }
  );

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
